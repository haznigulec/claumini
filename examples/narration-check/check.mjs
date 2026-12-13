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
//                  The changed word has four or more letters; in Chinese, Japanese, Thai and other languages written
//                  without spaces, two or more, as the system's word list splits the text (in Japanese, a word with
//                  kanji or katakana; a text in hiragana alone has a whole phrase changed instead).
// --confirm        a second render of the same text, made independently: with another seed, or another run of an
//                  engine that has none. (With the same seed, the engine repeats its own glitch, and the repeat proves
//                  nothing.) Both takes are checked; a finding of the first take is "confirmed" when the second take
//                  has it too. Fix the cause of confirmed findings; a finding in one take only is usually a one-off
//                  glitch, fixed by rendering that take again.
// --model          a Gemini model from `agy models`, and --timeout, a time limit in minutes for each Gemini call: both
//                  are passed on to ask_gemini.mjs (CLAUMINI_MODEL works too). Its warnings, such as a model that does
//                  not look like a Gemini one, come on stderr.
// -h, --help       print this help
//
// Prints one JSON object:
//   {"status": "ok" | "problems" | "could_not_check", "findings": [...], "unsure": [...],
//    "control": {"caught": true, "false_alarms": 0, "takes": [...]}, "second_take_only": [...]}
// "status" is "problems" whenever there are findings, whatever verdict Gemini gave. "false_alarms" counts what Gemini
// reported in the control recording besides the planted mistake: that recording says exactly its text, so each one is
// a mistake of Gemini's, and a few of them mean the findings deserve a careful listen. With --confirm, "confirmed" is
// true for a finding the second take has too, and "second_take_only" holds what only the second take has; neither
// changes "status".
// Exit codes: 0 the check ran (read "status"), 7 Gemini missed the planted mistake (the JSON object still comes),
// 2 bad arguments; any other code is ask_gemini.mjs's (1 also when Gemini's answer left out the recording; 6 means
// Google suspended the account: stop everything), and then nothing is printed on stdout. Stopped with Ctrl+C or a
// signal, it stops Gemini's run too, removes its temporary files and exits with 130 (SIGINT), 143 (SIGTERM) or 129
// (SIGHUP).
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
// taskkill by its full path, never one in the folder the check was started from, where Windows would look first.
const TASKKILL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');

// --help prints the comment at the top of this file, so the help and the file's own notes never disagree.
function helpText() {
  const lines = [];
  for (const line of readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1)) {
    if (!line.startsWith('//')) break;
    lines.push(line.replace(/^\/\/ ?/, ''));
  }
  return lines.join('\n');
}

class Stop extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// The ways an apostrophe is written or typed: ' ‘ ’, the letters ʻ ʼ ʽ (Uzbek and Hawaiian ʻ, Ukrainian ʼ), ` ´ ′.
const APOSTROPHE = "'\u2018\u2019\u02BB\u02BC\u02BD\u0060\u00B4\u2032";

// Compare words loosely: ignore case, accents and the kind of apostrophe. Turkish dotless "ı" counts as "i", since
// "Işık".toLowerCase() is "işık", not "ışık", and "ß" as "ss", since "Straße" in capitals is "STRASSE".
const fold = (s) => String(s ?? '').replace(new RegExp(`[${APOSTROPHE}]`, 'gu'), "'").normalize('NFKD')
  .replace(/\p{M}/gu, '').toLowerCase().replace(/\u0131/g, 'i').replace(/\u00DF/g, 'ss');

// Whole words: letters with their combining marks (Hindi vowel signs, accents written as separate marks), and parts
// joined by an apostrophe (don't, Ankara'ya, пʼять, Oʻzbek). Only the letters count towards a word's length.
const WORDS = new RegExp(`(?:\\p{L}\\p{M}*)+(?:[${APOSTROPHE}](?:\\p{L}\\p{M}*)+)*`, 'gu');
const letters = (w) => [...w.replace(new RegExp(`[\\p{M}${APOSTROPHE}]`, 'gu'), '')].length;
// A word glued to digits ("Windows" in "Windows11") is not one Gemini would quote on its own.
const DIGIT = /^\p{N}$/u;
const nextToDigit = (text, w) => DIGIT.test([...text.slice(Math.max(0, w.index - 2), w.index)].pop() || '')
  || DIGIT.test([...text.slice(w.index + w[0].length, w.index + w[0].length + 2)][0] || '');

// Scripts written without spaces between words. A run of their letters is split into words by the system's own word
// list (Intl.Segmenter), and a word of two letters counts there. Japanese words in hiragana alone are mostly grammar
// (particles, endings), which a listener may well not quote: they are left alone. The long-vowel mark ー (and its
// half-width form), which ends many katakana words, belongs to no script of its own and is listed apart.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC\uFF70\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const KANA_ONLY = /^[\p{Script=Hiragana}\u30FC]+$/u;
let segmenter; // made when first needed; a Node built without Intl keeps such a run whole
const segments = (text) => {
  segmenter ??= typeof Intl === 'object' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;
  return segmenter ? [...segmenter.segment(text)] : [{ segment: text, index: 0, isWordLike: true }];
};

// The words a planted mistake may change, each like a match of WORDS: [word] with its index in the text.
function plantable(text) {
  const words = [];
  for (const m of text.matchAll(WORDS)) {
    if (!UNSPACED.test(m[0])) {
      if (letters(m[0]) >= 4 && !nextToDigit(text, m)) words.push(m);
      continue;
    }
    for (const s of segments(m[0])) {
      const w = Object.assign([s.segment], { index: m.index + s.index });
      const enough = UNSPACED.test(s.segment) ? letters(s.segment) >= 2 && !KANA_ONLY.test(s.segment) : letters(s.segment) >= 4;
      if (s.isWordLike && enough && !nextToDigit(text, w)) words.push(w);
    }
  }
  return words;
}

// Change one word of the control text to another word from the same text, away from the edges. When the word list
// leaves fewer than two (a text in hiragana alone), a whole run of letters is changed instead, as in a spaced language.
function plantMistake(text) {
  const different = (words) => new Set(words.map((w) => fold(w[0]))).size;
  let words = plantable(text);
  if (different(words) < 2) words = [...text.matchAll(WORDS)].filter((w) => letters(w[0]) >= 4 && !nextToDigit(text, w));
  if (different(words) < 2) {
    throw new Stop(2, 'the control text needs at least two different words of four or more letters (in languages written '
      + 'without spaces, such as Chinese, Japanese and Thai, two or more letters, with kanji or katakana in Japanese)');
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
// The warnings already passed on, so that a second take does not repeat them.
const said = new Set();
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
      spawnSync(TASKKILL, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      return finish();
    }
    // ask_gemini.mjs stops agy and removes its own copies when it gets the signal; wait for that, but not forever.
    child.once('close', finish);
    setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(); }, 10000);
    try { child.kill(signal); } catch { finish(); }
  });
}

function ask(files, prompt, opts) {
  // --quiet: a reason for a failure is not buried under progress lines, even with CLAUMINI_PROGRESS set.
  const args = [ASK, '--quiet', '--schema', SCHEMA, '--prompt', prompt];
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
    // A signal leaves no exit code; that is a failure too, not a success. Say how it ended, after any warnings.
    child.on('close', (code, signal) => {
      running.child = null;
      const how = signal ? `ask_gemini.mjs was stopped by ${signal}` : `ask_gemini.mjs exited with code ${code}`;
      resolve({ code: code ?? 1, out, err: code === 0 ? err : [err.trim(), how].filter(Boolean).join('\n') });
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
    // A run that failed after Gemini had begun leaves that text on ask_gemini.mjs's stdout, which this script does not
    // pass on: its message keeps the quote of the text's start but not the pointer to that line.
    if (r.code !== 0) throw new Stop(r.code, r.err.replace(/ \(the text is on stdout, in the line with "partial"\)\./g, '.').trim() || `ask_gemini.mjs exited with code ${r.code}`);
    // Pass on ask_gemini.mjs's warnings (a model that does not look like a Gemini one, a file agy handles badly), each
    // once: the lines that start with "warning: ". Its other notes, such as that it waited for another run, are over.
    for (const line of r.err.split(/\r?\n/)) {
      if (line.startsWith('warning: ') && !said.has(line)) { said.add(line); process.stderr.write(`${line}\n`); }
    }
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
      // Without spaces there is no telling where a quoted word ends, so there the word anywhere in a quote counts, and
      // their letters do not join a neighbouring word in another script ("Python" in 用Python写).
      const near = `(?!${UNSPACED.source})[\\p{L}\\p{N}]`;
      const word = (w) => {
        const exact = fold(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(UNSPACED.test(w) ? exact : `(?<!${near})${exact}(?!${near})`, 'u');
      };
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
    return short === long || (short.length >= (UNSPACED.test(short) ? 2 : 4) && long.includes(short));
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
        confirm: { type: 'string' }, model: { type: 'string' }, timeout: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (e) { throw new Stop(2, e.message); }
  if (opts.help) { process.stdout.write(`${helpText()}\n`); return 0; }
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
