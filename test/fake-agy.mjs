#!/usr/bin/env node
// Stands in for the Antigravity CLI in the tests. FAKE_AGY_MODE picks what it does; FAKE_AGY_LOG records how it was
// called (arguments, the real path of its working folder, and the files in it). FAKE_AGY_ANSWER (JSON) replaces the
// structured answer. The envelope has the fields agy documents: status in capitals, conversation_id, usage, ...
import { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const mode = process.env.FAKE_AGY_MODE || 'ok';
if (process.env.FAKE_AGY_LOG) {
  writeFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({ cwd: realpathSync.native(process.cwd()), args, files: readdirSync(process.cwd()) }));
}
const structured = process.env.FAKE_AGY_ANSWER ? JSON.parse(process.env.FAKE_AGY_ANSWER) : { ok: true };
const envelope = (extra) => JSON.stringify({
  conversation_id: 'conv-123', status: 'SUCCESS', response: 'fine', structured_output: structured, duration_seconds: 3, num_turns: 2,
  usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 }, ...extra,
});
const signedOut = /not-signed-in|auth-required/.test(mode);

// The commands doctor.mjs uses.
if (args[0] === '--version') {
  console.log('1.5.30');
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
  case 'reported-error':
    console.log(envelope({ status: 'ERROR', error: 'model unavailable', response: '', structured_output: undefined }));
    process.exitCode = 1;
    break;
  case 'bad-model':
    console.log(envelope({ status: 'ERROR', error: 'invalid model selection "gemini-9". Available models: gemini-4-neon-high, gemini-4-neon', response: '' }));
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
  case 'slow': {
    const start = Date.now();
    setTimeout(() => {
      appendFileSync(process.env.FAKE_AGY_TIMES, `${JSON.stringify({ start, end: Date.now() })}\n`);
      console.log(envelope());
    }, Number(process.env.FAKE_AGY_DELAY_MS || 800));
    break;
  }
  case 'hang':
    setTimeout(() => {}, 60000);
    break;
  case 'empty':
    console.log(JSON.stringify({ status: 'SUCCESS', response: '', usage: {} }));
    break;
  case 'image': {
    // The real CLI saves the picture in its own folder (FAKE_IMAGE_DIR here) and replies with the path.
    const file = path.join(process.env.FAKE_IMAGE_DIR, `generated image${process.env.FAKE_IMAGE_EXT || '.png'}`);
    writeFileSync(file, 'IMAGEDATA');
    const reply = process.env.FAKE_IMAGE_REPLY === 'sentence' ? `I saved the image to ${file}. Enjoy!`
      : process.env.FAKE_IMAGE_REPLY === 'backticks' ? `\`${file}\`` : file;
    console.log(envelope({ response: reply }));
    break;
  }
  case 'image-in-cwd':
    writeFileSync('picture.png', 'IMAGEDATA');
    console.log(envelope({ response: 'Done.' }));
    break;
  case 'image-in-brain': {
    // Since agy 1.2.16 a sub-agent saves the picture with the conversation, under ~/.gemini/antigravity-cli/brain/.
    const folder = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', 'conv-123', 'artifacts');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'reading_cat_1.jpg'), 'IMAGEDATA');
    console.log(envelope({ response: 'Done. The image is ready.' }));
    break;
  }
  case 'narration':
  case 'narration-deaf': {
    // A perfect listener: recordings come in (recording, text) pairs, and FAKE_SPOKEN maps a recording's content to
    // the words it really says. Every word that differs from the text is reported. 'narration-deaf' hears nothing wrong.
    const spoken = JSON.parse(process.env.FAKE_SPOKEN);
    const names = readdirSync('.').sort();
    const files = [];
    for (let i = 0; i + 1 < names.length; i += 2) {
      const said = (spoken[readFileSync(names[i], 'utf8')] || '').split(/\s+/);
      const written = readFileSync(names[i + 1], 'utf8').trim().split(/\s+/);
      const findings = mode === 'narration-deaf' ? [] : said.flatMap((w, j) => (w === written[j] ? []
        : [{ time: `00:${String(j).padStart(2, '0')}`, category: 'wrong_word', heard: w, expected: written[j] || '', certainty: 'sure' }]));
      files.push({ file: names[i], verdict: findings.length ? 'problems' : 'ok', findings });
    }
    console.log(envelope({ structured_output: { files, unsure: [] } }));
    break;
  }
  default:
    console.error(`fake agy: unknown mode ${mode}`);
    process.exitCode = 1;
}
