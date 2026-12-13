#!/usr/bin/env node
// Stands in for the Antigravity CLI in the tests. FAKE_AGY_MODE picks what it does; FAKE_AGY_LOG records how it was
// called (arguments, the real path of its working folder, the files in it, and the names of all the variables it was
// given), and FAKE_AGY_CALLS gets the arguments of every call, one JSON line each.
// FAKE_AGY_ANSWER (JSON) replaces the structured answer, FAKE_AGY_VERSION the version it reports (default 1.5.30).
// The envelope has the fields agy documents: status in capitals, conversation_id, usage, ...
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const mode = process.env.FAKE_AGY_MODE || 'ok';
if (process.env.FAKE_AGY_LOG) {
  writeFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({
    cwd: realpathSync.native(process.cwd()), args, files: readdirSync(process.cwd()), keys: Object.keys(process.env).sort(),
  }));
}
if (process.env.FAKE_AGY_CALLS) appendFileSync(process.env.FAKE_AGY_CALLS, `${JSON.stringify(args)}\n`);
const structured = process.env.FAKE_AGY_ANSWER ? JSON.parse(process.env.FAKE_AGY_ANSWER) : { ok: true };
const envelope = (extra) => JSON.stringify({
  conversation_id: 'conv-123', status: 'SUCCESS', response: 'fine', structured_output: structured, duration_seconds: 3, num_turns: 2,
  usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 }, ...extra,
});
const signedOut = /not-signed-in|auth-required/.test(mode);
// A picture as the real CLI saves it: JPEG bytes (FAKE_IMAGE_BYTES=jpeg) or plain text standing in for an image.
const imageBytes = () => (process.env.FAKE_IMAGE_BYTES === 'jpeg'
  ? Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('JFIF IMAGEDATA')]) : Buffer.from('IMAGEDATA'));
const brain = (...parts) => path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', ...parts);
// A helper process that keeps running (and, unless detached, keeps agy's output open); its process id goes to
// FAKE_AGY_PIDFILE so the tests can check that it was stopped.
function helper(seconds, detached = false) {
  // A detached one runs outside the run folder, so that Windows can still remove that folder.
  const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${seconds * 1000})`],
    { stdio: ['ignore', 'inherit', 'inherit'], detached, ...(detached ? { cwd: os.tmpdir() } : {}) });
  if (process.env.FAKE_AGY_PIDFILE) writeFileSync(process.env.FAKE_AGY_PIDFILE, String(child.pid));
  return child;
}

// The commands doctor.mjs uses.
if (args[0] === '--version') {
  console.log(process.env.FAKE_AGY_VERSION || '1.5.30');
  process.exit(0);
}
if (args[0] === 'login' && args.includes('--status')) {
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
  console.log(envelope({ response: args[1] === '/model' ? 'Current model: gemini-4-neon-high' : 'Gemini models: 80% left', structured_output: undefined }));
  process.exit(0);
}

switch (mode) {
  case 'ok':
    console.log('[info] starting');
    console.log(envelope());
    break;
  case 'ok-empty-error':
    console.log(envelope({ error: '' }));
    break;
  case 'log-with-braces':
    console.log('[warn] option {legacy} ignored');
    console.log(envelope());
    console.log('[info] finished {cleanup}');
    break;
  case 'pretty':
    console.log('[info] {starting}');
    console.log(JSON.stringify(JSON.parse(envelope()), null, 2));
    break;
  case 'utf8-split': {
    const bytes = Buffer.from(`${envelope({ response: 'Café ß 🎧 naïve' })}\n`);
    const cut = bytes.indexOf(Buffer.from('🎧')) + 2; // in the middle of a four-byte character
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
    console.log(envelope({ status: 'ERROR', error: 'model request failed', response: '', structured_output: undefined }));
    process.exitCode = 3;
    break;
  case 'suspended':
    console.error('AGY_ERROR: {"short_error":"This service has been disabled in this account for violation of Terms of Service. Please submit an appeal.","status":"PERMISSION_DENIED","error_code":403}');
    process.exitCode = 3;
    break;
  case 'answer-mentions-quota':
    // A failed run whose partial answer talks about quotas and signing in: that is Gemini's text, not agy's reason.
    console.log(envelope({ status: 'ERROR', error: 'tool crashed', response: 'The narrator says: the quota is used up, please sign in again.' }));
    process.exitCode = 1;
    break;
  case 'status-canceled':
    console.log(envelope({ status: 'CANCELED' }));
    break;
  case 'status-waiting':
    console.log(envelope({ status: 'WAITING', response: '' }));
    break;
  case 'reported-error':
    console.log(envelope({ status: 'ERROR', error: 'model unavailable', response: '', structured_output: undefined }));
    process.exitCode = 1;
    break;
  case 'bad-model':
    // As agy's headless docs show it: the list of models on indented lines after "Available models:".
    console.log(envelope({
      conversation_id: '', status: 'ERROR', response: '', num_turns: 0, structured_output: undefined,
      error: 'invalid model selection (--model "gemini-9" --effort ""): model gemini-9 is not recognized as a known model or custom model in settings\nAvailable models:\n  Gemini 4 Neon (High)\n  gemini-4-neon-high\n',
    }));
    process.exitCode = 1;
    break;
  case 'print-timeout':
  case 'print-timeout-exit0': {
    // agy cuts the turn at --print-timeout and reports what it had. Before 1.5.0 it still exited with 0.
    const seconds = parseFloat(args[args.indexOf('--print-timeout') + 1]);
    setTimeout(() => {
      console.error(`[agy] print timeout after ${seconds}s`);
      console.log(envelope({ response: 'The first half of the', finished_reason: 'print_timeout' }));
      process.exitCode = mode === 'print-timeout' ? 3 : 0;
    }, seconds * 1000);
    break;
  }
  case 'denied':
    console.error('jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied');
    console.log(envelope({ response: '', structured_output: undefined, denied_actions: [{ tool: 'run_command', command: 'ffprobe file1.wav' }] }));
    break;
  case 'denied-answered':
    console.log(envelope({ denied_actions: [{ tool: 'run_command', command: 'ffprobe file1.wav' }] }));
    break;
  case 'linger':
    // Answers, then never exits (seen in agy issues): the wrapper must still come back with the answer.
    console.log(envelope());
    setInterval(() => {}, 1000);
    break;
  case 'helper-keeps-output':
    // Answers and exits, but a process it started still holds the output open.
    helper(30);
    console.log(envelope());
    process.exit(0);
    break;
  case 'detached-helper-keeps-output':
    // The same with a helper that left agy's process group (on Windows: one that outlives agy), so nothing ends it.
    helper(30, true).unref();
    console.log(envelope());
    process.exit(0);
    break;
  case 'slow': {
    const start = Date.now();
    setTimeout(() => {
      appendFileSync(process.env.FAKE_AGY_TIMES, `${JSON.stringify({ start, end: Date.now() })}\n`);
      console.log(envelope());
    }, Number(process.env.FAKE_AGY_DELAY_MS || 800));
    break;
  }
  case 'hang':
    // Never answers and never exits by itself, and has a helper process of its own: both must be stopped.
    helper(600).unref();
    setInterval(() => {}, 1000);
    break;
  case 'slow-to-stop': {
    // Never answers, and takes FAKE_AGY_STOP_MS to stop when asked to; notes when it ran in FAKE_AGY_TIMES. Its process
    // id goes to FAKE_AGY_PIDFILE once it is ready for the request to stop.
    const start = Date.now();
    process.on('SIGTERM', () => setTimeout(() => {
      appendFileSync(process.env.FAKE_AGY_TIMES, `${JSON.stringify({ start, end: Date.now() })}\n`);
      process.exit(143);
    }, Number(process.env.FAKE_AGY_STOP_MS || 1000)));
    if (process.env.FAKE_AGY_PIDFILE) writeFileSync(process.env.FAKE_AGY_PIDFILE, String(process.pid));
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
    console.log(JSON.stringify({ status: 'SUCCESS', response: '', usage: {} }));
    break;
  case 'silent':
    // Exits cleanly without printing anything (agy has been seen to drop its output now and then).
    break;
  case 'image': {
    // The real CLI saves the picture in its own folder (FAKE_IMAGE_DIR here) and replies with the path.
    const file = path.join(process.env.FAKE_IMAGE_DIR, `generated image${process.env.FAKE_IMAGE_EXT || '.png'}`);
    writeFileSync(file, imageBytes());
    const reply = process.env.FAKE_IMAGE_REPLY === 'sentence' ? `I saved the image to ${file}. Enjoy!`
      : process.env.FAKE_IMAGE_REPLY === 'backticks' ? `\`${file}\``
        : process.env.FAKE_IMAGE_REPLY === 'variant' ? `Based on ${process.env.FAKE_IMAGE_OLD}, I made ${file}.`
          : process.env.FAKE_IMAGE_REPLY === 'old-only' ? `I could not make a variant of ${process.env.FAKE_IMAGE_OLD}.` : file;
    if (process.env.FAKE_IMAGE_REPLY === 'old-only') writeFileSync(file, imageBytes()); // made, but the reply names the old one
    console.log(envelope({ response: reply }));
    break;
  }
  case 'image-none':
    console.log(envelope({ response: `I could not make it. See ${process.env.FAKE_IMAGE_OLD}.` }));
    break;
  case 'image-in-cwd':
    // FAKE_IMAGE_REPLY=path: replies with the picture's full path, by the folder's real path (no symbolic links).
    writeFileSync('picture.png', imageBytes());
    console.log(envelope({ response: process.env.FAKE_IMAGE_REPLY === 'path' ? path.join(realpathSync(process.cwd()), 'picture.png') : 'Done.' }));
    break;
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
    console.log(envelope({ response: 'Done. The image is ready.' }));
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
    console.log(envelope({ structured_output: { files, unsure: [] } }));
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
    console.log(envelope({ structured_output: { files: names.map((file) => ({ file, findings: [finding], verdict })), unsure: [] } }));
    break;
  }
  default:
    console.error(`fake agy: unknown mode ${mode}`);
    process.exitCode = 1;
}
