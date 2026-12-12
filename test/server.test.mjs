// Tests for examples/video-review/server.mjs with a fake agy and a fake claude:
//   node --test test/server.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '../examples/video-review/server.mjs');
const work = mkdtempSync(path.join(os.tmpdir(), 'claumini-server-test-'));
const claudeLog = path.join(work, 'claude-call.json');
const servers = [];
after(() => {
  for (const s of servers) s.kill();
  rmSync(work, { recursive: true, force: true });
});

const REVIEW = { summary: 'A short demo.', moments: [{ time: '00:12', what: 'Intro', problem: 'The first word is cut off.' }] };

// Starts the panel and resolves with its port, the key from the link it prints, and `api` to call it with that key.
function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env, PORT: '0', CLAUMINI_TMP: path.join(work, 'runs'),
        AGY: path.join(HERE, 'fake-agy.mjs'), FAKE_AGY_ANSWER: JSON.stringify(REVIEW),
        CLAUDE: path.join(HERE, 'fake-claude.mjs'), FAKE_CLAUDE_LOG: claudeLog, ...env,
      },
    });
    servers.push(child);
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/#t=([\w-]+)/);
      if (m) {
        const [port, key] = [Number(m[1]), m[2]];
        resolve({ port, key, child, api: (o) => call(port, { ...o, headers: { 'x-panel': key, ...o.headers } }) });
      }
    });
    child.on('exit', (code) => reject(new Error(`server exited early with code ${code}`)));
  });
}

function call(port, { method = 'POST', url, body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* the page itself is HTML */ }
        resolve({ status: res.statusCode, text, json, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

test('serves the page, and refuses other hosts, other sites and calls without the key from its link', async () => {
  const { port, key, api } = await startServer();
  const page = await call(port, { method: 'GET', url: '/' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.ok(!page.text.includes(key), 'anyone can load the page, so it must not carry the key');
  assert.equal((await call(port, { method: 'GET', url: '/', headers: { host: `evil.example:${port}` } })).status, 403);
  assert.equal((await call(port, { method: 'GET', url: '/', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call(port, { method: 'GET', url: '/', headers: { 'sec-fetch-site': 'none' } })).status, 200);
  for (const wrong of ['', '1', `${key}x`, key.slice(1)]) {
    assert.equal((await api({ url: '/api/tasks', body: {}, headers: { 'x-panel': wrong } })).status, 403, `key ${wrong}`);
  }
  assert.equal((await call(port, { url: '/api/tasks', body: {} })).status, 403, 'no key at all');
  const other = await startServer();
  assert.notEqual(other.key, key, 'each start makes a new key');
});

test('reviews a video through ask_gemini, accepting a quoted path', async () => {
  const { api } = await startServer();
  const clip = path.join(work, 'my clip.mp4');
  writeFileSync(clip, 'not really a video');
  const r = await api({ url: '/api/review', body: { path: `"${clip}"` } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, REVIEW);
  assert.equal((await api({ url: '/api/review', body: { path: path.join(work, 'notes.txt') } })).status, 400);
  assert.equal((await api({ url: '/api/review', body: { path: path.join(work, 'missing.mp4') } })).status, 400);
});

test('judges the file a link points to, not the name of the link', { skip: process.platform === 'win32' && 'links need extra rights on Windows' }, async () => {
  const { api } = await startServer();
  const notes = path.join(work, 'private-notes.txt');
  writeFileSync(notes, 'PRIVATE');
  const link = path.join(work, 'looks-like.mp4');
  symlinkSync(notes, link);
  const r = await api({ url: '/api/review', body: { path: link } });
  assert.equal(r.status, 400, r.text);
});

test('asks Claude for tasks with no tools, from a private empty folder, with the report on standard input', async () => {
  const { api, child } = await startServer({ ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_AUTH_TOKEN: 'tok-test' });
  const r = await api({ url: '/api/tasks', body: { report: REVIEW } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.tasks, '1. Fix the cut-off intro (00:12)');
  const claude = JSON.parse(readFileSync(claudeLog, 'utf8'));
  assert.equal(claude.args[claude.args.indexOf('--tools') + 1], '');
  assert.equal(claude.args[claude.args.indexOf('--output-format') + 1], 'json');
  assert.equal(claude.args[claude.args.indexOf('--setting-sources') + 1], 'user', 'no project settings, even if some appear');
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence']) assert.ok(claude.args.includes(flag), flag);
  assert.equal(path.dirname(claude.cwd), realpathSync.native(os.tmpdir()));
  assert.match(path.basename(claude.cwd), /^claumini-text-only-\w+$/, 'a new folder at each start, not a fixed name');
  if (process.platform !== 'win32') assert.equal(statSync(claude.cwd).mode & 0o777, 0o700);
  assert.ok(claude.input.includes('The first word is cut off.'));
  assert.equal(claude.apiKey, false, 'an API key in the environment would be billed instead of the plan');
  assert.equal(claude.authToken, false);
  // Windows has no SIGTERM: kill() ends the process at once, before it can tidy up.
  if (process.platform !== 'win32') {
    const stopped = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await stopped;
    assert.equal(existsSync(claude.cwd), false, 'the folder goes when the server stops');
  }
});

test('shows what went wrong inside the Claude run', async () => {
  const { api } = await startServer({ FAKE_CLAUDE_MODE: 'not-signed-in' });
  const r = await api({ url: '/api/tasks', body: { report: REVIEW } });
  assert.equal(r.status, 500);
  assert.match(r.json.error, /Not logged in/);
});

test('stays up when claude cannot be started', async () => {
  const { port, api } = await startServer({ CLAUDE: path.join(work, 'no-such-claude') });
  const r = await api({ url: '/api/tasks', body: { report: REVIEW } });
  assert.equal(r.status, 500);
  assert.ok(r.json.error);
  assert.equal((await call(port, { method: 'GET', url: '/' })).status, 200, 'the server still answers');
});
