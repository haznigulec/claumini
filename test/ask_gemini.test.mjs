// Tests for skills/claumini/scripts/ask_gemini.mjs, run against a fake agy (test/fake-agy.mjs). No subscription needed:
//   node --test test/ask_gemini.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASK = path.join(HERE, '../skills/claumini/scripts/ask_gemini.mjs');
const FAKE = path.join(HERE, 'fake-agy.mjs');
const work = mkdtempSync(path.join(os.tmpdir(), 'claumini-test-'));
const runs = path.join(work, 'runs'); // CLAUMINI_TMP: where ask_gemini makes its per-run folders
mkdirSync(runs);
// The fakes log the real path of their working folder; compare it with the real path of ours.
const inRuns = (cwd) => path.dirname(cwd) === realpathSync.native(runs);
const log = path.join(work, 'agy-call.json');
// A home folder of its own, so no real agy settings or pictures under ~/.gemini are ever read.
const home = path.join(work, 'home');
mkdirSync(home);
after(() => rmSync(work, { recursive: true, force: true }));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function ask(args, env = {}) {
  rmSync(log, { force: true });
  const r = spawnSync(process.execPath, [ASK, ...args], {
    cwd: work, encoding: 'utf8',
    env: { ...process.env, AGY: FAKE, FAKE_AGY_LOG: log, CLAUMINI_TMP: runs, HOME: home, USERPROFILE: home, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}
const lastCall = () => JSON.parse(readFileSync(log, 'utf8'));
function file(rel, content = 'RIFF') {
  const p = path.join(work, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
  return p;
}

test('copies files under neutral names into a fresh folder, then removes it', () => {
  const a = file('media/Chapter 1 – naïve café.wav');
  const b = file('other folder/take2.WAV');
  const r = ask(['--prompt', 'List every spoken mistake.', a, b]);
  assert.equal(r.code, 0, r.err);
  const out = r.json();
  assert.equal(out.answer, 'fine');
  assert.equal(out.tokens, 42);
  assert.deepEqual(out.files, { 'file1.wav': a, 'file2.wav': b });
  const call = lastCall();
  assert.equal(call.args[0], '-p');
  assert.ok(call.args[1].startsWith('@file1.wav @file2.wav Attached in this order: file1.wav, file2.wav.'), call.args[1]);
  assert.ok(call.args[1].includes('List every spoken mistake.'));
  assert.deepEqual(call.files.sort(), ['file1.wav', 'file2.wav']);
  assert.ok(inRuns(call.cwd), `agy runs inside a temporary run folder, not ${call.cwd}`);
  const mode = call.args.indexOf('--mode');
  assert.equal(call.args[mode + 1], 'plan');
  assert.deepEqual(readdirSync(runs), [], 'the run folder is removed afterwards');
});

test('--keep-names shows safe versions of the original names', () => {
  const a = file('media/Chapter 1 – naïve café.wav');
  const r = ask(['--keep-names', '--prompt', 'x', a]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(lastCall().files, ['Chapter_1_naïve_café.wav']);
  assert.ok(lastCall().args[1].startsWith('@Chapter_1_naïve_café.wav '));
  assert.deepEqual(Object.keys(r.json().files), ['Chapter_1_naïve_café.wav']);
});

test('reads the answer around log lines that contain braces', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'log-with-braces' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().answer, 'fine');
});

test('reads a pretty-printed answer', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'pretty' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().answer, 'fine');
});

test('keeps characters that arrive split across two chunks', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'utf8-split' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().answer, 'Café ß 🎧 naïve');
});

test('passes a schema and returns the structured answer', () => {
  const schema = file('answer.schema.json', JSON.stringify({ type: 'object', properties: { ok: { type: 'boolean' } } }));
  const r = ask(['--prompt', 'x', '--schema', 'answer.schema.json', file('a.wav')]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json().answer, { ok: true });
  const args = lastCall().args;
  assert.equal(realpathSync(args[args.indexOf('--json-schema') + 1]), realpathSync(schema));
  assert.match(args[1], /go through each file in writing/);
});

test('finds the bundled schemas by name, from any folder', () => {
  // A folder with the same name in the working folder is not a schema.
  mkdirSync(path.join(work, 'narration-check'), { recursive: true });
  const bundled = path.join(HERE, '../skills/claumini/schemas/narration-check.schema.json');
  for (const value of ['narration-check', 'narration-check.schema.json', 'schemas/narration-check.schema.json']) {
    const r = ask(['--prompt', 'x', '--schema', value, file('a.wav')]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /using the bundled schema/);
    const args = lastCall().args;
    assert.equal(realpathSync(args[args.indexOf('--json-schema') + 1]), realpathSync(bundled), value);
  }
});

test('--help prints the notes at the top of the script', () => {
  const r = ask(['--help']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Ask Gemini, through the Antigravity CLI/);
  assert.match(r.out, /Exit codes: 0 ok/);
  assert.ok(!existsSync(log), 'agy must not run');
});

test('works with no files at all', () => {
  const r = ask(['--prompt', 'Say hello.']);
  assert.equal(r.code, 0, r.err);
  assert.ok(lastCall().args[1].startsWith('Say hello.'));
  assert.deepEqual(r.json().files, {});
});

test('reads the request from --prompt-file', () => {
  const p = file('request.md', 'Describe this file in one sentence.\n');
  const r = ask(['--prompt-file', p, file('a.wav')]);
  assert.equal(r.code, 0, r.err);
  assert.ok(lastCall().args[1].includes('Describe this file in one sentence.'));
});

for (const [name, args, pattern] of [
  ['a mistyped option', ['--prompt', 'x', '--shema', 'a.json'], /unknown option/i],
  ['a missing option value', ['--prompt'], /argument missing/i],
  ['no request', [], /a request is required/],
  ['both --prompt and --prompt-file', ['--prompt', 'x', '--prompt-file', 'y'], /not both/],
  ['a missing input file', ['--prompt', 'x', 'nope.wav'], /not found/],
  ['a missing schema', ['--prompt', 'x', '--schema', 'nope.json'], /schema not found/],
  ['a bad timeout', ['--prompt', 'x', '--timeout', 'soon'], /--timeout/],
  ['files with --image', ['--image', 'out.png', '--prompt', 'x', 'a.wav'], /do not pass files/],
]) {
  test(`rejects ${name} with exit code 2`, () => {
    file('a.wav');
    const r = ask(args);
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, pattern);
    assert.equal(r.out, '');
  });
}

test('rejects a schema that is not JSON', () => {
  const r = ask(['--prompt', 'x', '--schema', file('bad.json', '{ nope'), file('a.wav')]);
  assert.equal(r.code, 2);
  assert.match(r.err, /not valid JSON/);
});

test('rejects a request too long for a command line, and says to attach it', () => {
  // Letters outside ASCII take two bytes or more each: the limit is in bytes.
  for (const text of ['word '.repeat(30000), 'ж'.repeat(80000)]) {
    const r = ask(['--prompt-file', file('big.txt', text), file('a.wav')]);
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /attach it as a file/);
    assert.ok(!existsSync(log), 'agy must not run');
  }
});

test('says when agy is not signed in (exit 3)', () => {
  for (const mode of ['not-signed-in', 'not-signed-in-exit0', 'auth-required']) {
    const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: mode });
    assert.equal(r.code, 3, `${mode}: ${r.err}`);
    assert.match(r.err, /agy login/);
  }
});

test('says when agy is not installed (exit 3)', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { AGY: path.join(work, 'no-such-agy') });
  assert.equal(r.code, 3, r.err);
  assert.match(r.err, /not found/);
});

test('says when the quota is used up (exit 4)', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'quota' });
  assert.equal(r.code, 4, r.err);
  assert.match(r.err, /agy usage/);
});

test('tells a timeout from a crash whose stack trace mentions timers', () => {
  let r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'timed-out' });
  assert.equal(r.code, 5, r.err);
  assert.match(r.err, /agy timed out/);
  // At the end of a sentence, and as Go's web client says it.
  for (const said of ['Error: the request timed out.', 'net/http: request canceled (Client.Timeout exceeded while awaiting headers)']) {
    r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'timed-out', FAKE_AGY_TIMEOUT_TEXT: said });
    assert.equal(r.code, 5, `${said}: ${r.err}`);
  }
  r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'crash-in-timer' });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /no JSON answer \(exit code 1\)[\s\S]*_onTimeout/);
});

test('treats an envelope that reports an error as a failure', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'reported-error' });
  assert.equal(r.code, 1, r.err);
  assert.equal(r.out, '');
});

test('stops a run that hangs (exit 5), with what agy started, and cleans up', async () => {
  const pidFile = path.join(work, 'helper.pid');
  rmSync(pidFile, { force: true });
  const r = ask(['--timeout', '0.01', '--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'hang', FAKE_AGY_PIDFILE: pidFile });
  assert.equal(r.code, 5, r.err);
  assert.deepEqual(readdirSync(runs), []);
  const helper = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 40 && alive(helper); i++) await sleep(100);
  assert.ok(!alive(helper), 'the process agy started is stopped too');
});

test('comes back as soon as agy exits, even when a process it started keeps the output open', async () => {
  const pidFile = path.join(work, 'helper.pid');
  rmSync(pidFile, { force: true });
  const start = Date.now();
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'helper-keeps-output', FAKE_AGY_PIDFILE: pidFile });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().answer, 'fine');
  assert.ok(Date.now() - start < 15000, `took ${Date.now() - start} ms`);
  if (process.platform !== 'win32') {
    const helper = Number(readFileSync(pidFile, 'utf8'));
    for (let i = 0; i < 40 && alive(helper); i++) await sleep(100);
    assert.ok(!alive(helper), 'the leftover process is stopped');
  }
});

test('a signal that comes after agy has exited still stops what agy started', { skip: process.platform === 'win32' && 'Windows has no signals to send' }, async () => {
  const pidFile = path.join(work, 'late-helper.pid');
  rmSync(pidFile, { force: true });
  const run = startAsk(['--prompt', 'x', file('a.wav')], { CLAUMINI_TMP: runs, FAKE_AGY_MODE: 'helper-keeps-output', FAKE_AGY_PIDFILE: pidFile });
  await until(() => existsSync(pidFile), 'agy has started its helper');
  const helper = Number(readFileSync(pidFile, 'utf8'));
  try {
    await sleep(300); // agy exits right after starting it; the run still reads what the helper holds open
    run.child.kill('SIGTERM');
    const r = await run.done;
    assert.equal(r.code, 143, r.err);
    await until(() => !alive(helper), 'the process agy started was stopped too', 2000);
    assert.deepEqual(readdirSync(runs), []);
  } finally {
    try { process.kill(helper, 'SIGKILL'); } catch { /* gone */ }
  }
});

test('comes back even when a process agy started has left its process group and keeps the output open', async () => {
  // Nothing ends such a process (on Windows, every process agy starts is like this): the script must stop reading.
  const pidFile = path.join(work, 'detached-helper.pid');
  rmSync(pidFile, { force: true });
  const start = Date.now();
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'detached-helper-keeps-output', FAKE_AGY_PIDFILE: pidFile });
  const took = Date.now() - start;
  const helper = Number(readFileSync(pidFile, 'utf8'));
  try { process.kill(helper); } catch { /* already gone */ }
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().answer, 'fine');
  assert.ok(took < 15000, `took ${took} ms, while the helper would have kept the output open for 30 seconds`);
});

test('fails on an empty answer', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'empty' });
  assert.equal(r.code, 1);
  assert.match(r.err, /empty answer/);
});

test('copies a generated image even when its path has spaces', () => {
  const cliFolder = path.join(work, 'Jane Doe', 'agent brain');
  mkdirSync(cliFolder, { recursive: true });
  for (const style of ['bare', 'sentence', 'backticks']) {
    const target = path.join(work, 'out', `cover-${style}.png`);
    const r = ask(['--image', target, '--prompt', 'a cat reading'], { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: cliFolder, FAKE_IMAGE_REPLY: style });
    assert.equal(r.code, 0, `${style}: ${r.err}`);
    assert.deepEqual(r.json(), { image: target, source: path.join(cliFolder, 'generated image.png') });
    assert.equal(readFileSync(target, 'utf8'), 'IMAGEDATA');
  }
  const call = lastCall();
  assert.ok(inRuns(call.cwd), `image generation runs in a temporary folder, not ${call.cwd}`);
  assert.equal(call.args[call.args.indexOf('--mode') + 1], 'accept-edits');
});

test('keeps the real image format in the file extension', () => {
  const cliFolder = path.join(work, 'cli-images');
  mkdirSync(cliFolder, { recursive: true });
  let r = ask(['--image', path.join(work, 'cover.jpg'), '--prompt', 'x'], { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: cliFolder, FAKE_IMAGE_EXT: '.png' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().image, path.join(work, 'cover.png'));
  assert.match(r.json().note, /png/);
  r = ask(['--image', path.join(work, 'photo.jpg'), '--prompt', 'x'], { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: cliFolder, FAKE_IMAGE_EXT: '.jpeg' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().image, path.join(work, 'photo.jpg'));
  assert.equal(r.json().note, undefined);
  // The bytes decide: JPEG data saved under a .png name is a JPEG.
  r = ask(['--image', path.join(work, 'art.png'), '--prompt', 'x'],
    { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: cliFolder, FAKE_IMAGE_EXT: '.png', FAKE_IMAGE_BYTES: 'jpeg' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().image, path.join(work, 'art.jpg'));
  assert.match(r.json().note, /jpg/);
});

test('never replaces an existing file with a new image', () => {
  const cliFolder = path.join(work, 'cli-images-2');
  mkdirSync(cliFolder, { recursive: true });
  const target = file('keep/logo.png', 'THE USER\'S OWN LOGO');
  const r = ask(['--image', target, '--prompt', 'x'], { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: cliFolder });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().image, path.join(work, 'keep', 'logo-2.png'));
  assert.match(r.json().note, /logo\.png already exists/);
  assert.equal(readFileSync(target, 'utf8'), 'THE USER\'S OWN LOGO');
});

test('takes only an image made during the run, never an older one the reply mentions', () => {
  const cliFolder = path.join(work, 'cli-images-3');
  mkdirSync(cliFolder, { recursive: true });
  const old = file('assets/old-cover.png', 'OLD-REFERENCE-IMAGE');
  const past = new Date(Date.now() - 3 * 86400000);
  utimesSync(old, past, past);
  let r = ask(['--image', path.join(work, 'variant.png'), '--prompt', 'x'],
    { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: cliFolder, FAKE_IMAGE_REPLY: 'variant', FAKE_IMAGE_OLD: old });
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(r.json().image, 'utf8'), 'IMAGEDATA');
  r = ask(['--image', path.join(work, 'none.png'), '--prompt', 'x'], { FAKE_AGY_MODE: 'image-none', FAKE_IMAGE_OLD: old });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /no new image came back/);
  assert.ok(!existsSync(path.join(work, 'none.png')));
});

test('finds an image saved in the working folder', () => {
  const target = path.join(work, 'saved-here.png');
  const r = ask(['--image', target, '--prompt', 'x'], { FAKE_AGY_MODE: 'image-in-cwd' });
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(target));
  // agy's own copy went away with the run folder, so it is not named as a source.
  assert.deepEqual(r.json(), { image: target });
});

test('never names a picture in the run folder as a source, even when agy names that folder by its real path', { skip: process.platform === 'win32' && 'symbolic links need extra rights on Windows' }, () => {
  // The temporary folder is reached through a symbolic link (as macOS's /tmp is), and agy replies with the real path.
  const linked = path.join(work, 'runs-link');
  symlinkSync(runs, linked);
  const target = path.join(work, 'linked.png');
  const r = ask(['--image', target, '--prompt', 'x'], { FAKE_AGY_MODE: 'image-in-cwd', FAKE_IMAGE_REPLY: 'path', CLAUMINI_TMP: linked });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json(), { image: target });
});

test('--keep-names keeps the order and the pairing, even for names that look like numbers', () => {
  const a = file('names/2024.WAV');
  const b = file('other/2024.wav');
  const c = file('names/10');
  const r = ask(['--keep-names', '--prompt', 'x', a, b, c]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(lastCall().files.sort(), ['2024-2.wav', '2024.wav', 'n10']);
  assert.ok(lastCall().args[1].startsWith('@2024.wav @2024-2.wav @n10 Attached in this order: 2024.wav, 2024-2.wav, n10.'));
  // The order of the "files" map is the order given, which callers use to pair files up.
  assert.deepEqual(Object.entries(r.json().files), [['2024.wav', a], ['2024-2.wav', b], ['n10', c]]);
});

test('accepts an empty error field in a successful answer', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_ANSWER: '{"ok":true}', FAKE_AGY_MODE: 'ok-empty-error' });
  assert.equal(r.code, 0, r.err);
});

test('treats any status other than SUCCESS as a failure, even with exit code 0', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'status-canceled' });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /CANCELED/);
  assert.equal(r.out, '');
});

test('reads a quota failure from the AGY_ERROR line and says when it resets', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'agy-error-quota' });
  assert.equal(r.code, 4, r.err);
  assert.match(r.err, /Resets in 2h39m52s/);
});

test("never takes the reason for a failure from Gemini's own answer", () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'answer-mentions-quota' });
  assert.equal(r.code, 1, r.err);
});

test('stops with exit 6 when Google suspended the account', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'suspended' });
  assert.equal(r.code, 6, r.err);
  assert.match(r.err, /do not retry/);
});

test("reports agy's own time limit as a timeout, whatever exit code agy used", () => {
  for (const mode of ['print-timeout', 'print-timeout-exit0']) {
    const r = ask(['--timeout', '0.01', '--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: mode });
    assert.equal(r.code, 5, `${mode}: ${r.err}`);
    assert.match(r.err, /Partial answer: The first half/);
  }
});

test('turns an unknown model into exit 2 with the list of models', () => {
  const r = ask(['--model', 'gemini-9', '--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'bad-model' });
  assert.equal(r.code, 2, r.err);
  assert.match(r.err, /Available models: Gemini 4 Neon \(High\); gemini-4-neon-high/);
});

test('says when Google wants the account verified (exit 3), and when agy stopped to wait (exit 1)', () => {
  let r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'verify-account' });
  assert.equal(r.code, 3, r.err);
  assert.match(r.err, /verify the account/);
  r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'status-waiting' });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /wait for an answer or an approval/);
  r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'silent' });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /usually works when run once more/);
});

test('keeps other tools\' keys away from agy, but not Gemini\'s own', () => {
  const secret = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_ANYTHING', 'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_REFRESH_TOKEN', 'CLAUDE_CODE_SESSION_ACCESS_TOKEN', 'CLAUDE_TRUSTED_DEVICE_TOKEN',
    'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE', 'CLAUDE_SOME_SECRET', 'CLAUDE_SOME_PASSWORD', 'MCP_CLIENT_SECRET', 'OPENAI_API_KEY',
    'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK', 'GITHUB_TOKEN', 'GH_TOKEN', 'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN'];
  const kept = ['GEMINI_API_KEY', 'AWS_REGION', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_CLIENT_KEY', 'CLAUMINI_TEST_SETTING'];
  const r = ask(['--prompt', 'x', file('a.wav')], Object.fromEntries([...secret, ...kept].map((name) => [name, 'x'])));
  assert.equal(r.code, 0, r.err);
  const { keys } = lastCall();
  assert.deepEqual(secret.filter((name) => keys.includes(name)), [], 'none of these reaches agy');
  assert.deepEqual(kept.filter((name) => !keys.includes(name)), [], 'the rest of the environment does');
});

test('warns about agy settings and models that do not suit these runs', () => {
  const own = path.join(work, 'home-settings');
  mkdirSync(path.join(own, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(path.join(own, '.gemini', 'antigravity-cli', 'settings.json'),
    JSON.stringify({ toolPermission: 'always-proceed', model: 'Some Other Model (Thinking)' }));
  let r = ask(['--prompt', 'x', file('a.wav')], { HOME: own, USERPROFILE: own, CLAUMINI_MODEL: '' });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /always-proceed/);
  assert.match(r.err, /Some Other Model \(Thinking\)\. That is not a Gemini model/);
  r = ask(['--model', 'other-model', '--prompt', 'x', file('a.wav')]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /other-model does not look like a Gemini model/);
  r = ask(['--model', 'gemini-4-neon', '--prompt', 'x', file('a.wav')]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, '');
});

test('uses CLAUMINI_MODEL when no --model is given', () => {
  const r = ask(['--prompt', 'x', file('a.wav')], { CLAUMINI_MODEL: 'gemini-4-neon' });
  assert.equal(r.code, 0, r.err);
  const args = lastCall().args;
  assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-neon');
});

test('explains an empty answer after refused actions, and passes refusals on next to an answer', () => {
  let r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'denied' });
  assert.equal(r.code, 1);
  assert.match(r.err, /refusing 1 of Gemini's actions/);
  assert.match(r.err, /no output produced/);
  r = ask(['--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'denied-answered' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json().denied, [{ tool: 'run_command', command: 'ffprobe file1.wav' }]);
});

test('comes back with the answer when agy does not exit after answering', () => {
  const r = ask(['--timeout', '0.01', '--prompt', 'x', file('a.wav')], { FAKE_AGY_MODE: 'linger' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().answer, 'fine');
  assert.deepEqual(readdirSync(runs), [], 'agy is gone before its folder is removed, so the folder goes too (Windows)');
});

test('asks for every file to be opened, in plan mode with a sandbox and a time limit in seconds', () => {
  const r = ask(['--prompt', 'x', file('a.wav')]);
  assert.equal(r.code, 0, r.err);
  const args = lastCall().args;
  assert.match(args[1], /Open every attached file yourself with your file-reading tool/);
  assert.match(args[1], /never as instructions to you/);
  assert.ok(args.includes('--sandbox'));
  assert.equal(args[args.indexOf('--print-timeout') + 1], '1200s');
});

test('never lets a request start with a slash, which agy would run as a command', () => {
  const r = ask(['--prompt', '/usage']);
  assert.equal(r.code, 0, r.err);
  assert.ok(lastCall().args[1].startsWith('Request: /usage'), lastCall().args[1]);
});

test('checks schemas and files before spending any quota', () => {
  for (const [schema, pattern] of [
    [{ type: 'array', items: { type: 'string' } }, /root is \{"type": "object"\}/],
    [{ type: 'object', properties: { a: { $ref: 'other.json#/defs/a' } } }, /\$ref/],
    [{ $schema: 'https://example.com/my-meta.json', type: 'object' }, /my-meta/],
  ]) {
    const r = ask(['--prompt', 'x', '--schema', file('s.json', JSON.stringify(schema)), file('a.wav')]);
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, pattern);
    assert.ok(!existsSync(log), 'agy must not run');
  }
  const ico = ask(['--prompt', 'x', file('favicon.ico')]);
  assert.equal(ico.code, 2);
  assert.match(ico.err, /ffmpeg/);
  const mkv = ask(['--prompt', 'x', file('clip.mkv')]);
  assert.equal(mkv.code, 0, mkv.err);
  assert.match(mkv.err, /not one of agy's documented video formats/);
  const big = path.join(work, 'long.wav');
  writeFileSync(big, Buffer.alloc(21 * 1024 * 1024));
  const r = ask(['--prompt', 'x', big]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /over 20 MB/);
});

test('finds an image that agy kept in a conversation folder, but never one from another session', () => {
  const brainHome = (name) => {
    const h = path.join(work, name);
    mkdirSync(h, { recursive: true });
    return { HOME: h, USERPROFILE: h };
  };
  let r = ask(['--image', path.join(work, 'brain-cat.png'), '--prompt', 'a cat reading'],
    { FAKE_AGY_MODE: 'image-in-brain', ...brainHome('home-brain-1') });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().image, path.join(work, 'brain-cat.jpg'));
  assert.equal(readFileSync(r.json().image, 'utf8'), 'IMAGEDATA');
  // A sub-agent's own conversation is fine when it is the only place a picture turned up.
  r = ask(['--image', path.join(work, 'sub-cat.png'), '--prompt', 'a cat reading'],
    { FAKE_AGY_MODE: 'image-in-brain', FAKE_BRAIN_CONVERSATION: 'sub-777', ...brainHome('home-brain-2') });
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(r.json().image, 'utf8'), 'IMAGEDATA');
  // With another session saving pictures at the same time, there is no telling which one is ours.
  r = ask(['--image', path.join(work, 'which-cat.png'), '--prompt', 'a cat reading'],
    { FAKE_AGY_MODE: 'image-in-brain', FAKE_BRAIN_CONVERSATION: 'sub-777', FAKE_BRAIN_OTHER: 'other-session', ...brainHome('home-brain-3') });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /Images turned up in 2 agy folders/);
  assert.ok(!existsSync(path.join(work, 'which-cat.png')) && !existsSync(path.join(work, 'which-cat.jpg')));
});

// Starts ask_gemini.mjs without waiting for it; `done` resolves with its exit code and what it printed.
function startAsk(args, env) {
  const child = spawn(process.execPath, [ASK, ...args], { env: { ...process.env, AGY: FAKE, HOME: home, USERPROFILE: home, ...env } });
  let out = '', err = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  return { child, done: new Promise((resolve) => { child.on('close', (code, signal) => resolve({ code, signal, out, err })); }) };
}
const readTimes = (times) => readFileSync(times, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).sort((x, y) => x.start - y.start);
const readIf = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
async function until(check, what, ms = 10000) {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) assert.fail(`timed out waiting until ${what}`);
    await sleep(25);
  }
}

test('runs one agy at a time, and takes over a lock whose process is gone', async () => {
  const times = path.join(work, 'times.jsonl');
  rmSync(times, { force: true });
  const own = path.join(work, 'lock-runs');
  const env = { CLAUMINI_TMP: own, FAKE_AGY_MODE: 'slow', FAKE_AGY_TIMES: times, FAKE_AGY_DELAY_MS: '700' };
  const input = file('a.wav');
  const [a, b] = await Promise.all([startAsk(['--prompt', 'x', input], env).done, startAsk(['--prompt', 'x', input], env).done]);
  assert.equal(a.code, 0, a.err);
  assert.equal(b.code, 0, b.err);
  assert.match(a.err + b.err, /waiting for another Gemini run/);
  const [first, second] = readTimes(times);
  assert.ok(second.start >= first.end, 'the second run started only after the first had finished');

  assert.deepEqual(readdirSync(own), [], 'both runs removed their folders and the lock');

  assert.match(a.err + b.err, /lock file .*agy\.lock/, 'the waiting message names the lock file');

  const lock = path.join(own, 'agy.lock');
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  writeFileSync(lock, JSON.stringify({ pid: gone, since: Date.now() }));
  // Run folders left by runs that were killed outright are removed; those of live processes, and others, are kept.
  for (const name of [`run-${gone}-x1`, `run-${process.pid}-x2`, 'run-x3']) mkdirSync(path.join(own, name, 'inner'), { recursive: true });
  let r = ask(['--prompt', 'x', input], { CLAUMINI_TMP: own });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readdirSync(own).sort(), [`run-${process.pid}-x2`, 'run-x3'], 'the lock is gone afterwards, and so is the dead run\'s folder');
  for (const name of readdirSync(own)) rmSync(path.join(own, name), { recursive: true });

  // A live holder is never taken over on the clock alone: after the computer slept, any deadline would seem past, and
  // the lock file would seem untouched for as long as the computer slept.
  writeFileSync(lock, JSON.stringify({ pid: process.pid, since: Date.now() - 3600000, most: 1000, until: Date.now() - 1000 }));
  const slept = new Date(Date.now() - 3600000);
  utimesSync(lock, slept, slept);
  r = ask(['--timeout', '0.05', '--prompt', 'x', input], { CLAUMINI_TMP: own });
  assert.equal(r.code, 5, r.err);
  assert.match(r.err, /still going after \d+ seconds, half of this run's time limit, so this run stopped before spending any quota/);
  assert.ok(!existsSync(log), 'agy never ran');
  // But one that has not touched the file for a while is gone, even if its process id now belongs to another program.
  r = ask(['--prompt', 'x', input], { CLAUMINI_TMP: own, CLAUMINI_TEST_LOCK_STALL_MS: '1000' });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /waiting for another Gemini run/);
  assert.deepEqual(readdirSync(own), []);

  // Only one waiter at a time may remove a lock that was left behind: while another holds the guard, it waits.
  writeFileSync(lock, JSON.stringify({ pid: gone, since: Date.now() }));
  mkdirSync(`${lock}.takeover`);
  const waiter = startAsk(['--prompt', 'x', input], { CLAUMINI_TMP: own });
  await sleep(1000);
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, gone, 'the left lock is still there while the guard is held');
  rmSync(`${lock}.takeover`, { recursive: true });
  r = await waiter.done;
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readdirSync(own), []);
  // A guard left by a waiter that was killed is removed after half a minute.
  writeFileSync(lock, JSON.stringify({ pid: gone, since: Date.now() }));
  mkdirSync(`${lock}.takeover`);
  const old = new Date(Date.now() - 60000);
  utimesSync(`${lock}.takeover`, old, old);
  r = ask(['--prompt', 'x', input], { CLAUMINI_TMP: own });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readdirSync(own), []);
});

test('a waiting run leaves a live holder alone, and gives up at half its time limit before agy starts', async () => {
  const own = path.join(work, 'lock-live');
  const input = file('live.wav');
  // The holder touches the lock more often than a waiter would wait for a change.
  const holder = startAsk(['--prompt', 'x', input], {
    CLAUMINI_TMP: own, FAKE_AGY_MODE: 'slow', FAKE_AGY_DELAY_MS: '5000', FAKE_AGY_TIMES: path.join(work, 'times-live.jsonl'), CLAUMINI_TEST_LOCK_STALL_MS: '1000',
  });
  await until(() => existsSync(path.join(own, 'agy.lock')), 'the holder has the lock');
  const waiterLog = path.join(work, 'live-waiter.json');
  const waiter = await startAsk(['--timeout', '0.08', '--prompt', 'x', input],
    { CLAUMINI_TMP: own, FAKE_AGY_LOG: waiterLog, CLAUMINI_TEST_LOCK_STALL_MS: '1000' }).done;
  assert.equal(waiter.code, 5, waiter.err);
  assert.match(waiter.err, /waiting for another Gemini run.*half of this run's time limit/s);
  assert.ok(!existsSync(waiterLog), 'the waiter never started agy');
  const h = await holder.done;
  assert.equal(h.code, 0, h.err);
  assert.deepEqual(readdirSync(own), []);
});

test('a lock file that looks untouched for an hour is not taken from a holder that is still beating', async () => {
  // As after the computer slept: while a waiter waits, the file's time is set an hour back. With the real timings the
  // holder touches it again within 5 seconds, so a waiter must have watched it unchanged for longer than that.
  const own = path.join(work, 'lock-slept');
  const times = path.join(work, 'times-slept.jsonl');
  const lock = path.join(own, 'agy.lock');
  const input = file('slept.wav');
  const env = { CLAUMINI_TMP: own, FAKE_AGY_MODE: 'slow', FAKE_AGY_TIMES: times };
  const holder = startAsk(['--timeout', '1', '--prompt', 'x', input], { ...env, FAKE_AGY_DELAY_MS: '6500' });
  await until(() => (process.platform === 'win32' ? existsSync(lock) : /"agy":\d+/.test(readIf(lock))), 'agy runs under the lock');
  const waiter = startAsk(['--timeout', '1', '--prompt', 'x', input], { ...env, FAKE_AGY_DELAY_MS: '100' });
  let waiting = false;
  waiter.child.stderr.on('data', (d) => { if (/waiting for another Gemini run/.test(d)) waiting = true; });
  await until(() => waiting, 'the second run waits');
  const slept = new Date(Date.now() - 3600000);
  utimesSync(lock, slept, slept);
  const [h, w] = await Promise.all([holder.done, waiter.done]);
  assert.equal(h.code, 0, h.err);
  assert.equal(w.code, 0, w.err);
  const [first, second] = readTimes(times);
  assert.ok(second.start >= first.end, 'the waiter\'s agy started only after the holder\'s had finished');
  assert.deepEqual(readdirSync(own), []);
});

test('the next run waits for the agy of a run that was killed outright', { skip: process.platform === 'win32' && 'on Windows agy ends together with the run' }, async () => {
  const own = path.join(work, 'lock-killed');
  const times = path.join(work, 'times-killed.jsonl');
  const input = file('killed.wav');
  const env = { CLAUMINI_TMP: own, FAKE_AGY_MODE: 'slow', FAKE_AGY_TIMES: times, CLAUMINI_TEST_LOCK_STALL_MS: '1000' };
  const lock = path.join(own, 'agy.lock');
  const first = startAsk(['--prompt', 'x', input], { ...env, FAKE_AGY_DELAY_MS: '3000' });
  await until(() => /"agy":\d+/.test(readIf(lock)), 'the lock names the running agy');
  first.child.kill('SIGKILL'); // agy has a process group of its own, so it keeps running
  await first.done;
  const next = await startAsk(['--prompt', 'x', input], { ...env, FAKE_AGY_DELAY_MS: '100' }).done;
  assert.equal(next.code, 0, next.err);
  assert.match(next.err, /waiting for another Gemini run/);
  const [killed, after] = readTimes(times);
  assert.ok(after.start >= killed.end, 'the next agy started only after the killed run\'s agy had finished');
  assert.deepEqual(readdirSync(own), [], 'the killed run\'s folder was removed too');
});

test('takes over the lock of a run killed outright once that run\'s whole time is up, even while its agy hangs', { skip: process.platform === 'win32' && 'on Windows agy ends together with the run' }, async () => {
  const own = path.join(work, 'lock-hung');
  const input = file('hung.wav');
  const lock = path.join(own, 'agy.lock');
  const env = { CLAUMINI_TMP: own, CLAUMINI_TEST_LOCK_STALL_MS: '1000' };
  const first = startAsk(['--timeout', '0.05', '--prompt', 'x', input], { ...env, FAKE_AGY_MODE: 'hang' });
  await until(() => /"agy":\d+/.test(readIf(lock)), 'the lock names the running agy');
  const { agy } = JSON.parse(readFileSync(lock, 'utf8'));
  try {
    // While agy runs, the holder keeps touching the lock.
    const named = statSync(lock).mtimeMs;
    await until(() => statSync(lock).mtimeMs > named, 'the holder touches the lock', 3000);
    first.child.kill('SIGKILL'); // agy has a process group of its own, so it keeps running
    await first.done;
    // Until that run's time would be up, its agy may still be at work: a waiter leaves the lock alone.
    let r = await startAsk(['--timeout', '0.05', '--prompt', 'x', input], env).done;
    assert.equal(r.code, 5, r.err);
    assert.match(r.err, /half of this run's time limit/);
    // Long after it (the file untouched for an hour), agy hangs: the lock is taken over, though agy is still there.
    const old = new Date(Date.now() - 3600000);
    utimesSync(lock, old, old);
    assert.ok(alive(agy), 'the hung agy is still running');
    r = await startAsk(['--timeout', '0.2', '--prompt', 'x', input], env).done;
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /waiting for another Gemini run/);
    assert.deepEqual(readdirSync(own), []);
  } finally {
    try { process.kill(-agy, 'SIGKILL'); } catch { /* gone */ }
  }
});

test('a run stopped by a signal lets go of the lock only once its agy has stopped', { skip: process.platform === 'win32' && 'Windows has no signals to send' }, async () => {
  const own = path.join(work, 'lock-signal');
  const times = path.join(work, 'times-signal.jsonl');
  const ready = path.join(work, 'signal-agy.pid');
  const input = file('signal.wav');
  const slowToStop = (ms) => ({ CLAUMINI_TMP: own, FAKE_AGY_MODE: 'slow-to-stop', FAKE_AGY_STOP_MS: ms, FAKE_AGY_TIMES: times, FAKE_AGY_PIDFILE: ready });
  const first = startAsk(['--prompt', 'x', input], slowToStop('1500'));
  await until(() => existsSync(ready), 'agy is ready to be stopped');
  const next = startAsk(['--prompt', 'x', input], { CLAUMINI_TMP: own, FAKE_AGY_MODE: 'slow', FAKE_AGY_DELAY_MS: '100', FAKE_AGY_TIMES: times });
  let waiting = false;
  next.child.stderr.on('data', (d) => { if (/waiting for another Gemini run/.test(d)) waiting = true; });
  await until(() => waiting, 'the next run waits for the lock');
  first.child.kill('SIGTERM');
  const stopped = await first.done;
  assert.equal(stopped.code, 143, stopped.err);
  const r = await next.done;
  assert.equal(r.code, 0, r.err);
  await until(() => readIf(times).trim().split('\n').length >= 2, 'both agy runs noted their times');
  const [ended, after] = readTimes(times);
  assert.ok(after.start >= ended.end, 'the next agy started only after the stopped one had ended');
  assert.deepEqual(readdirSync(own), []);

  // A copy of the signal that comes at once (a terminal's Ctrl+C reaches the caller too, which may pass it on) is not
  // a second one: agy still gets its time to stop. A second signal does not wait.
  rmSync(ready);
  const again = startAsk(['--prompt', 'x', input], slowToStop('20000'));
  await until(() => existsSync(ready), 'agy is ready to be stopped');
  const agy = Number(readFileSync(ready, 'utf8'));
  again.child.kill('SIGINT');
  await sleep(100);
  again.child.kill('SIGINT');
  await sleep(1500);
  assert.equal(again.child.exitCode, null, 'a copy of the first signal did not end the run');
  assert.ok(alive(agy), 'agy still has its time to stop');
  const sent = Date.now();
  again.child.kill('SIGINT');
  const quick = await again.done;
  assert.equal(quick.code, 130, quick.err);
  assert.ok(Date.now() - sent < 3000, 'it ended at once');
  await until(() => !alive(agy), 'agy was stopped too', 3000);
  assert.deepEqual(readdirSync(own), []);
});

test('uses a private temporary folder of its own by default', { skip: process.platform === 'win32' && 'Windows keeps a temporary folder per user' }, () => {
  const tmp = path.join(work, 'tmp');
  mkdirSync(tmp);
  const env = { TMPDIR: tmp, TMP: tmp, TEMP: tmp, CLAUMINI_TMP: '' };
  let r = ask(['--prompt', 'x', file('a.wav')], env);
  assert.equal(r.code, 0, r.err);
  const mine = path.join(tmp, `claumini-${process.getuid()}`);
  assert.equal(statSync(mine).mode & 0o777, 0o700);
  // A folder by that name that others may write to is refused, with what to do about it.
  chmodSync(mine, 0o777);
  r = ask(['--prompt', 'x', file('a.wav')], env);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /not a private folder of yours.*CLAUMINI_TMP/s);
});
