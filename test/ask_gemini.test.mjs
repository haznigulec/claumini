// Tests for skills/claumini/scripts/ask_gemini.mjs, run against a fake agy (test/fake-agy.mjs). No subscription needed:
//   node --test test/ask_gemini.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync,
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
  const r = ask(['--prompt', 'x', file('a.wav')],
    { ANTHROPIC_API_KEY: 'a', ANTHROPIC_AUTH_TOKEN: 'b', GITHUB_TOKEN: 'c', OPENAI_API_KEY: 'd', GEMINI_API_KEY: 'e' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(lastCall().keys, ['GEMINI_API_KEY']);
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

test('runs one agy at a time, and takes over a lock whose process is gone', async () => {
  const times = path.join(work, 'times.jsonl');
  rmSync(times, { force: true });
  const own = path.join(work, 'lock-runs');
  const env = { ...process.env, AGY: FAKE, CLAUMINI_TMP: own, FAKE_AGY_MODE: 'slow', FAKE_AGY_TIMES: times, FAKE_AGY_DELAY_MS: '700' };
  const input = file('a.wav');
  const start = () => new Promise((resolve) => {
    const child = spawn(process.execPath, [ASK, '--prompt', 'x', input], { env });
    let err = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, err }));
  });
  const [a, b] = await Promise.all([start(), start()]);
  assert.equal(a.code, 0, a.err);
  assert.equal(b.code, 0, b.err);
  assert.match(a.err + b.err, /waiting for another Gemini run/);
  const [first, second] = readFileSync(times, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).sort((x, y) => x.start - y.start);
  assert.ok(second.start >= first.end, 'the second run started only after the first had finished');

  assert.deepEqual(readdirSync(own), [], 'both runs removed their folders and the lock');

  assert.match(a.err + b.err, /lock file .*agy\.lock/, 'the waiting message names the lock file');

  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  writeFileSync(path.join(own, 'agy.lock'), JSON.stringify({ pid: gone, since: Date.now() }));
  let r = ask(['--prompt', 'x', input], { CLAUMINI_TMP: own });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readdirSync(own), [], 'the lock is gone afterwards');

  // A process that is alive but held the lock past its own deadline (a killed run whose id was reused, say).
  writeFileSync(path.join(own, 'agy.lock'), JSON.stringify({ pid: process.pid, since: Date.now() - 3600000, until: Date.now() - 1000 }));
  r = ask(['--prompt', 'x', input], { CLAUMINI_TMP: own });
  assert.equal(r.code, 0, r.err);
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
