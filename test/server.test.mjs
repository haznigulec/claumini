// Tests for examples/video-review/server.mjs with a fake agy and a fake claude:
//   node --test test/server.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { billedEnv } from './billing.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '../examples/video-review/server.mjs');
const work = mkdtempSync(path.join(os.tmpdir(), 'claumini-server-test-'));
const claudeLog = path.join(work, 'claude-call.json');
// A home folder of its own, so the developer's agy settings never change what the panel does here.
const home = path.join(work, 'home');
mkdirSync(home);
const servers = [];
after(() => {
  for (const s of servers) s.kill();
  rmSync(work, { recursive: true, force: true });
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const REVIEW = { summary: 'A short demo.', moments: [{ time: '00:12', what: 'Intro', problem: 'The first word is cut off.' }] };

// Starts the panel and resolves with its port, the key from the link it prints, and `api` to call it with that key.
function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env, PORT: '0', CLAUMINI_TMP: path.join(work, 'runs'), HOME: home, USERPROFILE: home, CLAUMINI_MODEL: '',
        CLAUMINI_PROGRESS: '', CLAUMINI_START_LIMIT_MINUTES: '', CLAUMINI_AGY_OUTPUT: '',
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

// Notes the name of every Node program the panel starts (Node loads this script first, through NODE_OPTIONS), so a
// test can count the reviews that began. Each such program, the panel included, adds a line to the log.
function noteStarts(name) {
  const notes = path.join(work, `${name}-starts.log`), preload = path.join(work, `${name}-note.cjs`);
  writeFileSync(preload, `require('node:fs').appendFileSync(${JSON.stringify(notes)}, require('node:path').basename(process.argv[1] || '') + '\\n');\n`);
  const count = (script) => (existsSync(notes) ? readFileSync(notes, 'utf8').split('\n').filter((n) => n === script).length : 0);
  return { env: { NODE_OPTIONS: `--require ${JSON.stringify(preload)}` }, count };
}

function call(port, { method = 'POST', url, body, headers = {}, onLine }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let text = '', seen = 0;
      res.setEncoding('utf8');
      res.on('data', (d) => {
        text += d;
        // A review answers with JSON lines as they come.
        for (let nl = text.indexOf('\n', seen); onLine && nl >= 0; nl = text.indexOf('\n', seen)) {
          onLine(JSON.parse(text.slice(seen, nl)), req);
          seen = nl + 1;
        }
      });
      // A server that exits halfway through its answer fails the test at once.
      res.on('error', reject);
      res.on('close', () => { if (!res.complete) reject(new Error('the answer was cut off')); });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* the page itself is HTML, a review is JSON lines */ }
        const lines = /^\{.*\}\n/.test(text) ? text.trim().split('\n').map((l) => JSON.parse(l)) : [];
        resolve({ status: res.statusCode, text, json, lines, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

test('serves the page, and refuses other hosts, other sites and calls without the key from its link', async () => {
  const agyLog = path.join(work, 'refused-agy.json');
  const { port, key, api } = await startServer({ FAKE_AGY_LOG: agyLog });
  const clip = path.join(work, 'refused.mp4');
  writeFileSync(clip, 'not really a video');
  const page = await call(port, { method: 'GET', url: '/' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.ok(!page.text.includes(key), 'anyone can load the page, so it must not carry the key');
  assert.equal((await call(port, { method: 'GET', url: '/', headers: { host: `evil.example:${port}` } })).status, 403);
  assert.equal((await call(port, { method: 'GET', url: '/', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call(port, { method: 'GET', url: '/', headers: { 'sec-fetch-site': 'none' } })).status, 200);
  for (const url of ['/api/tasks', '/api/review']) {
    for (const wrong of ['', '1', `${key}x`, key.slice(1)]) {
      assert.equal((await api({ url, body: { path: clip }, headers: { 'x-panel': wrong } })).status, 403, `${url} with key ${wrong}`);
    }
    assert.equal((await call(port, { url, body: { path: clip } })).status, 403, `${url} with no key at all`);
  }
  assert.ok(!existsSync(agyLog), 'the video never went to Gemini');
  const other = await startServer();
  assert.notEqual(other.key, key, 'each start makes a new key');
});

test('reviews a video through ask_gemini, accepting a quoted path, and streams what Gemini does', async () => {
  const { api } = await startServer();
  const clip = path.join(work, 'my clip.mp4');
  writeFileSync(clip, 'not really a video');
  const r = await api({ url: '/api/review', body: { path: `"${clip}"` } });
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers['content-type'], /^application\/x-ndjson/);
  assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
  const last = r.lines.at(-1);
  assert.deepEqual(last, { report: REVIEW, tools: [{ tool: 'read_file', input: 'file1.mp4' }] });
  const kinds = r.lines.slice(0, -1).map((l) => l.progress);
  assert.deepEqual([...new Set(kinds)], ['starting', 'started', 'tool', 'writing', 'answered'], kinds.join());
  assert.equal((await api({ url: '/api/review', body: { path: path.join(work, 'notes.txt') } })).status, 400);
  assert.equal((await api({ url: '/api/review', body: { path: path.join(work, 'missing.mp4') } })).status, 400);
});

test('a review that fails says why, with what Gemini had written before it stopped', async () => {
  const { api } = await startServer({ FAKE_AGY_MODE: 'stream-crash' });
  const clip = path.join(work, 'crash.mp4');
  writeFileSync(clip, 'not really a video');
  const r = await api({ url: '/api/review', body: { path: clip } });
  assert.equal(r.status, 200, r.text);
  const last = r.lines.at(-1);
  assert.match(last.error, /no JSON answer/);
  assert.doesNotMatch(last.error, /"progress"|stdout/, 'progress lines, and the pointer to stdout, are not part of the message');
  assert.equal(last.partial, 'Two problems so far: at 00:03 "pear" is read as "bear", and at 00:09');
  assert.equal(last.report, undefined);
});

test('stops the review when the page goes away, and never starts one that was waiting its turn', async () => {
  const runs = path.join(work, 'runs-gone'), calls = path.join(work, 'gone-agy-calls.jsonl'), pidFile = path.join(work, 'gone-helper.pid');
  const starts = noteStarts('gone');
  const { port, key } = await startServer({ FAKE_AGY_MODE: 'hang', FAKE_AGY_PIDFILE: pidFile, FAKE_AGY_CALLS: calls, CLAUMINI_TMP: runs, ...starts.env });
  const clip = path.join(work, 'gone.mp4');
  writeFileSync(clip, 'not really a video');
  const ignore = () => { /* the request is dropped on purpose */ };
  const seen = [];
  let first, second;
  call(port, { url: '/api/review', body: { path: clip }, headers: { 'x-panel': key }, onLine: (v, req) => { seen.push(v.progress); first = req; } }).catch(ignore);
  for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(50);
  assert.ok(existsSync(pidFile), 'agy started');
  call(port, { url: '/api/review', body: { path: clip }, headers: { 'x-panel': key }, onLine: (v, req) => { if (v.progress === 'queued') second = req; } }).catch(ignore);
  for (let i = 0; i < 100 && !second; i++) await sleep(50);
  assert.ok(second, 'the second review says it waits its turn');
  second.destroy();
  await sleep(200);
  first.destroy();
  const helper = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 100 && alive(helper); i++) await sleep(100);
  assert.ok(!alive(helper), 'what agy started is stopped');
  await sleep(1000); // a review that wrongly started next would have reached agy by now
  assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 1, 'only the first review ever reached agy');
  assert.equal(starts.count('ask_gemini.mjs'), 1, 'the review that waited its turn never started');
  for (let i = 0; i < 100 && readdirSync(runs).length; i++) await sleep(100);
  assert.deepEqual(readdirSync(runs), [], 'no run folder or lock is left');
});

test('a panel that is killed outright leaves no review running and no copies behind', async () => {
  const runs = path.join(work, 'runs-killed'), pidFile = path.join(work, 'killed-helper.pid');
  const { api, child } = await startServer({ FAKE_AGY_MODE: 'hang', FAKE_AGY_PIDFILE: pidFile, CLAUMINI_TMP: runs });
  const clip = path.join(work, 'killed.mp4');
  writeFileSync(clip, 'not really a video');
  api({ url: '/api/review', body: { path: clip } }).catch(() => { /* the server goes away mid-request */ });
  for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(50);
  assert.ok(existsSync(pidFile), 'agy started');
  child.kill('SIGKILL');
  const helper = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 100 && alive(helper); i++) await sleep(100);
  assert.ok(!alive(helper), 'what agy started is stopped');
  for (let i = 0; i < 100 && readdirSync(runs).length; i++) await sleep(100);
  assert.deepEqual(readdirSync(runs), [], 'no run folder or lock is left');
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
  const { api, child } = await startServer(billedEnv());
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
  assert.deepEqual(claude.billed, [], 'these would bill an API key or a cloud account instead of the plan');
  // Windows has no SIGTERM: kill() ends the process at once, before it can tidy up.
  if (process.platform !== 'win32') {
    const stopped = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await stopped;
    assert.equal(existsSync(claude.cwd), false, 'the folder goes when the server stops');
  }
});

test('stopping the server stops a running review and removes its copies', { skip: process.platform === 'win32' && 'Windows has no signals' }, async () => {
  const runs = path.join(work, 'runs-stop'), pidFile = path.join(work, 'helper.pid');
  const { api, child } = await startServer({ FAKE_AGY_MODE: 'hang', FAKE_AGY_PIDFILE: pidFile, CLAUMINI_TMP: runs });
  const clip = path.join(work, 'long clip.mp4');
  writeFileSync(clip, 'not really a video');
  const review = api({ url: '/api/review', body: { path: clip } });
  for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(50);
  assert.ok(existsSync(pidFile), 'agy started');
  const stopped = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  child.kill('SIGTERM');
  assert.deepEqual(await stopped, { code: 143, signal: null });
  assert.deepEqual((await review).lines.at(-1), { error: 'The panel was stopped.' }, 'the page has its last line before the server exits');
  assert.deepEqual(readdirSync(runs), [], 'the run folder and the lock are gone');
  const helper = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 40 && alive(helper); i++) await sleep(100);
  assert.ok(!alive(helper), 'what agy started is stopped too');
});

test('a second stop signal ends a review whose agy is slow to stop at once, and still removes its copies', { skip: process.platform === 'win32' && 'Windows has no signals' }, async () => {
  const runs = path.join(work, 'runs-twice'), pidFile = path.join(work, 'twice-agy.pid');
  const { api, child } = await startServer({
    FAKE_AGY_MODE: 'slow-to-stop', FAKE_AGY_STOP_MS: '8000', FAKE_AGY_PIDFILE: pidFile, FAKE_AGY_TIMES: path.join(work, 'twice-times.jsonl'), CLAUMINI_TMP: runs,
  });
  const clip = path.join(work, 'twice.mp4');
  writeFileSync(clip, 'not really a video');
  const review = api({ url: '/api/review', body: { path: clip } });
  for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(50);
  assert.ok(existsSync(pidFile), 'agy started');
  const agy = Number(readFileSync(pidFile, 'utf8'));
  const stopped = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  const start = Date.now();
  child.kill('SIGTERM');
  await sleep(300); // as a quick second Ctrl+C would: well within the second in which ask_gemini.mjs takes it for a copy
  child.kill('SIGTERM');
  assert.equal(await stopped, 143);
  assert.ok(Date.now() - start < 4500, `took ${Date.now() - start} ms`);
  assert.deepEqual((await review).lines.at(-1), { error: 'The panel was stopped.' });
  for (let i = 0; i < 40 && alive(agy); i++) await sleep(100);
  assert.ok(!alive(agy), 'agy is stopped');
  assert.deepEqual(readdirSync(runs), [], 'the run folder and the lock are gone');
});

test('a stop after Gemini has answered still gives the page the report', { skip: process.platform === 'win32' && 'Windows has no signals' }, async () => {
  const { api, child } = await startServer({ FAKE_AGY_MODE: 'linger', CLAUMINI_TMP: path.join(work, 'runs-answered') });
  const clip = path.join(work, 'answered.mp4');
  writeFileSync(clip, 'not really a video');
  const stopped = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  const r = await api({
    url: '/api/review', body: { path: clip },
    onLine: (v) => { if (v.progress === 'answered') child.kill('SIGTERM'); }, // agy lingers after its answer
  });
  assert.deepEqual(r.lines.at(-1).report, REVIEW);
  assert.equal(await stopped, 143);
});

test('a request that breaks off while it is being sent does not bring the panel down', async () => {
  const { port, key, api } = await startServer({});
  await new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`POST /api/review HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nx-panel: ${key}\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n{"pa`);
      setTimeout(() => { socket.destroy(); resolve(); }, 200);
    });
    socket.on('error', resolve);
  });
  await sleep(300);
  const r = await api({ method: 'GET', url: '/' });
  assert.equal(r.status, 200);
});

test('a stop signal starts nothing new: neither a review that waits its turn nor a late request', { skip: process.platform === 'win32' && 'Windows has no signals' }, async () => {
  const runs = path.join(work, 'runs-queue'), calls = path.join(work, 'queue-agy-calls.jsonl');
  const helperFile = path.join(work, 'queue-helper.pid'), claudeFile = path.join(work, 'queue-claude.pid');
  const starts = noteStarts('queue');
  const { api, child } = await startServer({
    FAKE_AGY_MODE: 'hang', FAKE_AGY_PIDFILE: helperFile, FAKE_AGY_CALLS: calls, CLAUMINI_TMP: runs,
    FAKE_CLAUDE_MODE: 'hang', FAKE_CLAUDE_PIDFILE: claudeFile, ...starts.env,
  });
  const clip = path.join(work, 'queued.mp4');
  writeFileSync(clip, 'not really a video');
  const ignore = () => { /* the server goes away mid-request */ };
  api({ url: '/api/review', body: { path: clip } }).catch(ignore);
  for (let i = 0; i < 200 && !existsSync(helperFile); i++) await sleep(50);
  api({ url: '/api/review', body: { path: clip } }).catch(ignore); // waits for the first one
  api({ url: '/api/tasks', body: { report: REVIEW } }).catch(ignore);
  for (let i = 0; i < 200 && !existsSync(claudeFile); i++) await sleep(50);
  assert.ok(existsSync(helperFile) && existsSync(claudeFile), 'a review and a task list are running');
  const firstClaude = Number(readFileSync(claudeFile, 'utf8'));
  const stopped = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  child.kill('SIGINT');
  api({ url: '/api/tasks', body: { report: REVIEW } }).catch(ignore);
  assert.equal(await stopped, 130);
  await sleep(1000); // anything started at the last moment would show up by now
  assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 1, 'only the first review ever reached agy');
  assert.equal(starts.count('ask_gemini.mjs'), 1, 'the review that waited its turn never started');
  assert.equal(Number(readFileSync(claudeFile, 'utf8')), firstClaude, 'no claude started after the signal');
  for (const pid of [Number(readFileSync(helperFile, 'utf8')), firstClaude]) {
    for (let i = 0; i < 40 && alive(pid); i++) await sleep(100);
    assert.ok(!alive(pid), `process ${pid} is stopped`);
  }
  assert.deepEqual(readdirSync(runs), [], 'no run folder or lock is left');
});

test('shows what went wrong inside the Claude run', async () => {
  const { api } = await startServer({ FAKE_CLAUDE_MODE: 'not-signed-in' });
  const r = await api({ url: '/api/tasks', body: { report: REVIEW } });
  assert.equal(r.status, 500);
  assert.match(r.json.error, /Not logged in/);
});

test('says plainly when its port is taken or is not a port, instead of crashing', async () => {
  const taken = net.createServer();
  await new Promise((resolve) => { taken.listen(0, '127.0.0.1', resolve); });
  const run = (port) => new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: port, CLAUMINI_TMP: path.join(work, 'runs'), HOME: home, USERPROFILE: home } });
    servers.push(child);
    const timer = setTimeout(() => child.kill(), 30000);
    let out = '', err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    // 'close', not 'exit': only then has all of its output been read.
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
  try {
    const { port } = taken.address();
    const busy = await run(String(port));
    assert.equal(busy.code, 1, busy.err);
    assert.equal(busy.err, `The panel could not start: port ${port} is already in use. Set PORT to another port (PORT=0 picks a free one).\n`);
    assert.equal(busy.out, '', 'no link to a panel that is not there');
    const bad = await run('48o1');
    assert.equal(bad.code, 2, bad.err);
    assert.match(bad.err, /^PORT must be a port number from 0 to 65535 \(0 picks a free one\), not "48o1"\.\n$/);
  } finally {
    taken.close();
  }
});

test('stays up when claude cannot be started', async () => {
  const { port, api } = await startServer({ CLAUDE: path.join(work, 'no-such-claude') });
  const r = await api({ url: '/api/tasks', body: { report: REVIEW } });
  assert.equal(r.status, 500);
  assert.ok(r.json.error);
  assert.equal((await call(port, { method: 'GET', url: '/' })).status, 200, 'the server still answers');
});
