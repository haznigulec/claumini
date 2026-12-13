#!/usr/bin/env node
// Narration check: Gemini listens to a recording and compares it with the text it is meant to say, and the result is
// only trusted when Gemini also catches a mistake planted on purpose.
//
//   node check.mjs --text chapter3.txt chapter3.mp3
//   node check.mjs --text chapter3.txt --control known.wav --control-text known.txt chapter3.mp3
//   node check.mjs --text chapter3.txt --control known.wav --control-text known.txt --confirm chapter3-take2.mp3 chapter3.mp3
//
// --text           the text the recording is meant to say
// --control        a recording whose exact words you know, and --control-text with those words. Every run changes one
//                  word of that text and sends the pair along in a random position. If Gemini does not report the
//                  changed word, it was not listening closely: exit code 7, and the batch should be asked again.
// --confirm        a second render of the same text, made independently: with another seed, or another run of an
//                  engine that has none. (With the same seed, the engine repeats its own glitch, and the repeat proves
//                  nothing.) Both takes are checked; a finding of the first take is "confirmed" when the second take
//                  has it too. Fix the cause of confirmed findings; a finding in one take only is usually a one-off
//                  glitch, fixed by rendering that take again.
// --model, --timeout are passed on to ask_gemini.mjs.
//
// Prints one JSON object:
//   {"status": "ok" | "problems" | "could_not_check", "findings": [...], "unsure": [...],
//    "control": {"caught": true, "false_alarms": 0, "takes": [...]}, "second_take_only": [...]}
// "status" is "problems" whenever there are findings, whatever verdict Gemini gave. "false_alarms" counts what Gemini
// reported in the control recording besides the planted mistake: that recording says exactly its text, so each one is
// a mistake of Gemini's, and a few of them mean the findings deserve a careful listen.
// Exit codes: 0 the check ran (read "status"), 7 Gemini missed the planted mistake, others as in ask_gemini.mjs
// (6 there means Google suspended the account: stop everything). Stopped with Ctrl+C or a signal, it stops Gemini's run
// too, removes its temporary files and exits with 130 (SIGINT), 143 (SIGTERM) or 129 (SIGHUP).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASK = path.join(HERE, '../../skills/claumini/scripts/ask_gemini.mjs');
const SCHEMA = path.join(HERE, '../../skills/claumini/schemas/narration-check.schema.json');
const CONTROL_MISSED = 7;

class Stop extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Compare words loosely: ignore case, accents and the kind of apostrophe. Turkish dotless "ı" counts as "i", since
// "Işık".toLowerCase() is "işık", not "ışık".
const fold = (s) => String(s ?? '').replace(/[\u2018\u2019\u02BC\u0060\u00B4\u2032]/g, "'").normalize('NFKD')
  .replace(/\p{M}/gu, '').toLowerCase().replace(/\u0131/g, 'i').replace(/\u00DF/g, 'ss');

// Whole words: letters with their combining marks (Hindi vowel signs, accents written as separate marks), and parts
// joined by an apostrophe (don't, Ankara'ya, пʼять). Only the letters count towards a word's length.
const WORDS = /(?:\p{L}\p{M}*)+(?:['\u2019\u02BC](?:\p{L}\p{M}*)+)*/gu;
const letters = (w) => [...w.replace(/[\p{M}'\u2019\u02BC]/gu, '')].length;

// Change one word of the control text to another word from the same text, away from the edges.
function plantMistake(text) {
  const words = [...text.matchAll(WORDS)].filter((w) => letters(w[0]) >= 4);
  if (new Set(words.map((w) => fold(w[0]))).size < 2) {
    throw new Stop(2, 'the control text needs at least two different words of four or more letters');
  }
  const from = Math.floor(words.length / 4);
  const to = Math.max(from + 1, Math.ceil((words.length * 3) / 4));
  const target = words[from + Math.floor(Math.random() * (to - from))];
  const others = words.filter((w) => fold(w[0]) !== fold(target[0]));
  const replacement = others[Math.floor(Math.random() * others.length)][0];
  return {
    text: text.slice(0, target.index) + replacement + text.slice(target.index + target[0].length),
    spoken: target[0],
    written: replacement,
  };
}

const ORDINAL = ['1st', '2nd', '3rd', '4th'];
function request(pairs) {
  const which = pairs.map((_, i) => `the ${ORDINAL[2 * i]} attached file is a recording of the ${ORDINAL[2 * i + 1]}`);
  return `Each recording comes with the text it is meant to say: ${which.join(', and ')}.
Listen to every recording from start to end and compare it word by word with its text. Report every place where they differ: a wrong, skipped or added word, a mispronounced word, stress or intonation that changes the meaning, an unnatural pause, a cut-off, noise or a glitch. For each one give the time in the recording (mm:ss), quote what you heard and what the text says, and mark it "unsure" if you are not certain. A recording that matches its text gets the verdict "ok" and no findings. Judge each recording on its own; do not compare the recordings with each other. List anything you could not judge under "unsure".`;
}

// What is running now, so that a stop signal also stops Gemini's run and leaves no temporary files behind.
const running = { child: null, tmp: null };
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  process.on(signal, () => {
    const { child } = running;
    const finish = () => {
      try { if (running.tmp) rmSync(running.tmp, { recursive: true, force: true }); } catch { /* still in use */ }
      process.exit(code);
    };
    if (!child || child.exitCode !== null || child.signalCode !== null) return finish();
    if (process.platform === 'win32') {
      // No signals on Windows: end the whole tree (ask_gemini.mjs and agy).
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      return finish();
    }
    // ask_gemini.mjs stops agy and removes its own copies when it gets the signal; wait for that, but not forever.
    child.once('close', finish);
    setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(); }, 10000);
    try { child.kill(signal); } catch { finish(); }
  });
}

function ask(files, prompt, opts) {
  const args = [ASK, '--schema', SCHEMA, '--prompt', prompt];
  if (opts.model) args.push('--model', opts.model);
  if (opts.timeout) args.push('--timeout', opts.timeout);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...args, ...files], { windowsHide: true });
    running.child = child;
    let out = '', err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { running.child = null; resolve({ code: 1, out, err: e.message }); });
    // A signal leaves no exit code; that is a failure too, not a success.
    child.on('close', (code, signal) => {
      running.child = null;
      resolve({ code: code ?? 1, out, err: err || (signal ? `ask_gemini.mjs was stopped by ${signal}` : '') });
    });
  });
}

// Check one take, with the control pair if there is one.
async function checkTake(recording, opts) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'narration-check-'));
  running.tmp = tmp;
  try {
    const pairs = [{ role: 'target', audio: recording, text: opts.text }];
    let planted;
    if (opts.control) {
      planted = plantMistake(readFileSync(opts['control-text'], 'utf8'));
      const changed = path.join(tmp, 'control.txt');
      writeFileSync(changed, planted.text);
      pairs.push({ role: 'control', audio: opts.control, text: changed });
      if (Math.random() < 0.5) pairs.reverse();
    }
    const r = await ask(pairs.flatMap((p) => [p.audio, p.text]), request(pairs), opts);
    if (r.code !== 0) throw new Stop(r.code, r.err.trim() || `ask_gemini.mjs exited with code ${r.code}`);
    const { answer, files } = JSON.parse(r.out);
    // Gemini names recordings by their attached names (file1.mp3, file3.wav); map them back to target and control.
    const key = (name) => fold(name).replace(/^@/, '').replace(/\.[a-z0-9]+$/, '').trim();
    const roleOf = {};
    Object.keys(files).forEach((name, i) => { if (i % 2 === 0) roleOf[key(name)] = pairs[i / 2].role; });
    const reports = Array.isArray(answer.files) ? answer.files : [];
    const byRole = {};
    for (const rep of reports) if (roleOf[key(rep.file)]) byRole[roleOf[key(rep.file)]] = rep;
    if (!byRole.target && reports.length === pairs.length) pairs.forEach((p, i) => { byRole[p.role] = reports[i]; });
    if (!byRole.target) throw new Stop(1, `Gemini did not report on ${recording}: ${r.out.slice(0, 500)}`);
    const take = { recording, verdict: byRole.target.verdict, findings: byRole.target.findings || [], unsure: answer.unsure || [] };
    if (planted) {
      const found = byRole.control && Array.isArray(byRole.control.findings) ? byRole.control.findings : [];
      // A finding catches the planted mistake when it names either word as a whole word ("heavy", not "heavyweight").
      const word = (w) => new RegExp(`(?<![\\p{L}\\p{N}])${fold(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u');
      const spoken = word(planted.spoken), written = word(planted.written);
      const isPlanted = (f) => { const t = fold(`${f.heard} ${f.expected} ${f.note || ''}`); return spoken.test(t) || written.test(t); };
      take.control = {
        recording: opts.control, says: planted.spoken, text_says: planted.written,
        caught: found.some(isPlanted), false_alarms: found.filter((f) => !isPlanted(f)),
      };
    }
    return take;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    running.tmp = null;
  }
}

// mm:ss or h:mm:ss to seconds.
const seconds = (t) => String(t ?? '').split(':').reduce((acc, part) => acc * 60 + (Number.parseFloat(part) || 0), 0);
// Two takes of the same text are matched by the place in the text ("expected"), which is the same in both takes while
// timings drift. Only findings without text (a noise, a pause) fall back to the category and a nearby time.
function sameFinding(a, b) {
  const x = fold(a.expected).trim(), y = fold(b.expected).trim();
  if (x && y) {
    const [short, long] = x.length <= y.length ? [x, y] : [y, x];
    return short === long || (short.length >= 4 && long.includes(short));
  }
  return a.category === b.category && Math.abs(seconds(a.time) - seconds(b.time)) <= 3;
}

async function main() {
  let opts, positionals;
  try {
    ({ values: opts, positionals } = parseArgs({
      args: process.argv.slice(2), allowPositionals: true, strict: true,
      options: {
        text: { type: 'string' }, control: { type: 'string' }, 'control-text': { type: 'string' },
        confirm: { type: 'string' }, model: { type: 'string' }, timeout: { type: 'string' },
      },
    }));
  } catch (e) { throw new Stop(2, e.message); }
  if (positionals.length !== 1 || !opts.text) throw new Stop(2, 'usage: node check.mjs --text <text file> [--control <recording> --control-text <its text>] [--confirm <second take>] <recording>');
  if (Boolean(opts.control) !== Boolean(opts['control-text'])) throw new Stop(2, '--control and --control-text go together');
  for (const f of [positionals[0], opts.text, opts.control, opts['control-text'], opts.confirm]) {
    if (f && !existsSync(f)) throw new Stop(2, `not found: ${f}`);
  }
  const takes = [await checkTake(positionals[0], opts)];
  if (opts.confirm) takes.push(await checkTake(opts.confirm, opts));
  const [first, second] = takes;
  // The findings decide: problems next to a verdict of "ok" or "could_not_check" are still problems.
  const status = first.findings.length ? 'problems' : first.verdict === 'ok' ? 'ok' : 'could_not_check';
  const result = { status, findings: first.findings, unsure: takes.flatMap((t) => t.unsure) };
  if (second) {
    result.findings = first.findings.map((f) => ({ ...f, confirmed: second.findings.some((g) => sameFinding(f, g)) }));
    result.second_take_only = second.findings.filter((g) => !first.findings.some((f) => sameFinding(f, g)));
  }
  if (opts.control) {
    result.control = {
      caught: takes.every((t) => t.control.caught),
      false_alarms: takes.reduce((n, t) => n + t.control.false_alarms.length, 0),
      takes: takes.map((t) => t.control),
    };
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.control && !result.control.caught) {
    process.stderr.write('Gemini missed the planted mistake in the control recording, so this result is not reliable. Ask again.\n');
    return CONTROL_MISSED;
  }
  return 0;
}

main().then((code) => { process.exitCode = code; }, (e) => {
  process.stderr.write(`${e instanceof Stop ? e.message : (e && e.stack) || e}\n`);
  process.exitCode = e instanceof Stop && Number.isInteger(e.code) && e.code > 0 ? e.code : 1;
});
