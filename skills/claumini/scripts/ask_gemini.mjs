#!/usr/bin/env node
// Ask Gemini, through the Antigravity CLI (`agy`), about audio, video, image or text files, or have it generate an image.
//
//   node ask_gemini.mjs --prompt "What happens in this video? Give timestamps." clip.mp4
//   node ask_gemini.mjs --prompt-file request.md --schema ../schemas/narration-check.schema.json take.wav chapter.txt
//   node ask_gemini.mjs --image cover.png --prompt "An orange cat reading a book at a desk, warm evening light"
//
// Options:
//   --prompt <text> | --prompt-file <path>   the request (exactly one of the two)
//   --schema <path|name>   a JSON Schema the answer must follow (its root must be an object); the answer is then an object.
//                          A name such as narration-check finds the schema bundled in ../schemas from any folder.
//   --model <id>           a Gemini model from `agy models` (default: the CLAUMINI_MODEL variable, else agy's own default)
//   --timeout <minutes>    stop waiting after this long (default 20, or 10 with --image)
//   --keep-names           show Gemini the original file names (made safe) instead of file1, file2, ...
//   --image <path>         generate one image and save it here
//   -h, --help             print this help
//
// Every run copies the files into a fresh temporary folder as file1.<ext>, file2.<ext>, ... in the order given, and
// runs agy there. So names with spaces work, files may come from different folders, a file name cannot hint at the
// answer, and agy is pointed only at the copies. The request starts with the file references and says which name is
// in which position. Only one agy run happens at a time: a second one waits for the first to finish.
//
// Prints one JSON line on stdout:
//   {"answer": <text, or an object with --schema>, "files": {"file1.wav": "<original path>", ...}, "tokens": <n>}
//   {"image": "<saved path>"}   with --image ("note" is added when the extension had to change)
// "denied" is added when agy refused some of Gemini's actions on its own (its permission settings decide that).
// Exit codes: 0 ok, 1 other failure, 2 bad arguments, 3 agy missing or not signed in, 4 quota or rate limit,
// 5 timed out, 6 Google suspended the account's Antigravity access (stop every run; only the user can appeal).
// Needs Node 18.3+ and `agy` signed in (`agy login`). Set AGY to its path if it is not on PATH. An AGY path ending in
// .js, .mjs or .cjs is run with Node (the tests use this to stand in a fake agy). CLAUMINI_TMP moves the temp folders.
import { spawn } from 'node:child_process';
import {
  constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const EXIT = { ok: 0, failed: 1, usage: 2, signIn: 3, quota: 4, timeout: 5, suspended: 6 };
const USAGE = `usage: node ask_gemini.mjs (--prompt "..." | --prompt-file <path>) [--schema <path|name>] [--model <id>] [--timeout <minutes>] [--keep-names] [files...]
       node ask_gemini.mjs --image <out.png> (--prompt "..." | --prompt-file <path>) [--model <id>] [--timeout <minutes>]`;
const AGY = process.env.AGY || 'agy';
const BASE = process.env.CLAUMINI_TMP || path.join(os.tmpdir(), 'claumini');
const IMAGE = /\.(png|jpe?g|webp)$/i;
const AUDIO = /\.(wav|mp3|m4a|aac|flac|ogg|opus)$/i;
// One command-line argument cannot be longer than this (Windows caps a whole command line near 32,767 characters).
const MAX_PROMPT = process.platform === 'win32' ? 30000 : 120000;

class Stop extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const stop = (code, message) => { throw new Stop(code, message); };
const warn = (message) => process.stderr.write(`warning: ${message}\n`);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// --help prints the comment at the top of this file, so the help and the file's own notes never disagree.
function helpText() {
  const lines = [];
  for (const line of readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1)) {
    if (!line.startsWith('//')) break;
    lines.push(line.replace(/^\/\/ ?/, ''));
  }
  return lines.join('\n');
}

function readOptions() {
  try {
    return parseArgs({
      args: process.argv.slice(2), allowPositionals: true, strict: true,
      options: {
        prompt: { type: 'string' }, 'prompt-file': { type: 'string' }, schema: { type: 'string' },
        model: { type: 'string' }, timeout: { type: 'string' }, 'keep-names': { type: 'boolean' },
        image: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) { return stop(EXIT.usage, `${e.message}\n${USAGE}`); }
}

// --- Running agy ------------------------------------------------------------------------------------------------------
// What is running now, so that Ctrl+C also stops agy (on macOS and Linux it has its own process group, which the
// terminal's Ctrl+C does not reach) and leaves no temporary copies behind.
const active = { child: null, cleanups: [] };
function cleanUp() {
  for (const f of active.cleanups.splice(0).reverse()) f();
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, () => {
    if (active.child) killTree(active.child, 'SIGTERM');
    cleanUp();
    process.exit(code);
  });
}

function killTree(child, signal) {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
    return;
  }
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* already gone */ } }
}

const isEnvelope = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && ('response' in v || 'structured_output' in v || 'status' in v);

// Run agy and collect what it prints. The prompt travels as an argument, so no shell is involved. agy gets no standard
// input and, on macOS and Linux, a session of its own without a terminal: a run that is not signed in then fails at
// once instead of waiting for a sign-in code on the terminal.
function runAgy(args, cwd, minutes) {
  const viaNode = /\.[cm]?js$/i.test(AGY);
  return new Promise((resolve) => {
    const child = spawn(viaNode ? process.execPath : AGY, viaNode ? [AGY, ...args] : args, {
      cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
      env: { ...process.env, NO_COLOR: '1' },
    });
    active.child = child;
    const ms = minutes * 60000;
    let out = '', err = '', timedOut = false, settled = false, scanned = 0, answered = false, lingered = false;
    const timers = [];
    const done = (result) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      active.child = null;
      resolve({ out, err, timedOut, ...result });
    };
    child.stdout.setEncoding('utf8'); // decode as a stream: a character split between two chunks stays intact
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      out += d;
      // agy can take a while to exit after answering, and has been known not to exit at all: once a whole answer line
      // is in, give it 30 seconds (less for very short runs) to finish on its own.
      for (let nl = out.indexOf('\n', scanned); !answered && nl >= 0; nl = out.indexOf('\n', scanned)) {
        const line = out.slice(scanned, nl).trim();
        scanned = nl + 1;
        let v = null;
        if (line.startsWith('{')) try { v = JSON.parse(line); } catch { /* a log line */ }
        if (isEnvelope(v)) {
          answered = true;
          // Stop it then, and wait until it is gone (at most 5 seconds): on Windows its folder cannot be removed before.
          timers.push(setTimeout(() => {
            lingered = true;
            killTree(child, 'SIGTERM');
            timers.push(setTimeout(() => { killTree(child, 'SIGKILL'); done({ code: 0 }); }, 5000));
          }, Math.min(30000, Math.max(1000, ms / 2))));
        }
      }
    });
    child.stderr.on('data', (d) => { err += d; });
    // agy stops itself at --print-timeout and still reports; this is the last line of defence when it does not.
    timers.push(setTimeout(() => {
      timedOut = true;
      killTree(child, 'SIGTERM');
      timers.push(setTimeout(() => { killTree(child, 'SIGKILL'); done({ code: null }); }, 5000));
    }, ms + Math.min(60000, Math.max(2000, ms))));
    child.on('error', (e) => done({ code: null, spawnError: e }));
    // A run that answered and then had to be stopped still counts as finished.
    child.on('close', (code) => done({ code: lingered ? 0 : code }));
    // Something agy started may keep the output open after agy itself has exited.
    child.on('exit', (code) => timers.push(setTimeout(() => done({ code: lingered ? 0 : code }), 2000)));
  });
}

// agy prints one JSON object, sometimes after log lines (which may contain braces too). Prefer the last object that
// looks like an answer envelope.
function parseEnvelope(out) {
  const text = String(out).trim();
  const starts = [];
  for (let i = 0; i < text.length; i++) if (text[i] === '{' && (i === 0 || text[i - 1] === '\n')) starts.push(i);
  let fallback = null;
  for (const s of starts.reverse()) {
    let e = text.lastIndexOf('}');
    for (let tries = 0; e > s && tries < 50; tries++, e = text.lastIndexOf('}', e - 1)) {
      let v;
      try { v = JSON.parse(text.slice(s, e + 1)); } catch { continue; }
      if (!v || typeof v !== 'object' || Array.isArray(v)) break;
      if (isEnvelope(v)) return v;
      fallback = fallback || v;
      break;
    }
  }
  return fallback;
}

// A run counts only if agy exited cleanly, says SUCCESS and was not cut short (finished_reason is set only then).
const succeeded = (r, env) => env !== null && r.code === 0 && !env.finished_reason
  && (env.status == null || String(env.status).toUpperCase() === 'SUCCESS')
  && !(typeof env.error === 'string' ? env.error.trim() : env.error);

// On an API failure agy prints one `AGY_ERROR: {...}` line on stderr (status, error_code, retryable, short_error).
function agyError(stderr) {
  const m = [...String(stderr).matchAll(/^AGY_ERROR:\s*(\{.*\})\s*$/gm)].pop();
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return { short_error: m[1] }; }
}

// Turn a failed run into an exit code and a message that says what to do next. The reason is looked for only in what
// agy itself said (stderr, its error field), never in Gemini's answer, which may well talk about quotas or signing in.
function diagnose(r, env, minutes) {
  if (r.spawnError) {
    return r.spawnError.code === 'ENOENT'
      ? [EXIT.signIn, 'agy was not found. Install the Antigravity CLI and sign in with `agy login`, or set AGY to its full path.']
      : [EXIT.failed, `could not start agy: ${r.spawnError.message}`];
  }
  if (r.timedOut) return [EXIT.timeout, `agy did not finish within ${minutes} minutes and was stopped. Send fewer or shorter files, or raise --timeout.`];
  if (succeeded(r, env)) return null;
  const api = agyError(r.err);
  const envError = env && env.error ? (typeof env.error === 'string' ? env.error : JSON.stringify(env.error)) : '';
  const said = [r.err, envError, env ? '' : r.out].filter(Boolean).join('\n').trim();
  const tail = said.slice(-800);
  if (/violation of (?:the )?terms of service|submit an appeal|disabled in this account/i.test(said)) {
    return [EXIT.suspended, 'Google suspended this account\'s Antigravity access ("violation of Terms of Service"). Stop every automated '
      + `Gemini run now and do not retry. Only the user can appeal, through the link agy shows.\n${tail}`];
  }
  if (/authentication required|not (?:signed|logged) in|agy login|unauthenticated|re-?authenticate|sign in again/i.test(said)) {
    return [EXIT.signIn, `agy is not signed in. Ask the user to run \`agy login\` in a terminal, then try again.\n${tail}`];
  }
  if ((api && (/RESOURCE_EXHAUSTED|QUOTA/i.test(String(api.status)) || Number(api.error_code) === 429))
    || /quota|rate.?limit|resource.?exhausted|too many requests|\b429\b|credits? balance is too low|usage limit/i.test(said)) {
    const reset = (said.match(/resets? in [^.\n"]+/i) || [])[0];
    return [EXIT.quota, `Gemini's quota or rate limit was reached${reset ? ` (${reset})` : ''}. Stop and tell the user: retrying makes it `
      + `worse. \`agy usage\` shows what is left.\n${tail}`];
  }
  if ((env && env.finished_reason === 'print_timeout') || /print timeout after/i.test(r.err)) {
    const partial = env && env.response ? `\nPartial answer: ${String(env.response).slice(0, 300)}` : '';
    return [EXIT.timeout, `agy stopped at its ${minutes}-minute limit before finishing. Send fewer or shorter files, or raise --timeout.${partial}`];
  }
  if (/invalid model|available models/i.test(said)) {
    const list = (said.match(/available models:[^\n]*/i) || ['Run `agy models` to see the choices.'])[0];
    return [EXIT.usage, `agy does not know that model. ${list}`];
  }
  if (api && String(api.status) === 'NOT_FOUND' && env && !env.num_turns) {
    return [EXIT.failed, `agy failed on its first turn (NOT_FOUND), a known hiccup: the same request usually works when run once more.\n${tail}`];
  }
  if (/timed? ?out|deadline exceeded/i.test(said)) return [EXIT.timeout, `agy timed out.\n${tail}`];
  if (!env) return [EXIT.failed, `agy printed no JSON answer (exit code ${r.code}).\n${tail}`];
  const how = [env.status && `status ${env.status}`, env.finished_reason && `stopped by ${env.finished_reason}`].filter(Boolean).join(', ');
  return [EXIT.failed, `agy did not complete the request (${how ? `${how}, ` : ''}exit code ${r.code}).\n${tail}`];
}

// --- Files and folders ------------------------------------------------------------------------------------------------
// A leftover temporary folder is harmless; never let cleaning up hide the real result.
function removeFolder(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows can hold a folder briefly */ }
}

function newRunFolder() {
  mkdirSync(BASE, { recursive: true });
  const dir = mkdtempSync(path.join(BASE, 'run-'));
  active.cleanups.push(() => removeFolder(dir));
  return dir;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// One agy run at a time: parallel runs have signed people out and hung, and they use up the shared quota faster.
// A run waits here (at most its own time limit) while another one holds the lock file.
async function takeTurn(minutes) {
  mkdirSync(BASE, { recursive: true });
  const lock = path.join(BASE, 'agy.lock');
  const until = Date.now() + minutes * 60000;
  let told = false;
  for (;;) {
    try {
      writeFileSync(lock, JSON.stringify({ pid: process.pid, since: Date.now() }), { flag: 'wx' });
      active.cleanups.push(() => {
        try { if (JSON.parse(readFileSync(lock, 'utf8')).pid === process.pid) rmSync(lock, { force: true }); } catch { /* gone */ }
      });
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let holder = null, age;
    try { holder = JSON.parse(readFileSync(lock, 'utf8')); } catch { /* just being written, or broken */ }
    try { age = Date.now() - statSync(lock).mtimeMs; } catch { continue; } // released in the meantime
    const stale = holder ? !alive(holder.pid) || age > 12 * 3600000 : age > 10000;
    if (stale) { rmSync(lock, { force: true }); continue; }
    const who = holder ? `process ${holder.pid}` : 'another process';
    if (Date.now() > until) stop(EXIT.timeout, `another Gemini run (${who}) was still going after ${minutes} minutes; try again later.`);
    if (!told) { process.stderr.write(`waiting for another Gemini run to finish (${who})\n`); told = true; }
    await sleep(500);
  }
}

const safeName = (stem) => stem.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^[._]+|[._]+$/g, '') || 'file';

// Copy the inputs into the run folder (a cheap copy-on-write clone where the file system supports it).
// Returns [name, original path] pairs in the order given.
function stage(files, dir, keepNames) {
  const staged = [];
  const taken = new Set();
  files.forEach((src, i) => {
    const ext = path.extname(src).toLowerCase().replace(/[^.a-z0-9]/g, '');
    const stem = keepNames ? safeName(path.basename(src, path.extname(src))) : `file${i + 1}`;
    let name = `${stem}${ext}`;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem}-${n}${ext}`;
    taken.add(name.toLowerCase());
    copyFileSync(src, path.join(dir, name), constants.COPYFILE_FICLONE);
    staged.push([name, src]);
  });
  return staged;
}

// Catch the files agy is known to choke on before any quota is spent.
function checkFiles(files) {
  const missing = files.filter((f) => !existsSync(f) || !statSync(f).isFile());
  if (missing.length) stop(EXIT.usage, `not found or not a file: ${missing.join(', ')}`);
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    const name = path.basename(f);
    if (ext === '.ico') stop(EXIT.usage, `${name}: agy cannot take .ico files. Convert it first, for example: ffmpeg -i "${f}" icon.png`);
    if (/^\.(mkv|m4v|wmv|flv|mpe?g|ts|3gp)$/.test(ext)) {
      warn(`${name}: ${ext} is not one of agy's documented video formats (mp4, mov, webm, avi). If Gemini cannot open it: ffmpeg -i "${f}" converted.mp4`);
    }
    if (AUDIO.test(ext) && statSync(f).size > 20 * 1024 * 1024) {
      warn(`${name} is over 20 MB, and agy has failed on audio this size ("no messages fit within the context token budget"). `
        + `A smaller copy that keeps speech clear: ffmpeg -i "${f}" -ac 1 -ar 16000 -b:a 48k smaller.mp3`);
    }
  }
}

// A schema path that does not exist from here is also looked up, by its file name, in the schemas folder next to this
// script. So `--schema narration-check` and the skill's own `schemas/...` paths work from the user's project folder.
function findSchema(value) {
  if (existsSync(value)) return path.resolve(value);
  const bundled = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'schemas');
  const name = path.basename(value);
  for (const candidate of [name, `${name}.schema.json`, `${name}.json`]) {
    const file = path.join(bundled, candidate);
    if (existsSync(file) && statSync(file).isFile()) {
      process.stderr.write(`using the bundled schema ${file}\n`);
      return file;
    }
  }
  return path.resolve(value); // reported as not found
}

// agy accepts only schemas whose root is an object, and loads no $ref from outside the schema.
function checkSchema(file) {
  if (!existsSync(file)) stop(EXIT.usage, `schema not found: ${file}`);
  let schema;
  try { schema = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { stop(EXIT.usage, `schema is not valid JSON: ${file}: ${e.message}`); }
  if (!schema || schema.type !== 'object') stop(EXIT.usage, `agy needs a schema whose root is {"type": "object"}: ${file}`);
  const outside = [];
  const walk = (v) => {
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      if (k === '$ref' && typeof x === 'string' && !x.startsWith('#')) outside.push(x);
      walk(x);
    }
  };
  walk(schema);
  if (outside.length) stop(EXIT.usage, `agy loads no $ref from outside the schema (${outside[0]}); put the definition in the schema's own $defs: ${file}`);
}

// --- Images -----------------------------------------------------------------------------------------------------------
// Find the image the agent made: its reply should be the path, but it may be quoted, wrapped in a sentence, a file://
// URL, or start with ~. Then look in the run folder.
function findImage(reply, dir) {
  const clean = (s) => {
    let p = s.trim().replace(/^[`'"<([]+/, '').replace(/[`'">)\].,;:]+$/, '').trim();
    if (/^file:\/\//i.test(p)) { p = decodeURIComponent(p.slice(7)); if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1); }
    if (/^~[\\/]/.test(p)) p = path.join(os.homedir(), p.slice(2));
    return p;
  };
  const candidates = [reply, ...reply.split(/\r?\n/)].map(clean).filter((p) => IMAGE.test(p));
  const inText = /(?:^|[\s(`'"])((?:[A-Za-z]:[\\/]|\/|~[\\/]|file:\/\/)[^\n`'"<>|*?]+?\.(?:png|jpe?g|webp))(?=$|[\s)`'".,;:])/gim;
  for (const m of reply.matchAll(inText)) candidates.push(clean(m[1]));
  for (const c of candidates) {
    const p = path.resolve(dir, c);
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  const saved = readdirSync(dir).filter((f) => IMAGE.test(f));
  return saved.length ? path.join(dir, saved[0]) : null;
}

// Since agy 1.2.16 a sub-agent makes the images and keeps them with the conversation under
// ~/.gemini/antigravity-cli/brain/. Look there for the newest image made during this run.
function recentImage(conversationId, since) {
  const brain = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  let best = null;
  const visit = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.mtimeMs < since) continue; // older than this run (a folder's time changes when something is added to it)
      if (e.isDirectory() && depth > 0) visit(p, depth - 1);
      else if (e.isFile() && IMAGE.test(e.name) && (!best || st.mtimeMs > best.time)) best = { file: p, time: st.mtimeMs };
    }
  };
  if (conversationId && /^[\w.-]+$/.test(String(conversationId))) visit(path.join(brain, String(conversationId)), 4);
  if (!best) visit(brain, 5);
  return best && best.file;
}

// --- Requests ---------------------------------------------------------------------------------------------------------
function readPrompt(values) {
  if (values.prompt != null && values['prompt-file'] != null) stop(EXIT.usage, 'give --prompt or --prompt-file, not both');
  let prompt = values.prompt;
  if (values['prompt-file'] != null) {
    const file = path.resolve(values['prompt-file']);
    if (!existsSync(file)) stop(EXIT.usage, `prompt file not found: ${file}`);
    prompt = readFileSync(file, 'utf8');
  }
  if (!prompt || !prompt.trim()) stop(EXIT.usage, `a request is required: --prompt "..." or --prompt-file <path>\n${USAGE}`);
  return prompt.trim();
}

function checkLength(request) {
  if (request.length > MAX_PROMPT) {
    stop(EXIT.usage, `the request is ${request.length} characters, too long for a command line. Put long text (such as the script a recording should follow) in a .txt file and attach it as a file instead.`);
  }
}

const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const timeLimit = (minutes) => `${Math.max(1, Math.ceil(minutes * 60))}s`;

async function generateImage(values, prompt, model, minutes) {
  const request = `Generate one image: ${prompt}\nDo not run shell commands. When done, reply with the full path of the image file only.`;
  checkLength(request);
  await takeTurn(minutes);
  const dir = newRunFolder();
  const started = Date.now() - 2000;
  const args = ['-p', request, '--output-format', 'json', '--mode', 'accept-edits', '--sandbox', '--print-timeout', timeLimit(minutes)];
  if (model) args.push('--model', model);
  const r = await runAgy(args, dir, minutes);
  const env = parseEnvelope(r.out);
  const problem = diagnose(r, env, minutes);
  if (problem) stop(...problem);
  const reply = String(env.response ?? '');
  const found = findImage(reply, dir) || recentImage(env.conversation_id, started);
  if (!found) stop(EXIT.failed, `no image came back. Gemini replied: ${reply.slice(-500) || '(nothing)'}`);
  let target = path.resolve(values.image);
  const want = path.extname(target).toLowerCase().replace('jpeg', 'jpg');
  const got = path.extname(found).toLowerCase().replace('jpeg', 'jpg');
  let note;
  if (want !== got) {
    target = target.slice(0, target.length - path.extname(target).length) + path.extname(found).toLowerCase();
    note = `Gemini made a ${got.slice(1)} image, so it was saved with that extension.`;
  }
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(found, target);
  write(note ? { image: target, note } : { image: target });
}

async function askAboutFiles(values, prompt, model, files, minutes) {
  checkFiles(files);
  const schema = values.schema != null ? findSchema(values.schema) : null;
  if (schema) checkSchema(schema);
  await takeTurn(minutes);
  const dir = newRunFolder();
  const staged = stage(files, dir, values['keep-names']);
  const names = staged.map(([name]) => name);
  // File references first: with the request first, agy sometimes ends its turn without opening the files. A request
  // must never start with "/", which agy would run as a command.
  const refs = names.map((n) => `@${n}`).join(' ');
  const lead = refs ? `${refs} ${names.length > 1 ? `Attached in this order: ${names.join(', ')}.\n\n` : ''}` : (prompt.startsWith('/') ? 'Request: ' : '');
  const request = `${lead}${prompt}\n\n${names.length ? 'Open every attached file yourself with your file-reading tool before you answer. ' : ''}`
    + 'Do not run shell commands and do not create or change files. If you are not sure about something, say so instead of guessing.';
  checkLength(request);
  const args = ['-p', request, '--output-format', 'json', '--mode', 'plan', '--sandbox', '--print-timeout', timeLimit(minutes)];
  if (schema) args.push('--json-schema', schema);
  if (model) args.push('--model', model);
  const r = await runAgy(args, dir, minutes);
  const env = parseEnvelope(r.out);
  const problem = diagnose(r, env, minutes);
  if (problem) stop(...problem);
  const denied = Array.isArray(env.denied_actions) ? env.denied_actions : [];
  const answer = schema ? env.structured_output : env.response;
  if (answer == null || answer === '') {
    const notice = (r.err.match(/no output produced[^\n]*/i) || [])[0];
    stop(EXIT.failed, `agy returned an empty answer${denied.length ? `, after refusing ${denied.length} of Gemini's actions (check toolPermission in agy's settings)` : ''}.`
      + `${notice ? `\n${notice}` : ''}\n${JSON.stringify(env).slice(0, 800)}`);
  }
  write({ answer, files: Object.fromEntries(staged), tokens: (env.usage && env.usage.total_tokens) || 0, ...(denied.length ? { denied } : {}) });
}

async function main() {
  const { values, positionals } = readOptions();
  if (values.help) { process.stdout.write(`${helpText()}\n`); return EXIT.ok; }
  const prompt = readPrompt(values);
  const minutes = values.timeout == null ? (values.image != null ? 10 : 20) : Number(values.timeout);
  if (!(minutes > 0)) stop(EXIT.usage, '--timeout must be a positive number of minutes');
  const model = values.model || process.env.CLAUMINI_MODEL || '';
  try {
    if (values.image != null) {
      if (positionals.length) stop(EXIT.usage, '--image makes a new picture from the request alone; do not pass files with it');
      await generateImage(values, prompt, model, minutes);
    } else {
      await askAboutFiles(values, prompt, model, positionals.map((f) => path.resolve(f)), minutes);
    }
  } finally {
    cleanUp();
  }
  return EXIT.ok;
}

// Set the exit code instead of calling process.exit(), so output written to a pipe is never cut short.
main().then((code) => { process.exitCode = code; }, (e) => {
  process.stderr.write(`${e instanceof Stop ? e.message : (e && e.stack) || e}\n`);
  process.exitCode = e instanceof Stop ? e.code : EXIT.failed;
});
