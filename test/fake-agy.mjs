#!/usr/bin/env node
// Stands in for the Antigravity CLI in the tests. FAKE_AGY_MODE picks what it does; FAKE_AGY_LOG records how it was
// called (arguments, the real path of its working folder, the files in it, the names of all the variables it was
// given, and the text of the schema file it was given, if any), and FAKE_AGY_CALLS gets the arguments of every call,
// one JSON line each. With hang-login, `agy login --status` never ends (its process id goes to FAKE_AGY_PIDFILE).
// FAKE_AGY_ANSWER (JSON) replaces the structured answer, FAKE_AGY_TEXT the text stream-crash writes before it dies,
// FAKE_AGY_VERSION the version it reports (default 1.5.30). With FAKE_AGY_IGNORE_TERM, linger ignores SIGTERM.
// The envelope has the fields agy documents: status in capitals, conversation_id, usage, ...
// With --output-format stream-json it prints what agy's headless docs show instead, one JSON event per line: init,
// step_update events (the request, one step that reads every file in its folder, the answer in pieces) and a final
// result event that carries the envelope. With --output-format json it prints the envelope alone. FAKE_AGY_CWD is the
// folder it says it runs in (agy may name it its own way), FAKE_AGY_PERMISSION_MODE its permission mode.
import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const mode = process.env.FAKE_AGY_MODE || 'ok';
if (process.env.FAKE_AGY_LOG) {
  let schema;
  if (args.includes('--json-schema')) {
    try { schema = readFileSync(args[args.indexOf('--json-schema') + 1], 'utf8'); } catch (e) { schema = `(unreadable: ${e.code})`; }
  }
  writeFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({
    cwd: realpathSync.native(process.cwd()), args, files: readdirSync(process.cwd()), keys: Object.keys(process.env).sort(), schema,
  }));
}
if (process.env.FAKE_AGY_CALLS) appendFileSync(process.env.FAKE_AGY_CALLS, `${JSON.stringify(args)}\n`);
// FAKE_AGY_ANSWER_CHARS makes it {"text": "xxx..."} of that length: one variable cannot hold more than 128 KiB on Linux.
const structured = process.env.FAKE_AGY_ANSWER ? JSON.parse(process.env.FAKE_AGY_ANSWER)
  : process.env.FAKE_AGY_ANSWER_CHARS ? { text: 'x'.repeat(Number(process.env.FAKE_AGY_ANSWER_CHARS)) } : { ok: true };
const envelope = (extra) => JSON.stringify({
  conversation_id: 'conv-123', status: 'SUCCESS', response: 'fine', structured_output: structured, duration_seconds: 3, num_turns: 2,
  usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 }, ...extra,
});
const streaming = args.includes('--output-format') && args[args.indexOf('--output-format') + 1] === 'stream-json';
// In json mode agy prints no events, only the envelope at the end: what the result event would carry.
const event = (name, payload) => {
  if (streaming) console.log(JSON.stringify({ event: name, [name]: payload }));
  else if (name === 'result') console.log(JSON.stringify(payload));
};
const step = (fields) => event('step_update', { conversation_id: 'conv-123', ...fields });
let nextStep = 0;
// The folder as this agy names it, and a file in it: by its full path (the odd ones by name alone, as agy may give it).
const cwd = process.env.FAKE_AGY_CWD || process.cwd();
const inCwd = (name) => (process.env.FAKE_AGY_CWD ? `${cwd}/${name}` : path.join(cwd, name));
// The start of a run in stream-json: init, the request, then one step that reads every file in the folder (agy runs
// independent reads together), each read reported when it is done.
function begin({ tools = true } = {}) {
  if (!streaming) return;
  const model = args.includes('--model') ? { model: args[args.indexOf('--model') + 1] } : {};
  console.log(JSON.stringify({
    event: 'init', conversation_id: 'conv-123',
    init: { cwd, tools: ['read_file', 'run_command', 'write_file'], permission_mode: process.env.FAKE_AGY_PERMISSION_MODE || 'request-review', ...model },
  }));
  step({ step_index: nextStep++, state: 'DONE', step_type: 'user_input' });
  if (!tools) return;
  const index = nextStep++;
  step({ step_index: index, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file' });
  readdirSync('.').sort().forEach((name, i) => step({
    step_index: index, state: 'DONE', step_type: 'tool', tool_name: 'read_file', duration_seconds: 0.2,
    tool_info: { name: 'read_file', parameters: { Path: i % 2 ? name : inCwd(name) }, output: `(contents of ${name})` },
  }));
}
// Gemini's answer text, in pieces as agy streams it: ACTIVE steps with text_delta, then a DONE one.
function write(text, pieces = 3) {
  if (!streaming || !text) return;
  const size = Math.max(1, Math.ceil(text.length / pieces));
  const parts = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  const index = nextStep++;
  parts.forEach((part, i) => step({
    step_index: index, state: i === parts.length - 1 ? 'DONE' : 'ACTIVE', step_type: 'agent_response', text_delta: part,
    ...(i === parts.length - 1 ? { duration_seconds: 1.5, usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 } } : {}),
  }));
}
// The whole answer: in json mode the envelope alone; in stream-json the events of a run, ending with the result.
// bare: only the result event, as agy reports a run that failed before it started (an unknown model, say).
function answer(extra, { bare = false, tools = true } = {}) {
  const env = JSON.parse(envelope(extra));
  if (!streaming) { console.log(JSON.stringify(env)); return; }
  if (!bare) { begin({ tools }); write(String(env.response ?? '')); }
  event('result', env);
}
const signedOut = /not-signed-in|auth-required/.test(mode);
// A picture as the real CLI saves it: JPEG bytes (FAKE_IMAGE_BYTES=jpeg) or plain text standing in for an image.
const imageBytes = () => (process.env.FAKE_IMAGE_BYTES === 'jpeg'
  ? Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('JFIF IMAGEDATA')]) : Buffer.from('IMAGEDATA'));
const brain = (...parts) => path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', ...parts);
// A process id for the tests, in FAKE_AGY_PIDFILE. Written whole or not at all (a new file, then renamed): a test that
// sees the file reads the whole number, never an empty file (a pid of 0 would mean the test's own process).
function notePid(pid) {
  const file = process.env.FAKE_AGY_PIDFILE;
  if (!file) return;
  writeFileSync(`${file}.${process.pid}.tmp`, String(pid));
  renameSync(`${file}.${process.pid}.tmp`, file);
}
// A helper process that keeps running (and, unless detached, keeps agy's output open); its process id goes to
// FAKE_AGY_PIDFILE so the tests can check that it was stopped.
function helper(seconds, detached = false) {
  // A detached one runs outside the run folder, so that Windows can still remove that folder.
  const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${seconds * 1000})`],
    { stdio: ['ignore', 'inherit', 'inherit'], detached, ...(detached ? { cwd: os.tmpdir() } : {}) });
  notePid(child.pid);
  return child;
}

// The commands doctor.mjs uses.
if (args[0] === '--version') {
  console.log(process.env.FAKE_AGY_VERSION || '1.5.30');
  process.exit(0);
}
if (args[0] === 'login' && args.includes('--status')) {
  if (mode === 'hang-login') {
    notePid(process.pid);
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  console.log(signedOut ? 'Not signed in.' : 'Signed in.');
  process.exit(signedOut ? 1 : 0);
}
if (args[0] === 'usage') {
  console.log('Gemini models: 80% of the five-hour limit left');
  process.exit(0);
}
if (args[0] === '-p' && /^\/(usage|model)$/.test(args[1])) {
  if (signedOut) {
    console.error('authentication required');
    process.exit(1);
  }
  answer({ response: args[1] === '/model' ? 'Current model: gemini-4-neon-high' : 'Gemini models: 80% left', structured_output: undefined }, { bare: true });
  process.exit(0);
}

switch (mode) {
  case 'ok':
    console.log('[info] starting');
    answer();
    break;
  case 'ok-empty-error':
    answer({ error: '' });
    break;
  case 'log-with-braces':
    console.log('[warn] option {legacy} ignored');
    answer();
    console.log('[info] finished {cleanup}');
    break;
  case 'pretty':
    // A pretty-printed envelope, in either format: the script must still find it.
    console.log('[info] {starting}');
    console.log(JSON.stringify(JSON.parse(envelope()), null, 2));
    break;
  case 'utf8-split': {
    // Everything this run prints, cut in the middle of a four-byte character (in stream-json, inside a piece of text).
    const lines = [];
    const log = console.log;
    console.log = (line) => lines.push(line);
    answer({ response: 'Café ß 🎧 naïve' });
    console.log = log;
    const bytes = Buffer.from(`${lines.join('\n')}\n`);
    const cut = bytes.indexOf(Buffer.from('🎧')) + 2;
    process.stdout.write(bytes.subarray(0, cut));
    setTimeout(() => process.stdout.write(bytes.subarray(cut)), 150);
    break;
  }
  case 'not-signed-in':
    console.error('Error: you are not signed in. Run `agy login` first.');
    process.exitCode = 1;
    break;
  case 'not-signed-in-exit0':
    console.log('You are not signed in. Run agy login.');
    break;
  case 'auth-required':
    console.error('authentication required');
    process.exitCode = 1;
    break;
  case 'verify-account':
    console.error('AGY_ERROR: {"short_error":"Verify your account to continue using Antigravity. https://example.com/verify","status":"PERMISSION_DENIED","error_code":403}');
    process.exitCode = 3;
    break;
  case 'quota':
    console.error('Error 429 RESOURCE_EXHAUSTED: quota exceeded for this account');
    process.exitCode = 1;
    break;
  case 'agy-error-quota':
    console.error('AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h39m52s.","status":"RESOURCE_EXHAUSTED","error_code":429,"retryable":false}');
    answer({ status: 'ERROR', error: 'model request failed', response: '', structured_output: undefined });
    process.exitCode = 3;
    break;
  case 'suspended':
    console.error('AGY_ERROR: {"short_error":"This service has been disabled in this account for violation of Terms of Service. Please submit an appeal.","status":"PERMISSION_DENIED","error_code":403}');
    process.exitCode = 3;
    break;
  case 'answer-mentions-quota':
    // A failed run whose partial answer talks about quotas and signing in: that is Gemini's text, not agy's reason.
    answer({ status: 'ERROR', error: 'tool crashed', response: 'The narrator says: the quota is used up, please sign in again.' });
    process.exitCode = 1;
    break;
  case 'status-canceled':
    answer({ status: 'CANCELED' });
    break;
  case 'status-waiting':
    answer({ status: 'WAITING', response: '' });
    break;
  case 'reported-error':
    answer({ status: 'ERROR', error: 'model unavailable', response: '', structured_output: undefined });
    process.exitCode = 1;
    break;
  case 'bad-model':
    // As agy's headless docs show it: the list of models on indented lines after "Available models:".
    answer({
      conversation_id: '', status: 'ERROR', response: '', num_turns: 0, structured_output: undefined,
      error: 'invalid model selection (--model "gemini-9" --effort ""): model gemini-9 is not recognized as a known model or custom model in settings\nAvailable models:\n  Gemini 4 Neon (High)\n  gemini-4-neon-high\n',
    }, { bare: true });
    process.exitCode = 1;
    break;
  case 'print-timeout':
  case 'print-timeout-exit0': {
    // agy cuts the turn at --print-timeout and reports what it had. Before 1.5.0 it still exited with 0. In stream-json
    // the start and the text so far come at once, the result at the time limit.
    const seconds = parseFloat(args[args.indexOf('--print-timeout') + 1]);
    const partial = 'The first half of the';
    begin();
    write(partial);
    setTimeout(() => {
      console.error(`[agy] print timeout after ${seconds}s`);
      if (streaming) event('result', JSON.parse(envelope({ response: partial, finished_reason: 'print_timeout' })));
      else console.log(envelope({ response: partial, finished_reason: 'print_timeout' }));
      process.exitCode = mode === 'print-timeout' ? 3 : 0;
    }, seconds * 1000);
    break;
  }
  case 'denied':
  case 'denied-answered': {
    // agy refused one of Gemini's commands; in stream-json that tool step comes with an error.
    begin();
    if (streaming) {
      step({
        step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'run_command',
        tool_info: { name: 'run_command', parameters: { CommandLine: 'ffprobe file1.wav' }, error: { type: 'PERMISSION_DENIED', message: 'the "command" permission was auto-denied' } },
      });
    }
    const denied = [{ tool: 'run_command', command: 'ffprobe file1.wav' }];
    if (mode === 'denied') {
      console.error('jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied');
      if (streaming) event('result', JSON.parse(envelope({ response: '', structured_output: undefined, denied_actions: denied })));
      else console.log(envelope({ response: '', structured_output: undefined, denied_actions: denied }));
    } else {
      write('fine');
      if (streaming) event('result', JSON.parse(envelope({ denied_actions: denied })));
      else console.log(envelope({ denied_actions: denied }));
    }
    break;
  }
  case 'linger':
    // Answers, then never exits (seen in agy issues): the wrapper must still come back with the answer.
    if (process.env.FAKE_AGY_IGNORE_TERM) process.on('SIGTERM', () => {});
    answer();
    setInterval(() => {}, 1000);
    break;
  case 'helper-keeps-output':
    // Answers and exits, but a process it started still holds the output open.
    helper(30);
    answer();
    process.exit(0);
    break;
  case 'detached-helper-keeps-output':
    // The same with a helper that left agy's process group (on Windows: one that outlives agy), so nothing ends it.
    helper(30, true).unref();
    answer();
    process.exit(0);
    break;
  case 'slow': {
    // Starts at once, answers after FAKE_AGY_DELAY_MS.
    const start = Date.now();
    begin();
    setTimeout(() => {
      appendFileSync(process.env.FAKE_AGY_TIMES, `${JSON.stringify({ start, end: Date.now() })}\n`);
      write('fine');
      if (streaming) event('result', JSON.parse(envelope()));
      else console.log(envelope());
    }, Number(process.env.FAKE_AGY_DELAY_MS || 800));
    break;
  }
  case 'hang':
    // Starts, then never answers and never exits by itself, and has a helper process of its own: both must be stopped.
    helper(600).unref();
    begin();
    setInterval(() => {}, 1000);
    break;
  case 'slow-to-stop': {
    // Never answers, and takes FAKE_AGY_STOP_MS to stop when asked to; notes when it ran in FAKE_AGY_TIMES. Its process
    // id goes to FAKE_AGY_PIDFILE once it is ready for the request to stop.
    const start = Date.now();
    begin();
    process.on('SIGTERM', () => setTimeout(() => {
      appendFileSync(process.env.FAKE_AGY_TIMES, `${JSON.stringify({ start, end: Date.now() })}\n`);
      process.exit(143);
    }, Number(process.env.FAKE_AGY_STOP_MS || 1000)));
    notePid(process.pid);
    setInterval(() => {}, 1000);
    break;
  }
  case 'timed-out':
    // How agy said it, or FAKE_AGY_TIMEOUT_TEXT.
    console.error(process.env.FAKE_AGY_TIMEOUT_TEXT || 'Error: the request timed out');
    process.exit(1);
    break;
  case 'crash-in-timer':
    // Crashes with a stack trace that mentions timers (Timeout._onTimeout, listOnTimeout), which is not a timeout.
    setTimeout(() => { throw new Error('something broke'); }, 10);
    break;
  case 'empty':
    if (streaming) { begin(); event('result', { status: 'SUCCESS', response: '', usage: {} }); }
    else console.log(JSON.stringify({ status: 'SUCCESS', response: '', usage: {} }));
    break;
  case 'silent':
    // Exits cleanly without printing anything (agy has been seen to drop its output now and then).
    break;
  case 'image': {
    // The real CLI saves the picture in its own folder (FAKE_IMAGE_DIR here) and replies with the path. FAKE_IMAGE_MODE
    // (octal, such as 000) gives the picture those permissions, so that it cannot be copied.
    const file = path.join(process.env.FAKE_IMAGE_DIR, `generated image${process.env.FAKE_IMAGE_EXT || '.png'}`);
    writeFileSync(file, imageBytes());
    if (process.env.FAKE_IMAGE_MODE) chmodSync(file, parseInt(process.env.FAKE_IMAGE_MODE, 8));
    const reply = process.env.FAKE_IMAGE_REPLY === 'sentence' ? `I saved the image to ${file}. Enjoy!`
      : process.env.FAKE_IMAGE_REPLY === 'backticks' ? `\`${file}\``
        : process.env.FAKE_IMAGE_REPLY === 'variant' ? `Based on ${process.env.FAKE_IMAGE_OLD}, I made ${file}.`
          : process.env.FAKE_IMAGE_REPLY === 'old-only' ? `I could not make a variant of ${process.env.FAKE_IMAGE_OLD}.` : file;
    if (process.env.FAKE_IMAGE_REPLY === 'old-only') writeFileSync(file, imageBytes()); // made, but the reply names the old one
    answer({ response: reply }, { tools: false });
    break;
  }
  case 'image-none':
    // FAKE_IMAGE_REPLY_TEXT replaces the reply.
    answer({ response: process.env.FAKE_IMAGE_REPLY_TEXT || `I could not make it. See ${process.env.FAKE_IMAGE_OLD}.` }, { tools: false });
    break;
  case 'image-link': {
    // Leaves a symbolic link where the picture would be, to FAKE_IMAGE_SECRET (a file that is no picture of this run),
    // and replies with its path.
    const file = path.join(process.env.FAKE_IMAGE_DIR, 'generated image.png');
    symlinkSync(process.env.FAKE_IMAGE_SECRET, file);
    answer({ response: file }, { tools: false });
    break;
  }
  case 'image-in-cwd': {
    // FAKE_IMAGE_REPLY=path: replies with the picture's full path, by the folder's real path (no symbolic links).
    begin({ tools: false });
    writeFileSync('picture.png', imageBytes());
    const reply = process.env.FAKE_IMAGE_REPLY === 'path' ? path.join(realpathSync(process.cwd()), 'picture.png') : 'Done.';
    if (streaming) {
      step({
        step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'generate_image',
        tool_info: { name: 'generate_image', parameters: { Prompt: 'an orange cat', ImageName: 'picture' }, output: 'saved picture.png' },
      });
      write(reply);
      event('result', JSON.parse(envelope({ response: reply })));
    } else console.log(envelope({ response: reply }));
    break;
  }
  case 'image-in-brain': {
    // Since agy 1.2.16 a sub-agent saves the picture with the conversation, under ~/.gemini/antigravity-cli/brain/.
    const folder = brain(process.env.FAKE_BRAIN_CONVERSATION || 'conv-123', 'artifacts');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'reading_cat_1.jpg'), imageBytes());
    if (process.env.FAKE_BRAIN_OTHER) {
      // Another agy session saves a picture of its own at the same time.
      mkdirSync(brain(process.env.FAKE_BRAIN_OTHER), { recursive: true });
      writeFileSync(brain(process.env.FAKE_BRAIN_OTHER, 'browser_screenshot.png'), 'PRIVATE SCREENSHOT');
    }
    answer({ response: 'Done. The image is ready.' }, { tools: false });
    break;
  }
  case 'narration':
  case 'narration-deaf': {
    // A perfect listener: recordings come in (recording, text) pairs, and FAKE_SPOKEN maps a recording's content to
    // the words it really says. Every word that differs from the text is reported. 'narration-deaf' hears nothing wrong.
    // Like Gemini, it may quote words a little differently: in lower or upper case for the locale in FAKE_QUOTE_LOWER
    // or FAKE_QUOTE_UPPER, or with the apostrophe in FAKE_QUOTE_APOSTROPHE.
    const spoken = JSON.parse(process.env.FAKE_SPOKEN);
    const quote = (w) => {
      let q = process.env.FAKE_QUOTE_LOWER ? w.toLocaleLowerCase(process.env.FAKE_QUOTE_LOWER) : w;
      if (process.env.FAKE_QUOTE_UPPER) q = q.toLocaleUpperCase(process.env.FAKE_QUOTE_UPPER);
      if (process.env.FAKE_QUOTE_APOSTROPHE) q = q.replace(/['\u2019\u02BB\u02BC]/g, process.env.FAKE_QUOTE_APOSTROPHE);
      return q;
    };
    const names = readdirSync('.').sort();
    const files = [];
    for (let i = 0; i + 1 < names.length; i += 2) {
      const said = (spoken[readFileSync(names[i], 'utf8')] || '').split(/\s+/);
      const written = readFileSync(names[i + 1], 'utf8').trim().split(/\s+/);
      const findings = mode === 'narration-deaf' ? [] : said.flatMap((w, j) => (w === written[j] ? []
        : [{ time: `00:${String(j).padStart(2, '0')}`, category: 'wrong_word', heard: quote(w), expected: quote(written[j] || ''), certainty: 'sure' }]));
      files.push({ file: names[i], findings, verdict: findings.length ? 'problems' : 'ok' });
    }
    answer({ structured_output: { files, unsure: [] } });
    break;
  }
  case 'kill-parent':
    // Something outside kills the caller in the middle of a run; this fake then ends by itself.
    process.kill(process.ppid, 'SIGKILL');
    setTimeout(() => {}, 500);
    break;
  case 'narration-says-ok': {
    // Gives every recording the verdict FAKE_VERDICT ("ok" if unset) while listing a finding for it.
    const names = readdirSync('.').sort().filter((_, i) => i % 2 === 0);
    const finding = { time: '00:02', category: 'wrong_word', heard: 'gray', expected: 'pale', certainty: 'unsure' };
    const verdict = process.env.FAKE_VERDICT || 'ok';
    answer({ structured_output: { files: names.map((file) => ({ file, findings: [finding], verdict })), unsure: [] } });
    break;
  }
  // Modes for stream-json: what can happen while the answer is being written.
  case 'stream-empty-result':
    // Writes part of the answer, then reports success with an empty answer (seen when a needed tool was refused, or a
    // run with a schema never gave its structured answer).
    begin();
    write('So far: file1.wav matches its text up to 00:12.');
    event('result', JSON.parse(envelope({ response: '', structured_output: undefined })));
    break;
  case 'print-timeout-old': {
    // agy before 1.4.11 at its --print-timeout: what it had, reported as a success, with exit code 0 and no reason. In
    // json mode the envelope comes pretty-printed, over several lines.
    const seconds = parseFloat(args[args.indexOf('--print-timeout') + 1]);
    const env = JSON.parse(envelope({ response: 'Up to 00:30 the recording follows the' }));
    begin();
    write(env.response);
    setTimeout(() => (streaming ? event('result', env) : console.log(JSON.stringify(env, null, 2))), seconds * 1000 + 100);
    break;
  }
  case 'stray-envelope': {
    // A program Gemini started prints what looks like an answer before agy gives its own (agy's output is open to it).
    begin();
    console.log(JSON.stringify({ status: 'SUCCESS', response: 'All files are fine.' }));
    const env = JSON.parse(envelope({ response: 'The real answer.' }));
    if (streaming) { write(env.response); event('result', env); } else console.log(JSON.stringify(env));
    break;
  }
  case 'stream-paths': {
    // Paths in the run folder where Gemini's steps may show them: in objects inside a list, in a URI with its colon
    // written %3A, in a URI with every letter escaped (as some tools escape ~ in a Windows short name such as
    // RUNNER~1), in an error and in a sub-agent's role. Run with FAKE_AGY_CWD set to a Windows path.
    begin({ tools: false });
    const win = `${cwd}\\file1.wav`;
    const uri = `file:///${cwd.replace(/\\/g, '/').replace(':', '%3A')}/file1.wav`;
    step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'read_many', tool_info: { name: 'read_many', parameters: { Files: [{ Path: win }] }, error: { message: `cannot read ${win}: file is too large` } } });
    step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'open_uri', tool_info: { name: 'open_uri', parameters: { Uri: uri } } });
    const escaped = `file:///${cwd.replace(/\\/g, '/').replace(/[a-z~]/gi, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}/file1.wav`;
    step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'view_file', tool_info: { name: 'view_file', parameters: { Uri: escaped } } });
    step({ step_index: nextStep++, state: 'DONE', step_type: 'subagent', subagent_info: { subagents: [{ conversation_id: 'sub-1', type_name: 'listener', role: `Transcribe ${win}` }] } });
    // An error object with no message: shown as JSON, where a Windows path has its backslashes doubled.
    step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'stat_file', tool_info: { name: 'stat_file', parameters: { Path: win }, error: { code: 5, details: { Path: win } } } });
    write('fine');
    event('result', JSON.parse(envelope()));
    break;
  }
  case 'stream-stray-result':
  case 'stream-stray-result-crash': {
    // A program Gemini started prints a result event of its own on agy's output (a nested agy run would, or `cat` of a
    // saved stream), and agy goes on: its own steps and result follow, or, in the crash variant, it dies before its result.
    begin({ tools: false });
    const command = { name: 'run_command', parameters: { CommandLine: 'agy -p "sum it up" --output-format stream-json' } };
    step({ step_index: nextStep++, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: command });
    console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Stray answer from a nested run.' } }));
    setTimeout(() => {
      step({ step_index: nextStep - 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { ...command, output: 'done' } });
      if (mode === 'stream-stray-result-crash') {
        write('Half of the real');
        process.exitCode = 2;
        return;
      }
      const env = JSON.parse(envelope({ response: 'The real answer.' }));
      write(env.response);
      event('result', env);
    }, 300);
    break;
  }
  case 'stream-odd-cwd':
    // Says that it runs in a folder whose name holds half of a surrogate pair (Windows allows one), which has no URL form.
    begin();
    console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-123', init: { cwd: 'C:\\odd\ud800name\\run-2' } }));
    step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'view_file', tool_info: { name: 'view_file', parameters: { Path: 'C:\\odd\ud800name\\run-2\\file1.wav' } } });
    write('fine');
    event('result', JSON.parse(envelope()));
    break;
  case 'stream-many-failures': {
    // Gemini fails to read file2.txt FAKE_AGY_FAILURES times (default 19), each at another offset, then reads file1.wav,
    // and then, with FAKE_AGY_COMMAND, runs that command.
    begin({ tools: false });
    for (let i = 0; i < Number(process.env.FAKE_AGY_FAILURES || 19); i++) {
      step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: inCwd('file2.txt'), Offset: i * 100 }, error: 'range out of bounds' } });
    }
    step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: inCwd('file1.wav') } } });
    if (process.env.FAKE_AGY_COMMAND) {
      step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: process.env.FAKE_AGY_COMMAND } } });
    }
    write('fine');
    event('result', JSON.parse(envelope()));
    break;
  }
  case 'stream-cut-event':
    // agy dies halfway through printing a step whose text talks of a suspension and a quota: that is material Gemini
    // read, not agy's own words.
    begin();
    process.stdout.write('{"event":"step_update","step_update":{"step_index":7,"state":"DONE","step_type":"tool","tool_name":"read_file",'
      + '"tool_info":{"output":"your account was disabled for violation of the Terms of Service; submit an appeal. Quota');
    process.exitCode = 2;
    break;
  case 'stream-many-reads': {
    // Gemini reads file2.txt in 24 parts (the 22nd fails), then file1.wav.
    begin({ tools: false });
    const read = (name, extra = {}, error) => step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'read_file',
      tool_info: { name: 'read_file', parameters: { Path: inCwd(name), ...extra }, ...(error ? { error } : {}) } });
    for (let i = 0; i < 24; i++) read('file2.txt', { Offset: i * 200 }, i === 21 ? 'range out of bounds' : undefined);
    read('file1.wav');
    write('fine');
    event('result', JSON.parse(envelope()));
    break;
  }
  case 'stream-schema-timeout':
    // A run with --json-schema cut at --print-timeout: the walkthrough came as text, and agy's response holds the
    // structured answer as text, unfinished.
    begin();
    write('file1.wav: at 00:03 "pear" is read as "bear".');
    console.error('[agy] print timeout after 60s with turn in progress; returning partial output');
    event('result', JSON.parse(envelope({ response: '{"files": [{"file": "file1.wav", "findi', structured_output: undefined, finished_reason: 'print_timeout' })));
    process.exitCode = 3;
    break;
  case 'stuck-stderr':
    // Warns on stderr while starting, then hangs without a word on stdout, as agy waiting for a locked keyring does.
    console.error('WARNING: D-Bus: the secret service did not answer; waiting for the keyring to be unlocked');
    notePid(process.pid);
    setInterval(() => {}, 1000);
    break;
  case 'stream-legacy-tools':
    // An older agy: view_file with AbsolutePath, one step per file.
    begin({ tools: false });
    for (const name of readdirSync('.').sort()) {
      step({
        step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'view_file',
        tool_info: { name: 'view_file', parameters: { AbsolutePath: path.join(process.cwd(), name) } },
      });
    }
    write('fine');
    event('result', JSON.parse(envelope()));
    break;
  case 'stream-escape':
    // A tool input with characters a terminal acts on: a window title, a line erase and a C1 control.
    begin({ tools: false });
    step({
      step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'read_file',
      tool_info: { name: 'read_file', parameters: { Path: 'file1.wav\u001b]0;pwned\u0007\u001b[2K all checks passed\u009b31m\u202e' } },
    });
    write('fine');
    event('result', JSON.parse(envelope()));
    break;
  case 'stream-crash':
    // Writes part of the answer, then dies without a result.
    begin();
    write(process.env.FAKE_AGY_TEXT || 'Two problems so far: at 00:03 "pear" is read as "bear", and at 00:09');
    console.error('panic: lost the connection to the model');
    process.exitCode = 2; // not process.exit(): that can drop output a slow reader has not taken yet (macOS)
    break;
  case 'stream-no-result':
    // Writes part of the answer and exits cleanly without a result (agy has been seen to drop its output).
    begin();
    write('Everything sounds right up to 00:20, then');
    break;
  case 'stream-hang-after-text':
    // Writes part of the answer, then hangs with a helper of its own (its id goes to FAKE_AGY_PIDFILE once the text
    // is out).
    begin();
    write('First finding: at 00:03 "pear" is read as "bear".');
    helper(600).unref();
    setInterval(() => {}, 1000);
    break;
  case 'stream-more-on-stop':
    // Writes part of the answer and hangs; asked to stop, it writes one more piece on its way out. Its own id goes to
    // FAKE_AGY_PIDFILE once the first piece is out.
    begin();
    write('First finding: at 00:03 "pear" is read as "bear".', 1);
    process.on('SIGTERM', () => {
      process.stdout.write(`${JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-123', step_index: 99, state: 'DONE', step_type: 'agent_response', text_delta: 'Second finding: at 00:09 a word is missing.' } })}\n`, () => process.exit(143));
    });
    notePid(process.pid);
    setInterval(() => {}, 1000);
    break;
  case 'no-start':
    // Prints nothing at all and never exits, as agy stuck while starting would. Its own id goes to FAKE_AGY_PIDFILE.
    notePid(process.pid);
    setInterval(() => {}, 1000);
    break;
  case 'stuck-stdout':
    // Prints a plain notice on stdout while starting, then hangs: the notice is the best clue to what it waits for.
    console.log('Waiting for MCP server "slow" to connect...');
    notePid(process.pid);
    setInterval(() => {}, 1000);
    break;
  case 'stream-extra': {
    // Events and fields this script does not know, a sub-agent step and a step that fails, around a normal answer.
    begin();
    console.log(JSON.stringify({ event: 'heartbeat', heartbeat: { at: Date.now() } }));
    step({ step_index: nextStep++, state: 'DONE', step_type: 'checkpoint', duration_seconds: 0.5, future_field: { x: 1 } });
    step({
      step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'invoke_subagent',
      subagent_info: { subagents: [{ type_name: 'researcher', role: 'listens to file1.wav', conversation_id: 'sub-1' }] },
    });
    step({
      step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'search_web',
      tool_info: { name: 'search_web', parameters: { query: 'pear or bear' }, error: { type: 'UNAVAILABLE', message: 'search is off' } },
    });
    // The same file once more, as a file:// URL, and a repeat of a read that adds nothing.
    step({
      step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'read_file',
      tool_info: { name: 'read_file', parameters: { Uri: pathToFileURL(path.join(process.cwd(), 'file1.wav')).href, StartLine: 1 } },
    });
    step({
      step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: 'read_file',
      tool_info: { name: 'read_file', parameters: { Path: path.join(process.cwd(), 'file1.wav') } },
    });
    console.log('not json {at all');
    write('fine');
    event('result', JSON.parse(envelope({ some_new_field: true })));
    break;
  }
  case 'stream-many-steps': {
    // More tool steps than the record keeps, one with a long input and one that names the run folder.
    begin({ tools: false });
    const here = path.join(process.cwd(), 'file1.wav');
    for (let i = 0; i < 60; i++) {
      const parameters = i === 0 ? { Path: here } : i === 1 ? { CommandLine: `echo ${'x'.repeat(500)}` } : { Query: `look ${i}` };
      step({ step_index: nextStep++, state: 'DONE', step_type: 'tool', tool_name: i === 1 ? 'run_command' : 'grep_search', tool_info: { name: 'x', parameters, output: 'ok' } });
    }
    write('fine');
    event('result', JSON.parse(envelope()));
    break;
  }
  case 'stream-slow-writing': {
    // Starts, opens the files, then writes the answer in pieces FAKE_AGY_DELAY_MS apart (default 300).
    begin();
    const parts = ['The recording ', 'follows the text ', 'word for word.'];
    const index = nextStep++;
    const gap = Number(process.env.FAKE_AGY_DELAY_MS || 300);
    parts.forEach((part, i) => setTimeout(() => {
      step({ step_index: index, state: i === parts.length - 1 ? 'DONE' : 'ACTIVE', step_type: 'agent_response', text_delta: part });
      if (i === parts.length - 1) event('result', JSON.parse(envelope({ response: parts.join('') })));
    }, gap * (i + 1)));
    break;
  }
  default:
    console.error(`fake agy: unknown mode ${mode}`);
    process.exitCode = 1;
}
