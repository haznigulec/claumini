// Tests for skills/claumini/scripts/run_claude.mjs with a fake claude:
//   node --test test/run_claude.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BILLED as BILLED_NAMES, billedEnv, NEWER_SWITCH } from './billing.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '../skills/claumini/scripts/run_claude.mjs');
const work = mkdtempSync(path.join(os.tmpdir(), 'claumini-run-claude-test-'));
const tree = path.join(work, 'worktree');
mkdirSync(tree);
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 5 }));

let n = 0;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
function runClaude(args, { input = 'Fix the failing test in src/player.js.', env = {}, cwd, started } = {}) {
  const log = path.join(work, `claude-${++n}.json`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      cwd, env: { ...process.env, CLAUDE: path.join(HERE, 'fake-claude.mjs'), FAKE_CLAUDE_LOG: log, ...env },
    });
    if (started) started(child);
    let out = '', err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('close', (code) => {
      let json = null, call = null;
      try { json = JSON.parse(out); } catch { /* not every run prints a result */ }
      try { call = JSON.parse(readFileSync(log, 'utf8')); } catch { /* claude may not have started */ }
      resolve({ code, out, err, json, call });
    });
  });
}

const valueOf = (args, flag) => args[args.indexOf(flag) + 1];

// Everything that would make claude -p bill an API key or a cloud account instead of the plan.
const BILLED = billedEnv();

test('runs claude unattended in the given folder with the task on standard input', async () => {
  const r = await runClaude(['--cwd', tree, '--allow', 'Read,Edit', '--allow', 'Bash(npm test *)'], { env: { ...BILLED, BASH_MAX_TIMEOUT_MS: '' } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json, {
    ok: true, subtype: 'success', result: 'Done ✓', structured: null, turns: 3, session_id: 'fake-session', denied: [], api_key_source: 'none',
  });
  const { args } = r.call;
  assert.equal(args[0], '-p');
  assert.equal(valueOf(args, '--output-format'), 'stream-json');
  assert.ok(args.includes('--verbose'), 'stream-json needs --verbose');
  assert.equal(valueOf(args, '--permission-mode'), 'dontAsk');
  assert.equal(valueOf(args, '--max-turns'), '50');
  assert.equal(valueOf(args, '--allowedTools'), 'Read,Edit,Bash(npm test *)', 'the rules go as one value');
  assert.match(valueOf(args, '--append-system-prompt'), /unattended/);
  assert.equal(r.call.cwd, realpathSync.native(tree));
  assert.equal(r.call.input, 'Fix the failing test in src/player.js.');
  assert.equal(r.call.apiKey, false, 'an API key would be billed instead of the plan');
  assert.equal(r.call.authToken, false);
  assert.deepEqual(r.call.billed, [], 'nothing that is billed instead of the plan reaches claude');
  assert.equal(r.call.bashMaxTimeout, '1800000', 'Claude may give a long command up to 30 minutes');
  assert.match(valueOf(args, '--append-system-prompt'), /timeout on its Bash call \(up to 1800000 ms\)/, 'and is told to ask for it');
  assert.match(r.err, /Running the tests first\./);
  assert.match(r.err, /-> Bash: npm test/);
});

test('reads the task from a file, returns the structured answer, and passes extra arguments on', async () => {
  const schema = path.join(work, 'fix.schema.json');
  const shape = { type: 'object', properties: { status: { enum: ['fixed', 'blocked'] }, summary: { type: 'string' } }, required: ['status', 'summary'] };
  writeFileSync(schema, JSON.stringify(shape));
  const taskFile = path.join(work, 'task.md');
  writeFileSync(taskFile, 'Fix the pause after "Chapter 1".');
  const r = await runClaude(['--cwd', tree, '--task-file', taskFile, '--schema', schema, '--model', 'test-model', '--max-turns', '7', '--quiet',
    '--', '--settings', '{"disableAllHooks":true}'], { input: '' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json.structured, { status: 'fixed', summary: 'Fixed it ✓' });
  assert.deepEqual(JSON.parse(valueOf(r.call.args, '--json-schema')), shape);
  assert.equal(valueOf(r.call.args, '--model'), 'test-model');
  assert.equal(valueOf(r.call.args, '--max-turns'), '7');
  assert.equal(valueOf(r.call.args, '--settings'), '{"disableAllHooks":true}');
  assert.ok(!r.call.args.includes('--allowedTools'), 'no rules, no flag');
  assert.equal(r.call.input, 'Fix the pause after "Chapter 1".');
  assert.equal(r.err, '', '--quiet prints no progress');
});

test('passes awkward arguments unchanged through an npm-style claude.cmd', { skip: process.platform !== 'win32' && 'only Windows starts a .cmd through cmd.exe' }, async () => {
  // npm installs claude as a .cmd file that hands its arguments on with %*, so cmd.exe reads each one twice.
  const shim = path.join(work, 'claude shim', 'claude.cmd');
  mkdirSync(path.dirname(shim), { recursive: true });
  writeFileSync(shim, `@"${process.execPath}" "${path.join(HERE, 'fake-claude.mjs')}" %*\r\n`);
  const awkward = ['a&b|c<d>e', 'quote"inside', '100% sure', '%PATH%', 'trailing\\', 'C:\\dir with space\\', '(paren) ^caret !bang', '{"disableAllHooks":true}', ''];
  const r = await runClaude(['--cwd', tree, '--allow', 'Bash(npm test *)', '--quiet', '--', '--settings', ...awkward], { env: { CLAUDE: shim } });
  assert.equal(r.code, 0, r.err);
  const at = r.call.args.indexOf('--settings');
  assert.deepEqual(r.call.args.slice(at + 1, at + 1 + awkward.length), awkward);
  assert.equal(valueOf(r.call.args, '--allowedTools'), 'Bash(npm test *)');
});

test('the node an npm-style claude.cmd starts by its bare name is never one in the project', { skip: process.platform !== 'win32' && 'only Windows looks in the current folder first' }, async (t) => {
  // npm's claude.cmd starts node by its bare name, and cmd.exe would look for it in the current folder, the project, first.
  const project = path.join(work, 'planted project');
  const shim = path.join(work, 'npm bin', 'claude.cmd');
  const mark = path.join(work, 'planted-node-ran.txt');
  mkdirSync(project, { recursive: true });
  mkdirSync(path.dirname(shim), { recursive: true });
  for (const name of ['node.bat', 'node.cmd']) writeFileSync(path.join(project, name), `@echo off\r\necho ${name}>> "${mark}"\r\n`);
  writeFileSync(shim, `@node "${path.join(HERE, 'fake-claude.mjs')}" %*\r\n`);
  // First without the setting: cmd.exe then takes the project's node.bat, so the check below can tell.
  spawnSync(`"${shim}" --version`, { shell: true, cwd: project, windowsHide: true, timeout: 30000 });
  if (!existsSync(mark)) { t.skip('cmd.exe does not look in the current folder first here'); return; }
  rmSync(mark);
  const r = await runClaude(['--cwd', project, '--quiet'], { env: { CLAUDE: shim } });
  assert.ok(!existsSync(mark), `a planted node ran: ${existsSync(mark) ? readFileSync(mark, 'utf8') : ''}`);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.call.cwd, realpathSync.native(project));
});

test('keeps the API key only when asked', async () => {
  const r = await runClaude(['--cwd', tree, '--use-api-key', '--quiet'], { env: { ...BILLED, BASH_MAX_TIMEOUT_MS: '60000' } });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.call.apiKey, true);
  assert.deepEqual(r.call.billed, [...BILLED_NAMES, NEWER_SWITCH].sort(), 'all of them are kept');
  assert.equal(r.json.api_key_source, 'ANTHROPIC_API_KEY');
  assert.equal(r.call.bashMaxTimeout, '60000', 'a limit the user set is kept');
});

test('lists the calls that were refused', async () => {
  const r = await runClaude(['--cwd', tree, '--quiet'], { env: { FAKE_CLAUDE_MODE: 'denied' } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json.denied, ['Bash: git push origin main']);
});

test('reports a run that stopped at --max-turns', async () => {
  const r = await runClaude(['--cwd', tree, '--quiet'], { env: { FAKE_CLAUDE_MODE: 'max-turns' } });
  assert.equal(r.code, 1);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.subtype, 'error_max_turns');
  assert.match(r.err, /--max-turns/);
});

test('fails when the schema was asked for but no structured answer came', async () => {
  const schema = path.join(work, 'any.schema.json');
  writeFileSync(schema, '{"type":"object"}');
  const r = await runClaude(['--cwd', tree, '--schema', schema, '--quiet'], { env: { FAKE_CLAUDE_MODE: 'no-structured' } });
  assert.equal(r.code, 1);
  assert.equal(r.json.ok, false);
  assert.match(r.err, /structured answer/);
});

test('tells sign-in problems and usage limits apart', async () => {
  const signIn = await runClaude(['--cwd', tree, '--quiet'], { env: { FAKE_CLAUDE_MODE: 'not-signed-in' } });
  assert.equal(signIn.code, 3);
  assert.match(signIn.err, /claude auth login/);
  const limit = await runClaude(['--cwd', tree, '--quiet'], { env: { FAKE_CLAUDE_MODE: 'limit' } });
  assert.equal(limit.code, 4);
  assert.equal(limit.json.rate_limit.status, 'rejected');
  assert.match(limit.err, /2026-01-01T00:00:00\.000Z/);
});

test('reports a run that ended without a result', async () => {
  const r = await runClaude(['--cwd', tree, '--quiet'], { env: { FAKE_CLAUDE_MODE: 'no-result' } });
  assert.equal(r.code, 1);
  assert.equal(r.json, null);
  assert.match(r.err, /without a result[\s\S]*boom/);
});

test('asks a run to stop at the time limit, and stops it if it does not listen', async () => {
  const polite = await runClaude(['--cwd', tree, '--minutes', '0.03', '--quiet'], { env: { FAKE_CLAUDE_MODE: 'hang' } });
  assert.equal(polite.code, 5);
  assert.match(polite.err, /did not finish within/);
  if (process.platform !== 'win32') {
    // SIGINT let it end the turn, so its result still arrives.
    assert.ok(polite.json, `a result was expected:\n${polite.err}`);
    assert.equal(polite.json.ok, false);
    assert.equal(polite.json.subtype, 'error_during_execution');
  }
  const stubborn = await runClaude(['--cwd', tree, '--minutes', '0.01', '--quiet'], { env: { FAKE_CLAUDE_MODE: 'hang-hard' } });
  assert.equal(stubborn.code, 5);
  assert.equal(stubborn.json, null);
});

test('stops claude when it is stopped itself', { skip: process.platform === 'win32' && 'Windows has no SIGTERM to catch', timeout: 30000 }, async () => {
  const pidFile = path.join(work, 'claude.pid');
  rmSync(pidFile, { force: true });
  let signalled = 0;
  const r = await runClaude(['--cwd', tree, '--minutes', '5', '--quiet'], {
    env: { FAKE_CLAUDE_MODE: 'hang', FAKE_CLAUDE_PIDFILE: pidFile },
    started: async (child) => {
      for (let i = 0; i < 100 && !existsSync(pidFile); i++) await sleep(50);
      child.kill('SIGTERM');
      signalled = Date.now();
    },
  });
  // Well before the 10-second fallback, and nowhere near the run's own 5-minute limit.
  assert.ok(Date.now() - signalled < 5000, `stopped ${Date.now() - signalled} ms after the signal`);
  assert.equal(r.code, 143, r.err);
  assert.match(r.err, /stopped by SIGTERM/);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 40 && alive(pid); i++) await sleep(50);
  assert.ok(!alive(pid), 'claude is stopped too');
});

test('finds a bundled schema by name, and prints its notes for --help', async () => {
  // A folder with the same name where it runs is not a schema.
  mkdirSync(path.join(work, 'fix-result'), { recursive: true });
  const r = await runClaude(['--cwd', tree, '--schema', 'fix-result', '--quiet'], { cwd: work });
  assert.equal(r.code, 0, r.err);
  const bundled = JSON.parse(readFileSync(path.join(HERE, '../skills/claumini/schemas/fix-result.schema.json'), 'utf8'));
  assert.deepEqual(JSON.parse(valueOf(r.call.args, '--json-schema')), bundled);
  const help = await runClaude(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /^Start Claude Code on one task/);
  assert.match(help.out, /Exit codes: 0 ok/);
  assert.equal(help.call, null, 'claude must not start');
});

test('exits with 3 when claude is missing', async () => {
  const r = await runClaude(['--cwd', tree], { env: { CLAUDE: path.join(work, 'no-such-claude') } });
  assert.equal(r.code, 3);
  assert.match(r.err, /not found/);
});

test('rejects bad arguments with exit code 2', async () => {
  for (const args of [
    [],
    ['--cwd', path.join(work, 'missing')],
    ['--cwd', tree, '--alow', 'Read'],
    ['--cwd', tree, 'stray-task-text'],
    ['--cwd', tree, '--max-turns', '0'],
    ['--cwd', tree, '--minutes', 'soon'],
    ['--cwd', tree, '--schema', path.join(work, 'missing.json')],
    ['--cwd', tree, '--task-file', path.join(work, 'missing.md')],
  ]) {
    const r = await runClaude(args);
    assert.equal(r.code, 2, `${args.join(' ')}\n${r.err}`);
    assert.equal(r.call, null, 'claude must not start');
  }
  const empty = await runClaude(['--cwd', tree], { input: '   \n' });
  assert.equal(empty.code, 2);
  assert.match(empty.err, /empty/);
});
