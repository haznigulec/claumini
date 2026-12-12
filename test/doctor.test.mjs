// Tests for skills/claumini/scripts/doctor.mjs with a fake agy and a fake claude:
//   node --test test/doctor.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCTOR = path.join(HERE, '../skills/claumini/scripts/doctor.mjs');
const work = mkdtempSync(path.join(os.tmpdir(), 'claumini-doctor-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

function doctor(env = {}, home = path.join(work, 'empty-home')) {
  mkdirSync(home, { recursive: true });
  const clean = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUMINI_MODEL', 'CLAUDE_CONFIG_DIR']) delete clean[k];
  const r = spawnSync(process.execPath, [DOCTOR, '--json'], {
    encoding: 'utf8',
    env: { ...clean, AGY: path.join(HERE, 'fake-agy.mjs'), CLAUDE: path.join(HERE, 'fake-claude.mjs'), HOME: home, USERPROFILE: home, ...env },
  });
  const report = JSON.parse(r.stdout);
  return { code: r.status, report, check: (name) => report.checks.find((c) => c.name === name) };
}

test('is ready when both tools are installed and signed in', () => {
  const r = doctor();
  assert.equal(r.code, 0, JSON.stringify(r.report, null, 2));
  assert.equal(r.report.ready, true);
  assert.equal(r.check('Antigravity CLI (agy) installed').detail, '1.5.30');
  assert.equal(r.check('agy signed in').ok, true);
  assert.match(r.check('A Gemini model for media').detail, /gemini-4-neon-high/);
  assert.equal(r.check('Claude Code signed in').detail, 'signed in with claude.ai, until 2099-01-01');
  assert.equal(r.check('No Anthropic API key in the environment').ok, true);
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
  const home = path.join(work, 'home-with-settings');
  mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ toolPermission: 'strict', useG1Credits: true }));
  const soon = new Date(Date.now() + 2 * 86400000).toISOString();
  const r = doctor({ ANTHROPIC_API_KEY: 'sk-test', FAKE_CLAUDE_EXPIRES: soon, CLAUMINI_MODEL: 'some-other-model' }, home);
  assert.equal(r.code, 0, 'notes do not block');
  assert.equal(r.check('No Anthropic API key in the environment').ok, false);
  assert.equal(r.check('Claude Code sign-in not about to expire').ok, false);
  assert.equal(r.check('agy permission setting').detail, 'toolPermission: strict');
  assert.equal(r.check('agy AI credits').ok, false);
  assert.equal(r.check('A Gemini model for media').ok, false);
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

test('prints its notes for --help and rejects unknown options', () => {
  const help = spawnSync(process.execPath, [DOCTOR, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Check that everything Claumini needs/);
  const bad = spawnSync(process.execPath, [DOCTOR, '--jsn'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown option: --jsn/);
});
