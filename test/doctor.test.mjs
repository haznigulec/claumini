// Tests for skills/claumini/scripts/doctor.mjs with a fake agy and a fake claude:
//   node --test test/doctor.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BILLED, billedEnv, NEWER_SWITCH } from './billing.mjs';
import { planted } from './planted.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCTOR = path.join(HERE, '../skills/claumini/scripts/doctor.mjs');
const work = mkdtempSync(path.join(os.tmpdir(), 'claumini-doctor-test-'));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 5 }));

const log = path.join(work, 'agy-call.json');
const calls = path.join(work, 'agy-calls.jsonl');
function doctor(env = {}, home = path.join(work, 'empty-home')) {
  mkdirSync(home, { recursive: true });
  rmSync(log, { force: true });
  rmSync(calls, { force: true });
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (/^(?:ANTHROPIC_|CLAUDE_CODE_USE_|GEMINI_API_KEY$|AGY_ADC_AUTH$|CLAUMINI_MODEL$|CLAUDE_CONFIG_DIR$)/.test(k)) delete clean[k];
  const r = spawnSync(process.execPath, [DOCTOR, '--json'], {
    encoding: 'utf8',
    env: {
      ...clean, AGY: path.join(HERE, 'fake-agy.mjs'), CLAUDE: path.join(HERE, 'fake-claude.mjs'), FAKE_AGY_LOG: log, FAKE_AGY_CALLS: calls,
      HOME: home, USERPROFILE: home, ...env,
    },
  });
  const report = JSON.parse(r.stdout);
  return { code: r.status, report, check: (name) => report.checks.find((c) => c.name === name) };
}
// A home folder whose agy settings (and global rules) are these.
function homeWith(name, settings, rules) {
  const home = path.join(work, name);
  mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  if (settings) writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify(settings));
  if (rules) writeFileSync(path.join(home, '.gemini', 'GEMINI.md'), rules);
  return home;
}
const lastAgyCall = () => JSON.parse(readFileSync(log, 'utf8')).args;
const agyCalls = () => readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const KEYS = 'No Anthropic API key or cloud provider in the environment';

test('is ready when both tools are installed and signed in', () => {
  const r = doctor();
  assert.equal(r.code, 0, JSON.stringify(r.report, null, 2));
  assert.equal(r.report.ready, true);
  assert.equal(r.check('Antigravity CLI (agy) installed').detail, '1.5.30');
  assert.equal(r.check('agy signed in').ok, true);
  assert.match(r.check('A Gemini model for media').detail, /gemini-4-neon-high/);
  assert.equal(r.check('Claude Code signed in').detail, 'signed in with claude.ai, until 2099-01-01');
  assert.equal(r.check(KEYS).ok, true);
  assert.equal(r.check('Claude Code uses your plan'), undefined);
});

test('asks the person to sign in to agy, and says so in the exit code', () => {
  const r = doctor({ FAKE_AGY_MODE: 'not-signed-in' });
  assert.equal(r.code, 1);
  assert.equal(r.check('agy signed in').ok, false);
  assert.match(r.check('agy signed in').fix, /agy login/);
});

test('says how to install agy when it is missing', () => {
  const r = doctor({ AGY: path.join(work, 'no-such-agy') });
  assert.equal(r.code, 1);
  assert.match(r.check('Antigravity CLI (agy) installed').fix, /install\.sh/);
});

test('notes an API key, a sign-in about to expire and agy settings that matter, without blocking', () => {
  const home = homeWith('home-with-settings', { toolPermission: 'strict', useG1Credits: true }, 'Always answer in French.');
  const soon = new Date(Date.now() + 2 * 86400000).toISOString();
  const r = doctor({ ANTHROPIC_API_KEY: 'sk-test', FAKE_CLAUDE_EXPIRES: soon, CLAUMINI_MODEL: 'some-other-model' }, home);
  assert.equal(r.code, 0, 'notes do not block');
  assert.equal(r.check(KEYS).ok, false);
  assert.equal(r.check('Claude Code sign-in not about to expire').ok, false);
  assert.equal(r.check('agy permission setting').detail, 'toolPermission: strict');
  assert.equal(r.check('agy AI credits').ok, false);
  assert.equal(r.check('A Gemini model for media').ok, false);
  assert.match(r.check('agy global rules').detail, /GEMINI\.md$/);
});

test('checks the Gemini API key instead of a sign-in when agy runs on one', () => {
  const home = homeWith('home-api-key', { modelProvider: 'gemini' });
  // agy keeps no sign-in on this route, so `agy login --status` would say "not signed in".
  let r = doctor({ FAKE_AGY_MODE: 'not-signed-in', GEMINI_API_KEY: 'test-key' }, home);
  assert.equal(r.code, 0, JSON.stringify(r.report, null, 2));
  assert.equal(r.check('Gemini API key for agy').ok, true);
  assert.equal(r.check('agy signed in'), undefined);
  assert.match(r.check('agy runs on a Gemini API key').fix, /billing turned on/);
  r = doctor({ FAKE_AGY_MODE: 'not-signed-in' }, home);
  assert.equal(r.code, 1);
  assert.match(r.check('Gemini API key for agy').fix, /GEMINI_API_KEY/);
});

test('spends no model turn when agy sends slash commands to the model', () => {
  // With no model saved anywhere, doctor would otherwise ask agy for its model with `-p /model`.
  let r = doctor({}, homeWith('home-no-slash-no-model', { disableSlashCommands: true }));
  assert.equal(r.code, 0, JSON.stringify(r.report, null, 2));
  assert.deepEqual(agyCalls().filter((args) => args.includes('-p')), [], 'agy was never given a request');
  const home = homeWith('home-no-slash', { disableSlashCommands: true, model: 'Gemini 4 Neon (High)' });
  r = doctor({}, home);
  assert.equal(r.code, 0, JSON.stringify(r.report, null, 2));
  assert.equal(r.check('A Gemini model for media').detail, 'saved in agy: Gemini 4 Neon (High)');
  assert.equal(lastAgyCall()[0], 'usage', 'no `-p /model` after `agy usage`');
  // An agy too old for `agy login --status` cannot be checked without a turn: a note, not a failure.
  r = doctor({ FAKE_AGY_VERSION: '1.5.10' }, home);
  assert.equal(r.code, 0, JSON.stringify(r.report, null, 2));
  assert.equal(r.check('agy signed in').kind, 'note');
  assert.ok(!lastAgyCall().includes('-p'), 'agy was never given a request');
});

test('checks the sign-in of an older agy through /usage, and suggests an update', () => {
  let r = doctor({ FAKE_AGY_VERSION: '1.5.10' });
  assert.equal(r.code, 0, JSON.stringify(r.report, null, 2));
  assert.equal(r.check('agy signed in').ok, true);
  assert.equal(r.check('agy 1.5.29 or newer').ok, false);
  assert.match(r.check('agy 1.5.29 or newer').fix, /agy update/);
  r = doctor({ FAKE_AGY_VERSION: '1.5.10', FAKE_AGY_MODE: 'not-signed-in' });
  assert.equal(r.code, 1);
  assert.equal(r.check('agy signed in').ok, false);
});

test('checks the Claude sign-in the way run_claude.mjs uses it, without API keys', () => {
  // A key in the environment would make `claude auth status` say "signed in", although run_claude.mjs leaves it out.
  let r = doctor({ ANTHROPIC_API_KEY: 'sk-test', FAKE_CLAUDE_MODE: 'not-signed-in' });
  assert.equal(r.check('Claude Code signed in').ok, false);
  assert.match(r.check(KEYS).detail, /ANTHROPIC_API_KEY/);
  // Every variable that bills something else is named, and none of them reaches `claude auth status`.
  r = doctor(billedEnv());
  assert.equal(r.check('Claude Code signed in').detail, 'signed in with claude.ai, until 2099-01-01');
  assert.equal(r.check('Claude Code uses your plan'), undefined);
  assert.deepEqual(r.check(KEYS).detail.replace(/ set$/, '').split(', ').sort(), [...BILLED, NEWER_SWITCH].sort(), 'each of them is named');
  // A provider switched on in Claude Code's own settings applies whatever the environment says.
  r = doctor({ FAKE_CLAUDE_PROVIDER: 'anthropicGoogleCloud' });
  assert.equal(r.check('Claude Code uses your plan').ok, false);
  assert.match(r.check('Claude Code uses your plan').detail, /anthropicGoogleCloud/);
  // A key that comes from Claude Code's own settings is used by every claude -p run, also next to an auth token there.
  for (const helper of ['1', 'beside-token']) {
    r = doctor({ FAKE_CLAUDE_HELPER: helper });
    assert.equal(r.check('Claude Code uses your plan')?.ok, false, helper);
    assert.match(r.check('Claude Code uses your plan').detail, /apiKeyHelper/);
  }
});

test('treats Claude Code as optional: only scripts that start Claude need its sign-in', () => {
  const r = doctor({ FAKE_CLAUDE_MODE: 'not-signed-in' });
  assert.equal(r.code, 0, JSON.stringify(r.report, null, 2));
  const check = r.check('Claude Code signed in');
  assert.equal(check.ok, false);
  assert.equal(check.kind, 'optional');
  assert.match(check.fix, /claude auth login/);
  const missing = doctor({ CLAUDE: path.join(work, 'no-such-claude') });
  assert.equal(missing.code, 0);
  assert.equal(missing.check('Claude Code installed').ok, false);
});

test('ends the checks it started when it is stopped: by its input closing (--stop-on-stdin-close) or by a signal', async () => {
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const until = async (check, what) => {
    for (const end = Date.now() + 15000; !check();) {
      if (Date.now() > end) assert.fail(`timed out waiting until ${what}`);
      await new Promise((resolve) => { setTimeout(resolve, 25); });
    }
  };
  const home = path.join(work, 'stop-home');
  mkdirSync(home, { recursive: true });
  for (const how of ['input', ...(process.platform === 'win32' ? [] : ['SIGTERM', 'SIGINT'])]) {
    const pidfile = path.join(work, `login-${how}.pid`);
    const child = spawn(process.execPath, [DOCTOR, '--json', '--stop-on-stdin-close'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env, AGY: path.join(HERE, 'fake-agy.mjs'), CLAUDE: path.join(HERE, 'fake-claude.mjs'), FAKE_AGY_MODE: 'hang-login',
        FAKE_AGY_PIDFILE: pidfile, HOME: home, USERPROFILE: home,
      },
    });
    const exited = new Promise((resolve) => { child.on('exit', (code, signal) => resolve({ code, signal })); });
    await until(() => existsSync(pidfile), 'the sign-in check has started');
    const agy = Number(readFileSync(pidfile, 'utf8'));
    if (how === 'input') child.stdin.end(); else child.kill(how);
    assert.deepEqual(await exited, { code: how === 'SIGINT' ? 130 : 143, signal: null }, how);
    await until(() => !alive(agy), `the check has stopped (${how})`);
  }
});

test('looks for ffmpeg where FFMPEG says, as audio_checks.mjs does', () => {
  const fake = path.join(work, 'fake-ffmpeg.mjs');
  writeFileSync(fake, "console.log('ffmpeg version 9.9-fake Copyright (c) the FFmpeg developers');\n");
  const found = doctor({ FFMPEG: fake });
  assert.equal(found.check('ffmpeg (optional)').ok, true, JSON.stringify(found.report, null, 2));
  assert.match(found.check('ffmpeg (optional)').detail, /^ffmpeg version 9\.9-fake/);
  const missing = doctor({ FFMPEG: path.join(work, 'no-such-ffmpeg') });
  assert.equal(missing.code, 0, 'ffmpeg is optional');
  assert.equal(missing.check('ffmpeg (optional)').ok, false);
  assert.match(missing.check('ffmpeg (optional)').fix, /set FFMPEG to its path/);
});

test('on Windows, starts the tools only from PATH, never from the folder it runs in', { skip: process.platform !== 'win32' && 'only Windows looks in the current folder first' }, () => {
  const { folder, mark, env } = planted(work);
  const home = path.join(work, 'planted-home');
  mkdirSync(home, { recursive: true });
  // A claude.cmd as npm makes one, which starts node by its bare name: cmd.exe must not take the folder's node.bat.
  const shim = path.join(work, 'npm bin', 'claude.cmd');
  mkdirSync(path.dirname(shim), { recursive: true });
  writeFileSync(shim, `@node "${path.join(HERE, 'fake-claude.mjs')}" %*\r\n`);
  const r = spawnSync(process.execPath, [DOCTOR, '--json'], { cwd: folder, encoding: 'utf8', env: { ...env, CLAUDE: shim, HOME: home, USERPROFILE: home } });
  const report = JSON.parse(r.stdout);
  assert.ok(!existsSync(mark), `a planted program ran: ${existsSync(mark) ? readFileSync(mark, 'utf8') : ''}`);
  const agy = report.checks.find((c) => c.name === 'Antigravity CLI (agy) installed');
  assert.equal(agy.ok, false, JSON.stringify(report, null, 2));
  const claude = report.checks.find((c) => c.name === 'Claude Code installed');
  assert.equal(claude.ok, true, JSON.stringify(report, null, 2));
  assert.equal(claude.detail, '2.1.346 (Claude Code)');
});

test('prints its notes for --help and rejects unknown options', () => {
  const help = spawnSync(process.execPath, [DOCTOR, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Check that everything Claumini needs/);
  const bad = spawnSync(process.execPath, [DOCTOR, '--jsn'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown option: --jsn/);
});
