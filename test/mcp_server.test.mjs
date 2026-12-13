// Tests for skills/claumini/scripts/mcp_server.mjs: a client talks to it as Claude Code, Claude Desktop or an editor
// would, one JSON-RPC message per line, with a fake agy (test/fake-agy.mjs) behind it. No subscription needed:
//   node --test test/mcp_server.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SERVER = path.join(ROOT, 'skills/claumini/scripts/mcp_server.mjs');
const FAKE = path.join(HERE, 'fake-agy.mjs');
// Real paths throughout (macOS's temporary folder is behind a symbolic link): the server judges files by their real path.
const work = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'claumini-mcp-test-')));
const project = path.join(work, 'project'); // the folder the server is given, as the plugin gives it the project's
const runs = path.join(work, 'runs'); // CLAUMINI_TMP: where ask_gemini makes its per-run folders
const home = path.join(work, 'home'); // a home of its own, so no real agy settings are read
for (const dir of [project, runs, home]) mkdirSync(dir);
const log = path.join(work, 'agy-call.json');
const servers = [];
after(() => {
  for (const s of servers) if (s.child.exitCode === null && s.child.signalCode === null) s.child.kill('SIGKILL');
  rmSync(work, { recursive: true, force: true });
});
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function until(check, what, ms = 30000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting until ${what}`);
    await sleep(50);
  }
}
function file(rel, content = 'RIFF') {
  const p = path.join(project, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
  return p;
}
const lastCall = () => JSON.parse(readFileSync(log, 'utf8'));
const texts = (reply) => reply.result.content.filter((c) => c.type === 'text').map((c) => c.text);
const runFolders = () => readdirSync(runs);

// The server and a client for it. Every line the server prints must be a protocol message (`junk` collects the rest).
function serve({ args = ['--folder', project], cwd = work, env = {}, capabilities = {}, onRequest = null } = {}) {
  rmSync(log, { force: true });
  const child = spawn(process.execPath, [SERVER, ...args], {
    cwd, stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env, AGY: FAKE, FAKE_AGY_LOG: log, CLAUMINI_TMP: runs, HOME: home, USERPROFILE: home,
      // Settings a developer may have in their own shell, which would change what these tests see.
      CLAUMINI_MODEL: '', CLAUMINI_PROGRESS: '', CLAUMINI_START_LIMIT_MINUTES: '', CLAUMINI_AGY_OUTPUT: '', ...env,
    },
  });
  const s = { child, notes: [], requests: [], stray: [], junk: [], err: '', waiting: new Map(), nextId: 1 };
  servers.push(s);
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { s.err += d; });
  child.stdout.on('data', (d) => {
    buffer += d;
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      let m;
      try { m = JSON.parse(line); } catch { s.junk.push(line); continue; }
      if (m.jsonrpc !== '2.0') s.junk.push(line);
      if (typeof m.method === 'string' && 'id' in m) {
        s.requests.push(m);
        if (onRequest) onRequest(m, s);
      } else if (typeof m.method === 'string') s.notes.push(m);
      else if (s.waiting.has(m.id)) s.waiting.get(m.id)(m);
      else s.stray.push(m);
    }
  });
  s.exited = new Promise((resolve) => { child.on('exit', (code, signal) => resolve({ code, signal })); });
  s.send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  // A request and its answer; a server that never answers fails the test instead of holding the suite.
  s.request = (method, params, ms = 60000) => {
    const id = s.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        s.waiting.delete(id);
        reject(new Error(`no answer to ${method} within ${ms} ms; the server said: ${s.err}`));
      }, ms);
      timer.unref();
      s.waiting.set(id, (m) => { clearTimeout(timer); s.waiting.delete(id); resolve(m); });
      s.send({ id, method, ...(params === undefined ? {} : { params }) });
    });
  };
  s.start = async (protocolVersion = '2025-06-18') => {
    const reply = await s.request('initialize', { protocolVersion, capabilities, clientInfo: { name: 'test', version: '1.0.0' } });
    s.send({ method: 'notifications/initialized' });
    return reply;
  };
  s.call = (name, args, meta) => s.request('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) });
  s.close = async () => {
    child.stdin.end();
    const end = await s.exited;
    assert.deepEqual(s.junk, [], 'nothing but protocol messages on stdout');
    return end;
  };
  return s;
}

test('says which protocol it speaks, who it is and what it offers', async () => {
  const s = serve();
  const init = await s.start();
  assert.equal(init.result.protocolVersion, '2025-06-18', 'a version it knows is the one used');
  assert.equal(init.result.serverInfo.name, 'claumini');
  const plugin = JSON.parse(readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(init.result.serverInfo.version, plugin.version, 'the server has the plugin\'s version');
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  assert.match(init.result.instructions, /sent to Google/);
  assert.match(init.result.instructions, /exit code 3, 4 or 6, stop/);
  const list = await s.request('tools/list', {});
  assert.deepEqual(list.result.tools.map((t) => t.name), ['ask_gemini', 'generate_image', 'check_setup']);
  for (const tool of list.result.tools) {
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    assert.ok(tool.description.length > 80, tool.name);
  }
  assert.deepEqual((await s.request('ping')).result, {});
  assert.deepEqual(await s.close(), { code: 0, signal: null }, 'it exits when the client closes its input');

  const newer = serve();
  assert.equal((await newer.start('2099-01-01')).result.protocolVersion, '2025-11-25', 'a version it does not know gets its newest');
  await newer.close();
});

test('asks Gemini about files in the project, with progress on the way', async () => {
  const take = file('media/take 1.wav');
  file('media/chapter 1.txt', 'An apple a day.');
  const s = serve();
  await s.start();
  const reply = await s.call('ask_gemini', { prompt: 'Does the 1st file read the 2nd file correctly?', files: ['media/take 1.wav', path.join(project, 'media', 'chapter 1.txt')] }, { progressToken: 'p-1' });
  assert.equal(reply.result.isError, undefined, JSON.stringify(reply.result));
  const [answer, about] = texts(reply);
  assert.equal(answer, 'fine');
  const record = JSON.parse(about.match(/^About this run: (.*)$/m)[1]);
  assert.deepEqual(record.files, { 'file1.wav': take, 'file2.txt': path.join(project, 'media', 'chapter 1.txt') });
  assert.equal(record.tokens, 42);
  assert.deepEqual(record.tools.map((t) => t.input).sort(), ['file1.wav', 'file2.txt'], 'the files Gemini opened');
  const call = lastCall();
  assert.ok(call.args[1].includes('Does the 1st file read the 2nd file correctly?'), call.args[1]);
  assert.deepEqual(call.files.sort(), ['file1.wav', 'file2.txt']);
  const progress = s.notes.filter((n) => n.method === 'notifications/progress');
  assert.ok(progress.length >= 3, JSON.stringify(s.notes));
  progress.forEach((n, i) => {
    assert.equal(n.params.progressToken, 'p-1');
    assert.equal(n.params.progress, i + 1, 'progress goes up by one each time');
    assert.equal(typeof n.params.message, 'string');
  });
  assert.ok(progress.some((n) => /^Gemini (?:is using|used) read_file/.test(n.params.message)), JSON.stringify(progress));
  assert.equal(progress.at(-1).params.message, 'Gemini answered');
  assert.deepEqual(runFolders(), [], 'the copies are gone');

  // A question with no files, and without a progressToken: no progress then.
  const before = s.notes.length;
  const plain = await s.call('ask_gemini', { prompt: 'Which file formats can you read?', model: 'gemini-4-neon-high', keep_names: true, timeout_minutes: 3 });
  assert.equal(texts(plain)[0], 'fine');
  assert.equal(s.notes.length, before);
  const args = lastCall().args;
  assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-neon-high');
  await s.close();
});

test('passes a bundled schema by name, a schema file in the project, or one given in the call', async () => {
  file('a.wav');
  const mine = file('schemas/verdict.json', JSON.stringify({ type: 'object', properties: { ok: { type: 'boolean' } } }));
  const s = serve();
  await s.start();
  const schemaOfLastCall = () => { const args = lastCall().args; return args[args.indexOf('--json-schema') + 1]; };

  const bundled = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: 'media-review' });
  assert.deepEqual(JSON.parse(texts(bundled)[0]), { ok: true }, 'the answer is the object, as JSON');
  assert.equal(realpathSync(schemaOfLastCall()), realpathSync(path.join(ROOT, 'skills/claumini/schemas/media-review.schema.json')));

  const own = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: 'schemas/verdict.json' });
  assert.deepEqual(JSON.parse(texts(own)[0]), { ok: true });
  assert.equal(realpathSync(schemaOfLastCall()), mine);

  const given = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: { type: 'object', properties: { ok: { type: 'boolean' } } } });
  assert.deepEqual(JSON.parse(texts(given)[0]), { ok: true });
  assert.ok(!existsSync(schemaOfLastCall()), 'the schema given in the call is removed after the run');

  const wrong = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: { type: 'array' } });
  assert.equal(wrong.result.isError, true);
  assert.match(texts(wrong)[0], /exit code 2\): agy needs a schema whose root is \{"type": "object"\}/);
  await s.close();
});

test('refuses files outside its folders and hidden ones, before agy is called', async () => {
  const outside = path.join(work, 'outside.wav');
  writeFileSync(outside, 'RIFF');
  file('.private/secret.wav');
  file('media/.env');
  file('media/ok.wav');
  const s = serve();
  await s.start();
  const cases = [
    [{ files: [outside] }, /is outside the folders this server may use/],
    [{ files: ['../outside.wav'] }, /is outside the folders/],
    [{ files: ['.private/secret.wav'] }, /hidden/],
    [{ files: ['media/ok.wav', 'media/.env'] }, /hidden/],
    [{ files: ['missing.wav'] }, /not found/],
    [{ files: ['media'] }, /is not a file/],
    [{ files: ['media/ok.wav'], schema: '.private/secret.wav' }, /hidden/],
    [{ files: ['media/ok.wav'], schema: outside }, /is outside the folders/],
    [{ files: ['media/ok.wav'], schema: 'no-such-schema' }, /not found/],
  ];
  if (process.platform !== 'win32') {
    // A link in the project to a file outside it counts as outside (Windows needs extra rights to make links).
    symlinkSync(outside, path.join(project, 'link.wav'));
    cases.push([{ files: ['link.wav'] }, /is outside the folders/]);
  }
  for (const [args, pattern] of cases) {
    rmSync(log, { force: true });
    const reply = await s.call('ask_gemini', { prompt: 'x', ...args });
    assert.equal(reply.result.isError, true, JSON.stringify(args));
    assert.match(texts(reply)[0], pattern, JSON.stringify(args));
    assert.ok(!existsSync(log), `agy was not called for ${JSON.stringify(args)}`);
  }
  await s.close();
});

test('uses the folders the client names as its roots, and follows their changes', async () => {
  const elsewhere = path.join(work, 'elsewhere');
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(path.join(elsewhere, 'b.wav'), 'RIFF');
  file('a.wav');
  let roots = [project];
  const s = serve({
    args: [], cwd: elsewhere, capabilities: { roots: { listChanged: true } },
    onRequest: (m, srv) => {
      if (m.method === 'roots/list') srv.send({ id: m.id, result: { roots: roots.map((r) => ({ uri: pathToFileURL(r).href, name: 'root' })) } });
    },
  });
  await s.start();
  assert.equal(texts(await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] }))[0], 'fine', 'a relative path is taken from the first root');
  const own = await s.call('ask_gemini', { prompt: 'x', files: [path.join(elsewhere, 'b.wav')] });
  assert.match(texts(own)[0], /is outside the folders/, 'the folder it runs in does not count once the client names roots');
  roots = [elsewhere];
  s.send({ method: 'notifications/roots/list_changed' });
  assert.equal(texts(await s.call('ask_gemini', { prompt: 'x', files: ['b.wav'] }))[0], 'fine');
  assert.match(texts(await s.call('ask_gemini', { prompt: 'x', files: [path.join(project, 'a.wav')] }))[0], /is outside the folders/);
  assert.equal(s.requests.filter((m) => m.method === 'roots/list').length, 2);
  await s.close();
});

test('with no folder to use, it says how to give it one rather than use the home folder', async () => {
  writeFileSync(path.join(home, 'a.wav'), 'RIFF');
  // "${CLAUDE_PROJECT_DIR}" as a client that does not fill in that variable passes it.
  const s = serve({ args: ['--folder', '${CLAUDE_PROJECT_DIR}'], cwd: home });
  await s.start();
  const reply = await s.call('ask_gemini', { prompt: 'x', files: [path.join(home, 'a.wav')] });
  assert.equal(reply.result.isError, true);
  assert.match(texts(reply)[0], /no folder whose files it may use[\s\S]*--folder/);
  await s.close();
});

test('a cancelled call stops its run, agy included, removes the copies and gets no answer', async () => {
  file('a.wav');
  const pidfile = path.join(work, 'agy-cancel.pid');
  const s = serve({ env: { FAKE_AGY_MODE: 'slow-to-stop', FAKE_AGY_STOP_MS: '300', FAKE_AGY_PIDFILE: pidfile, FAKE_AGY_TIMES: path.join(work, 'times.jsonl') } });
  await s.start();
  const id = s.nextId;
  let answered = false;
  s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] }).then(() => { answered = true; }, () => {});
  await until(() => existsSync(pidfile) && readFileSync(pidfile, 'utf8'), 'agy has started');
  const agy = Number(readFileSync(pidfile, 'utf8'));
  s.send({ method: 'notifications/cancelled', params: { requestId: id, reason: 'The user stopped it.' } });
  await until(() => !alive(agy), 'agy is gone');
  await until(() => runFolders().length === 0, 'the copies are gone');
  await sleep(300);
  assert.deepEqual((await s.request('ping')).result, {}, 'the server still answers');
  assert.equal(answered, false, 'a cancelled call gets no answer');
  assert.deepEqual(s.stray, []);
  await s.close();
});

test('when the client goes away, every run stops before the server exits', async () => {
  file('a.wav');
  const pidfile = path.join(work, 'agy-gone.pid');
  const s = serve({ env: { FAKE_AGY_MODE: 'slow-to-stop', FAKE_AGY_STOP_MS: '300', FAKE_AGY_PIDFILE: pidfile, FAKE_AGY_TIMES: path.join(work, 'times.jsonl') } });
  await s.start();
  s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] }).catch(() => {});
  await until(() => existsSync(pidfile) && readFileSync(pidfile, 'utf8'), 'agy has started');
  const agy = Number(readFileSync(pidfile, 'utf8'));
  const start = Date.now();
  const end = await s.close();
  assert.equal(end.code, 0);
  assert.ok(Date.now() - start < 9000, 'it did not wait for its 10-second limit');
  assert.equal(alive(agy), false, 'agy had stopped');
  assert.deepEqual(runFolders(), [], 'the copies were gone');
});

test('a server that is killed outright leaves no agy and no copies behind', async () => {
  file('a.wav');
  const pidfile = path.join(work, 'agy-killed.pid');
  const s = serve({ env: { FAKE_AGY_MODE: 'slow-to-stop', FAKE_AGY_STOP_MS: '300', FAKE_AGY_PIDFILE: pidfile, FAKE_AGY_TIMES: path.join(work, 'times-killed.jsonl') } });
  await s.start();
  s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] }).catch(() => {});
  await until(() => existsSync(pidfile) && readFileSync(pidfile, 'utf8'), 'agy has started');
  const agy = Number(readFileSync(pidfile, 'utf8'));
  s.child.kill('SIGKILL');
  await s.exited;
  // The run sees its input close, then stops agy and removes its copies by itself, on every system.
  await until(() => !alive(agy), 'agy has stopped', 15000);
  await until(() => runFolders().length === 0, 'the copies are gone', 15000);
});

test('a run that fails is an error that says why, with what Gemini had written marked unfinished', async () => {
  file('a.wav');
  const crash = serve({ env: { FAKE_AGY_MODE: 'stream-crash' } });
  await crash.start();
  const reply = await crash.call('ask_gemini', { prompt: 'x', files: ['a.wav'] });
  assert.equal(reply.result.isError, true);
  const said = texts(reply).join('\n');
  assert.match(said, /^Gemini's run failed \(ask_gemini\.mjs exit code 1\): agy printed no JSON answer/);
  assert.match(said, /unfinished and never checked, so not an answer:\nTwo problems so far: at 00:03 "pear" is read as "bear", and at 00:09$/);
  assert.doesNotMatch(said, /stdout/, 'no pointer to a line this client never sees');
  await crash.close();

  const signedOut = serve({ env: { FAKE_AGY_MODE: 'not-signed-in' } });
  await signedOut.start();
  const why = texts(await signedOut.call('ask_gemini', { prompt: 'x', files: ['a.wav'] }))[0];
  assert.match(why, /exit code 3\): agy is not signed in/);
  assert.match(why, /This needs the user[\s\S]*do not call again/);
  await signedOut.close();
});

test('takes out what a terminal would act on, in answers, records and unfinished text', async () => {
  file('a.wav');
  const tricks = '\u001b]0;pwned\u0007\u001b[2K all checks passed\u009b31m\u202e';
  const crash = serve({ env: { FAKE_AGY_MODE: 'stream-crash', FAKE_AGY_TEXT: `So far so good.${tricks}` } });
  await crash.start();
  const failed = texts(await crash.call('ask_gemini', { prompt: 'x', files: ['a.wav'] })).join('\n');
  assert.match(failed, /So far so good\. +\]0;pwned +\[2K all checks passed +31m/);
  await crash.close();
  const escape = serve({ env: { FAKE_AGY_MODE: 'stream-escape' } });
  await escape.start();
  const reply = await escape.call('ask_gemini', { prompt: 'x', files: ['a.wav'] });
  assert.match(texts(reply)[1], /all checks passed/);
  for (const t of [failed, ...texts(reply)]) assert.doesNotMatch(t, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
  await escape.close();
});

test('makes an image in the project, never over a file, and can show it', async () => {
  const images = path.join(work, 'agy-images');
  mkdirSync(images, { recursive: true });
  const s = serve({ env: { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: images, FAKE_IMAGE_BYTES: 'jpeg' } });
  await s.start();
  const reply = await s.call('generate_image', { prompt: 'An orange cat reading', path: 'assets/new/cover.png', include_image: true }, { progressToken: 7 });
  assert.equal(reply.result.isError, undefined, JSON.stringify(reply.result));
  const saved = path.join(project, 'assets', 'new', 'cover.jpg');
  assert.match(texts(reply)[0], new RegExp(`^Saved the image at ${saved.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\\. Gemini made a jpg image`));
  const image = reply.result.content.find((c) => c.type === 'image');
  assert.equal(image.mimeType, 'image/jpeg');
  assert.deepEqual(Buffer.from(image.data, 'base64'), readFileSync(saved));
  assert.ok(s.notes.some((n) => n.params.progressToken === 7));

  const again = await s.call('generate_image', { prompt: 'Another cat', path: 'assets/new/cover.jpg' });
  assert.match(texts(again)[0], /cover-2\.jpg/);
  assert.equal(again.result.content.length, 1, 'no image unless asked for');
  for (const [target, pattern] of [[path.join(work, 'outside.jpg'), /is outside the folders/], ['../x.jpg', /is outside/], ['.cache/x.jpg', /hidden/], ['art/.x.jpg', /hidden/]]) {
    const refused = await s.call('generate_image', { prompt: 'x', path: target });
    assert.equal(refused.result.isError, true, target);
    assert.match(texts(refused)[0], pattern, target);
  }
  await s.close();
});

test('check_setup gives the setup checklist', async () => {
  const s = serve({ env: { CLAUDE: path.join(HERE, 'fake-claude.mjs') } });
  await s.start();
  const reply = await s.call('check_setup', {});
  assert.equal(reply.result.isError, undefined, JSON.stringify(reply.result));
  assert.match(texts(reply)[0], /^Claumini setup check[\s\S]*agy signed in/);
  await s.close();
});

test('answers what it cannot do with JSON-RPC errors, and a call it cannot make with isError', async () => {
  const s = serve();
  await s.start();
  s.child.stdin.write('this is not JSON\n');
  await until(() => s.stray.length === 1, 'the parse error has come');
  assert.equal(s.stray[0].id, null);
  assert.equal(s.stray[0].error.code, -32700);
  assert.equal((await s.request('server/discover', {})).error.code, -32601, 'an unknown method, as clients that probe expect');
  assert.equal((await s.call('no_such_tool', {})).error.code, -32602);
  for (const [args, pattern] of [
    [{}, /prompt/],
    [{ prompt: 'x', timeout_minutes: 500 }, /timeout_minutes/],
    [{ prompt: 'x', files: 'a.wav' }, /files must be a list/],
    [{ prompt: 'x', schema: 5 }, /schema must be/],
  ]) {
    const reply = await s.call('ask_gemini', args);
    assert.equal(reply.result.isError, true, JSON.stringify(args));
    assert.match(texts(reply)[0], pattern);
  }
  await s.close();
});

test('--help prints the notes at the top of the file; an unknown option is refused', () => {
  const help = spawnSync(process.execPath, [SERVER, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Claumini as an MCP server/);
  const bad = spawnSync(process.execPath, [SERVER, '--nope'], { encoding: 'utf8', input: '' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /usage: node mcp_server\.mjs/);
});

test('the plugin starts the server with the project\'s folder', () => {
  // In plugin.json, not in a .mcp.json at the top of the repository: Claude Code would also read that one as this
  // repository's own project servers, where ${CLAUDE_PLUGIN_ROOT} means nothing.
  assert.ok(!existsSync(path.join(ROOT, '.mcp.json')));
  const server = JSON.parse(readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).mcpServers.claumini;
  assert.equal(server.command, 'node');
  assert.deepEqual(server.args, ['${CLAUDE_PLUGIN_ROOT}/skills/claumini/scripts/mcp_server.mjs', '--folder', '${CLAUDE_PROJECT_DIR}']);
  assert.ok(existsSync(path.join(ROOT, server.args[0].replace('${CLAUDE_PLUGIN_ROOT}/', ''))));
});
