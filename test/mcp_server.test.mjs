// Tests for skills/claumini/scripts/mcp_server.mjs: a client talks to it as Claude Code, Claude Desktop or an editor
// would, one JSON-RPC message per line, with a fake agy (test/fake-agy.mjs) behind it. No subscription needed:
//   node --test test/mcp_server.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync,
  watch, writeFileSync,
} from 'node:fs';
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
const tmp = path.join(work, 'tmp'); // the system's temporary folder, as the server sees it: where its private files go
for (const dir of [project, runs, home, tmp]) mkdirSync(dir);
const log = path.join(work, 'agy-call.json');
const servers = [];
after(() => {
  for (const s of servers) if (s.child.exitCode === null && s.child.signalCode === null) s.child.kill('SIGKILL');
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // Windows may hold a file a moment longer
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
const privateFolders = () => readdirSync(tmp).filter((name) => name.startsWith('claumini-mcp-'));
const escapeRe = (t) => t.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
const links = process.platform === 'win32' ? 'symbolic links need extra rights on Windows' : false;
// agy's folder for this run's conversation (conv-123, as the fake says): ask_gemini.mjs, run with --no-links, takes an
// image only from agy's own folders, so the fake saves its pictures there.
const agyImages = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'conv-123');
mkdirSync(agyImages, { recursive: true });

// The server and a client for it. Every line the server prints must be a protocol message (`junk` collects the rest).
function serve({ args = ['--folder', project], cwd = work, env = {}, capabilities = {}, onRequest = null } = {}) {
  rmSync(log, { force: true });
  const child = spawn(process.execPath, [SERVER, ...args], {
    cwd, stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env, AGY: FAKE, FAKE_AGY_LOG: log, CLAUMINI_TMP: runs, HOME: home, USERPROFILE: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
      // Settings a developer may have in their own shell, which would change what these tests see.
      CLAUMINI_MODEL: '', CLAUMINI_PROGRESS: '', CLAUMINI_START_LIMIT_MINUTES: '', CLAUMINI_AGY_OUTPUT: '', ...env,
    },
  });
  const s = { child, notes: [], requests: [], stray: [], batches: [], junk: [], err: '', waiting: new Map(), nextId: 1 };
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
      // The answers to a batch come together, as one array.
      if (Array.isArray(m)) {
        if (!m.length || m.some((a) => !a || a.jsonrpc !== '2.0' || 'method' in a)) s.junk.push(line);
        s.batches.push(m);
        continue;
      }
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
  assert.deepEqual(privateFolders(), [], 'and so is the file that held the request');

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
  const bundledText = readFileSync(path.join(ROOT, 'skills/claumini/schemas/media-review.schema.json'), 'utf8');

  const bundled = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: 'media-review' });
  assert.deepEqual(JSON.parse(texts(bundled)[0]), { ok: true }, 'the answer is the object, as JSON');
  assert.equal(lastCall().schema, bundledText);

  const own = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: 'schemas/verdict.json' });
  assert.deepEqual(JSON.parse(texts(own)[0]), { ok: true });
  assert.equal(lastCall().schema, readFileSync(mine, 'utf8'));

  const object = { type: 'object', properties: { ok: { type: 'boolean' } } };
  const given = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: object });
  assert.deepEqual(JSON.parse(texts(given)[0]), { ok: true });
  assert.deepEqual(JSON.parse(lastCall().schema), object);
  assert.deepEqual(privateFolders(), [], 'the schema given in the call is removed after the run');

  // As JSON text, from a client that sends every argument as text.
  const asText = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: ` ${JSON.stringify(object)}` });
  assert.equal(asText.result.isError, undefined, JSON.stringify(asText.result));
  assert.deepEqual(JSON.parse(lastCall().schema), object);
  rmSync(log, { force: true });
  const broken = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: '{"type": "object",' });
  assert.equal(broken.result.isError, true);
  assert.match(texts(broken)[0], /^schema: the text is not valid JSON \(.*\); give the schema as an object$/);
  assert.ok(!existsSync(log), 'agy was not called');
  // JSON text that is not an object is said to be so, not looked for as a file.
  for (const [schema, what] of [['[{"type": "object"}]', 'a list'], [JSON.stringify(JSON.stringify(object)), 'a string \\(JSON written twice\\?\\)']]) {
    const reply = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema });
    assert.equal(reply.result.isError, true);
    assert.match(texts(reply)[0], new RegExp(`^schema: the JSON text holds ${what}, not an object; give the schema as an object$`));
  }
  assert.ok(!existsSync(log), 'agy was not called');

  // A path outside the folders is not swapped for the bundled schema of the same name (it may be a changed copy of
  // it), but a bundled schema may be named by its own whole path.
  rmSync(log, { force: true });
  const elsewhere = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: path.join(work, 'elsewhere', 'media-review.schema.json') });
  assert.equal(elsewhere.result.isError, true);
  assert.match(texts(elsewhere)[0], /^the schema .*elsewhere.media-review\.schema\.json is outside the folders this server may use [\s\S]* A bundled schema is given by its name alone: media-review\.$/);
  assert.ok(!existsSync(log), 'agy was not called');
  for (const schema of [path.join(ROOT, 'skills', 'claumini', 'schemas', 'media-review.schema.json'), path.join(ROOT, 'skills', 'claumini', 'schemas', 'media-review')]) {
    const byItsPath = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema });
    assert.equal(byItsPath.result.isError, undefined, JSON.stringify(byItsPath.result));
    assert.equal(lastCall().schema, bundledText);
  }

  // A folder in the project with a bundled schema's name does not hide that schema.
  mkdirSync(path.join(project, 'media-review'), { recursive: true });
  assert.equal(texts(await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: 'media-review' }))[0], '{\n  "ok": true\n}');
  assert.equal(lastCall().schema, bundledText);
  rmSync(path.join(project, 'media-review'), { recursive: true });

  const wrong = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: { type: 'array' } });
  assert.equal(wrong.result.isError, true);
  assert.match(texts(wrong)[0], /exit code 2\): agy needs a schema whose root is \{"type": "object"\}/);
  await s.close();
});

test('a schema given in the call works when the temporary folder is reached through a link, as macOS\'s is', { skip: links }, async () => {
  file('a.wav');
  const linkedTmp = path.join(work, 'tmp-link');
  symlinkSync(tmp, linkedTmp);
  const s = serve({ env: { TMPDIR: linkedTmp, TMP: linkedTmp, TEMP: linkedTmp } });
  await s.start();
  const object = { type: 'object', properties: { ok: { type: 'boolean' } } };
  const reply = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'], schema: object });
  assert.equal(reply.result.isError, undefined, JSON.stringify(reply.result));
  assert.deepEqual(JSON.parse(lastCall().schema), object);
  assert.deepEqual(privateFolders(), []);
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
    cases.push([{ files: ['link.wav'] }, /link\.wav leads through a link outside the folders this server may use/]);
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

test('says the same of a path outside or hidden whether it exists or not, so nothing can be learnt about it', async () => {
  const there = path.join(work, 'outside.wav');
  writeFileSync(there, 'RIFF');
  file('.private/secret.wav');
  const s = serve();
  await s.start();
  const said = async (f) => texts(await s.call('ask_gemini', { prompt: 'x', files: [f] }))[0];
  const missing = path.join(work, 'missing.wav');
  assert.equal((await said(there)).replace(there, 'P'), (await said(missing)).replace(missing, 'P'));
  assert.equal((await said('.private/secret.wav')).replace('secret', 'P'), (await said('.private/missing.wav')).replace('missing', 'P'));
  if (process.platform === 'win32') {
    // A path on another computer is judged by its name alone: Windows would sign in to that computer to look.
    assert.match(await said('\\\\server.example\\share\\a.wav'), /is outside the folders/);
  }
  await s.close();
});

test('follows a link that stays in the folders, and refuses one that leads out of them or to a hidden name', { skip: links }, async () => {
  const inside = file('linked/real.wav');
  file('.vault/key.wav');
  const outsideFile = path.join(work, 'outside-2.wav');
  writeFileSync(outsideFile, 'RIFF');
  symlinkSync(inside, path.join(project, 'linked', 'alias.wav'));
  symlinkSync('linked', path.join(project, 'linked-folder')); // a relative link, to a folder
  symlinkSync(path.join(project, '.vault', 'key.wav'), path.join(project, 'linked', 'innocent.wav'));
  symlinkSync(path.join(work, 'nowhere.wav'), path.join(project, 'linked', 'dangling.wav'));
  symlinkSync(outsideFile, path.join(project, 'linked', 'out.wav'));
  symlinkSync(work, path.join(project, 'up'));
  const s = serve();
  await s.start();
  const ok = await s.call('ask_gemini', { prompt: 'x', files: ['linked/alias.wav', 'linked-folder/real.wav'] });
  assert.equal(ok.result.isError, undefined, JSON.stringify(ok.result));
  const record = JSON.parse(texts(ok)[1].match(/^About this run: (.*)$/m)[1]);
  assert.deepEqual(record.files, { 'file1.wav': inside, 'file2.wav': inside }, 'the run gets the real paths');
  assert.ok(lastCall().args.length, 'agy was called');
  for (const [f, pattern] of [
    ['linked/innocent.wav', /hidden/],
    ['linked/dangling.wav', /dangling\.wav leads through a link outside the folders/],
    ['linked/out.wav', /leads through a link outside the folders/],
    ['up/outside-2.wav', /leads through a link outside the folders/],
  ]) {
    rmSync(log, { force: true });
    const reply = await s.call('ask_gemini', { prompt: 'x', files: [f] });
    assert.equal(reply.result.isError, true, f);
    assert.match(texts(reply)[0], pattern, f);
    assert.ok(!existsSync(log), `agy was not called for ${f}`);
  }
  await s.close();

  // An image: a link at its name is a name taken, and a folder link out of the project is refused.
  const painter = serve({ env: { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: agyImages, FAKE_IMAGE_BYTES: 'jpeg' } });
  await painter.start();
  symlinkSync(path.join(work, 'drawn-outside.jpg'), path.join(project, 'linked', 'cover.jpg'));
  const drawn = await painter.call('generate_image', { prompt: 'x', path: 'linked/cover.jpg' });
  assert.equal(drawn.result.isError, undefined, JSON.stringify(drawn.result));
  assert.match(texts(drawn)[0], new RegExp(`^Saved the image at ${escapeRe(path.join(project, 'linked', 'cover-2.jpg'))}\\.`));
  assert.ok(!existsSync(path.join(work, 'drawn-outside.jpg')), 'nothing was written where the link leads');
  rmSync(log, { force: true });
  const escape = await painter.call('generate_image', { prompt: 'x', path: 'up/escape.jpg' });
  assert.match(texts(escape)[0], /leads through a link outside the folders/);
  assert.ok(!existsSync(log) && !existsSync(path.join(work, 'escape.jpg')));
  await painter.close();
});

test('a file swapped for a link while the call waits its turn is refused, not followed', { skip: links }, async () => {
  const take = file('swap/take.wav');
  const secret = path.join(work, 'swap-secret.wav');
  writeFileSync(secret, 'SECRET');
  // Another run holds the turn meanwhile (one started from a shell, say), in the same temporary folder.
  const holder = spawn(process.execPath, [path.join(ROOT, 'skills/claumini/scripts/ask_gemini.mjs'), '--prompt', 'x', file('swap/other.wav')], {
    stdio: 'ignore',
    env: {
      ...process.env, AGY: FAKE, CLAUMINI_TMP: runs, HOME: home, USERPROFILE: home, FAKE_AGY_MODE: 'slow', FAKE_AGY_DELAY_MS: '2500',
      FAKE_AGY_TIMES: path.join(work, 'times-swap.jsonl'), CLAUMINI_MODEL: '', CLAUMINI_PROGRESS: '', CLAUMINI_AGY_OUTPUT: '',
    },
  });
  const held = new Promise((resolve) => { holder.on('exit', resolve); });
  await until(() => runFolders().length > 0, 'the other run holds the turn');
  const s = serve();
  await s.start();
  const reply = s.call('ask_gemini', { prompt: 'x', files: ['swap/take.wav'] }, { progressToken: 'swap' });
  await until(() => s.notes.some((n) => n.params.progressToken === 'swap' && /waiting for another Gemini run/i.test(n.params.message)), 'the call waits its turn');
  rmSync(take);
  symlinkSync(secret, take);
  const r = await reply;
  assert.equal(r.result.isError, true, JSON.stringify(r.result));
  assert.match(texts(r)[0], /exit code 2\): [\s\S]*take\.wav has a symbolic link on its way, or changed after it was checked/);
  assert.equal(await held, 0);
  await s.close();
});

test('generate_image needs the path of a file: a folder is refused, and nothing is saved beside it', async () => {
  mkdirSync(path.join(project, 'assets'), { recursive: true });
  const s = serve({ env: { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: work } });
  await s.start();
  // A path that ends with a separator, . or .. names a folder too, whether it is there yet or not.
  for (const target of ['.', project, 'assets/..', 'assets', `assets${path.sep}`, path.join(project, 'assets'), 'assets/thumbnails/',
    `assets${path.sep}thumbnails${path.sep}`, 'assets/thumbnails/.', 'assets/thumbnails/new/..']) {
    rmSync(log, { force: true });
    const reply = await s.call('generate_image', { prompt: 'x', path: target });
    assert.equal(reply.result.isError, true, target);
    assert.match(texts(reply)[0], /names a folder: give the path of the image file to make, such as assets\/cover\.jpg$/, target);
    assert.ok(!existsSync(log), `agy was not called for ${target}`);
  }
  assert.deepEqual(readdirSync(work).filter((n) => /^project\./.test(n)), [], 'nothing beside the project folder');
  assert.deepEqual(readdirSync(project).filter((n) => /^assets\./.test(n)), []);
  assert.deepEqual(readdirSync(path.join(project, 'assets')).filter((n) => n.startsWith('thumbnails')), [], 'no folder, nothing beside it');
  file('assets/take.wav');
  for (const target of ['assets/take.wav/cover.jpg', 'assets/take.wav/new/cover.jpg']) {
    rmSync(log, { force: true });
    const reply = await s.call('generate_image', { prompt: 'x', path: target });
    assert.equal(reply.result.isError, true, target);
    assert.match(texts(reply)[0], /take\.wav is not a folder/, target);
    assert.ok(!existsSync(log), `agy was not called for ${target}`);
  }
  await s.close();
});

test('the folders given may themselves be hidden: the rule is about the names inside them', async () => {
  const hiddenProject = path.join(work, '.config', 'proj');
  mkdirSync(path.join(hiddenProject, '.git'), { recursive: true });
  writeFileSync(path.join(hiddenProject, 'take.wav'), 'RIFF');
  writeFileSync(path.join(hiddenProject, '.git', 'x.wav'), 'RIFF');
  const s = serve({ args: ['--folder', hiddenProject] });
  await s.start();
  assert.equal(texts(await s.call('ask_gemini', { prompt: 'x', files: ['take.wav'] }))[0], 'fine');
  assert.match(texts(await s.call('ask_gemini', { prompt: 'x', files: ['.git/x.wav'] }))[0], /hidden/);
  await s.close();

  // A hidden folder given inside another folder given counts as given, in either order: the nearest folder decides.
  const media = path.join(hiddenProject, '.media');
  mkdirSync(path.join(media, '.cache'), { recursive: true });
  writeFileSync(path.join(media, 'clip.wav'), 'RIFF');
  writeFileSync(path.join(media, '.cache', 'old.wav'), 'RIFF');
  for (const args of [['--folder', hiddenProject, '--folder', media], ['--folder', media, '--folder', hiddenProject]]) {
    const both = serve({ args });
    await both.start();
    // By its whole path, and by a path from the first folder (relative paths start there).
    for (const f of [path.join(media, 'clip.wav'), path.relative(args[1], path.join(media, 'clip.wav'))]) {
      const reply = await both.call('ask_gemini', { prompt: 'x', files: [f] });
      assert.equal(texts(reply)[0], 'fine', `${args.join(' ')}: ${f}: ${JSON.stringify(reply.result)}`);
    }
    assert.match(texts(await both.call('ask_gemini', { prompt: 'x', files: [path.join(media, '.cache', 'old.wav')] }))[0], /hidden/);
    assert.match(texts(await both.call('ask_gemini', { prompt: 'x', files: [path.join(hiddenProject, '.git', 'x.wav')] }))[0], /hidden/);
    await both.close();
  }
});

test('a --folder that cannot be used is said, and the folder the server started in is not used instead', async () => {
  file('a.wav');
  const missing = path.join(work, 'no-such-project');
  const s = serve({ args: ['--folder', missing], cwd: project });
  await s.start();
  const reply = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] });
  assert.equal(reply.result.isError, true);
  assert.match(texts(reply)[0], new RegExp(`^this server has no folder whose files it may use: --folder ${escapeRe(missing)} does not exist\\. Give it`));
  assert.match(s.err, /--folder .*no-such-project does not exist or is not a folder/);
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

test('a root may be a single file; a root that is not a file on this computer is said, and nothing replaces it', async () => {
  const single = file('roots/single.wav');
  const other = file('roots/other.wav');
  let roots = [{ uri: pathToFileURL(single).href, name: 'one file' }];
  const s = serve({
    args: [], cwd: project, capabilities: { roots: { listChanged: true } },
    onRequest: (m, srv) => { if (m.method === 'roots/list') srv.send({ id: m.id, result: { roots } }); },
  });
  await s.start();
  assert.equal(texts(await s.call('ask_gemini', { prompt: 'x', files: [single] }))[0], 'fine');
  assert.match(texts(await s.call('ask_gemini', { prompt: 'x', files: [other] }))[0], /is outside the folders this server may use/);
  assert.match(texts(await s.call('generate_image', { prompt: 'x', path: single }))[0], /is outside the folders/, 'a file root is never written');
  roots = [{ uri: 'https://example.com/project' }];
  s.send({ method: 'notifications/roots/list_changed' });
  const reply = await s.call('ask_gemini', { prompt: 'x', files: [single] });
  assert.equal(reply.result.isError, true);
  assert.match(texts(reply)[0], /^this server has no folder whose files it may use: the client's root https:\/\/example\.com\/project is not a file on this computer\./);
  await s.close();
});

test('a call waits a while for the roots, and an answer that comes later still counts for the calls after it', async () => {
  file('a.wav');
  let asked = null;
  const s = serve({
    args: [], cwd: project, capabilities: { roots: {} }, env: { CLAUMINI_TEST_ROOTS_MS: '300' },
    onRequest: (m) => { if (m.method === 'roots/list') asked = m.id; },
  });
  await s.start();
  const early = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] });
  assert.equal(early.result.isError, true);
  assert.match(texts(early)[0], /the client has not said which folders this server may use \(it did not answer roots\/list within 0\.3 seconds\)/);
  assert.ok(asked !== null);
  s.send({ id: asked, result: { roots: [{ uri: pathToFileURL(project).href }] } });
  await s.request('ping');
  assert.equal(texts(await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] }))[0], 'fine');
  assert.equal(s.requests.filter((m) => m.method === 'roots/list').length, 1, 'asked once');
  await s.close();
});

test('when the client cannot list its roots, calls say so, ask again, and use no other folder', async () => {
  file('a.wav');
  const s = serve({
    args: [], cwd: project, capabilities: { roots: {} },
    onRequest: (m, srv) => { if (m.method === 'roots/list') srv.send({ id: m.id, error: { code: -32603, message: 'roots are off' } }); },
  });
  await s.start();
  for (let n = 1; n <= 2; n++) {
    const reply = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] });
    assert.equal(reply.result.isError, true);
    assert.match(texts(reply)[0], /the client could not list its roots \(roots are off\)/);
    assert.equal(s.requests.filter((m) => m.method === 'roots/list').length, n, 'asked at the start, then again for the next call');
  }
  await s.close();
});

test('with no folder to use, it says how to give it one rather than use the home folder', async () => {
  writeFileSync(path.join(home, 'a.wav'), 'RIFF');
  // "${CLAUDE_PROJECT_DIR}" as a client that does not fill in that variable passes it, or empty.
  const s = serve({ args: ['--folder', '${CLAUDE_PROJECT_DIR}', '--folder', ''], cwd: home });
  await s.start();
  const reply = await s.call('ask_gemini', { prompt: 'x', files: [path.join(home, 'a.wav')] });
  assert.equal(reply.result.isError, true);
  assert.match(texts(reply)[0], /no folder whose files it may use[\s\S]*--folder/);
  // The client's log for the server says why those two were left out, and that no folder is left.
  const none = 'calls find no folder unless the client names its roots (the server was started in the home folder, at the top of a drive or in a folder that is gone)';
  assert.ok(s.err.includes(`--folder "\${CLAUDE_PROJECT_DIR}" is a variable the client did not fill in, so it counts as not given; ${none}\n`), s.err);
  assert.ok(s.err.includes(`--folder "" is empty, so it counts as not given; ${none}\n`), s.err);
  await s.close();
});

test('says which folders calls use instead of a --folder the client did not fill in, and uses them', async () => {
  file('a.wav');
  writeFileSync(path.join(work, 'b.wav'), 'RIFF');
  // With another --folder: that one and the roots, never the folder the server was started in.
  const other = serve({ args: ['--folder', '${workspaceFolder}', '--folder', project], cwd: work });
  await other.start();
  assert.notEqual((await other.call('ask_gemini', { prompt: 'x', files: ['a.wav'] })).result.isError, true);
  const refused = await other.call('ask_gemini', { prompt: 'x', files: [path.join(work, 'b.wav')] });
  assert.equal(refused.result.isError, true);
  assert.match(texts(refused)[0], /is outside the folders this server may use/);
  assert.ok(other.err.includes('counts as not given; calls use the other folders given with --folder and the client\'s roots\n'), other.err);
  await other.close();
  // Alone, started in an ordinary folder: the roots, or else that folder.
  const alone = serve({ args: ['--folder', '${workspaceFolder}'], cwd: project });
  await alone.start();
  const reply = await alone.call('ask_gemini', { prompt: 'x', files: ['a.wav'] });
  assert.notEqual(reply.result.isError, true, JSON.stringify(reply.result));
  assert.ok(alone.err.includes('counts as not given; calls use the client\'s roots, or the folder the server was started in if the client has none; '
    + 'roots that cannot be listed or used are never replaced by it\n'), alone.err);
  await alone.close();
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

test('says nothing more about a call once it is cancelled: no progress and no answer', async () => {
  file('a.wav');
  const pidfile = path.join(work, 'agy-quiet.pid');
  const s = serve({ env: {
    FAKE_AGY_MODE: 'slow-to-stop', FAKE_AGY_STOP_MS: '1000', FAKE_AGY_PIDFILE: pidfile, FAKE_AGY_TIMES: path.join(work, 'times-quiet.jsonl'),
    CLAUMINI_TEST_HEARTBEAT_MS: '100',
  } });
  await s.start();
  const id = s.nextId;
  let answered = false;
  s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] }, { progressToken: 'quiet' }).then(() => { answered = true; }, () => {});
  const progress = () => s.notes.filter((n) => n.params && n.params.progressToken === 'quiet').length;
  await until(() => existsSync(pidfile) && progress() > 0, 'agy has started');
  const agy = Number(readFileSync(pidfile, 'utf8'));
  s.send({ method: 'notifications/cancelled', params: { requestId: id } });
  await s.request('ping'); // everything said before the cancel was read has come by now
  const before = progress();
  await until(() => !alive(agy), 'agy is gone');
  await until(() => runFolders().length === 0, 'the copies are gone');
  await sleep(300);
  assert.equal(progress(), before, 'no progress after the cancel');
  assert.equal(answered, false);
  assert.deepEqual(privateFolders(), []);
  await s.close();
});

test('a cancelled check_setup stops the checks it started', async () => {
  const pidfile = path.join(work, 'agy-login.pid');
  const s = serve({ env: { FAKE_AGY_MODE: 'hang-login', FAKE_AGY_PIDFILE: pidfile, CLAUDE: path.join(HERE, 'fake-claude.mjs') } });
  await s.start();
  const id = s.nextId;
  let answered = false;
  s.call('check_setup', {}).then(() => { answered = true; }, () => {});
  await until(() => existsSync(pidfile), 'the sign-in check has started');
  const agy = Number(readFileSync(pidfile, 'utf8'));
  s.send({ method: 'notifications/cancelled', params: { requestId: id } });
  await until(() => !alive(agy), 'the check has stopped', 15000);
  assert.deepEqual((await s.request('ping')).result, {});
  assert.equal(answered, false);
  await s.close();
});

test('stopped with SIGINT and then SIGTERM, as Claude Code stops it, it leaves no private file, agy or copy behind', { skip: process.platform === 'win32' && 'Windows has no stop signals' }, async () => {
  file('a.wav');
  const pidfile = path.join(work, 'agy-signals.pid');
  const s = serve({ env: { FAKE_AGY_MODE: 'slow-to-stop', FAKE_AGY_STOP_MS: '500', FAKE_AGY_PIDFILE: pidfile, FAKE_AGY_TIMES: path.join(work, 'times-signals.jsonl') } });
  await s.start();
  s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] }).catch(() => {});
  await until(() => existsSync(pidfile), 'agy has started');
  const agy = Number(readFileSync(pidfile, 'utf8'));
  assert.equal(privateFolders().length, 1, 'the request waits in a private file while the call runs');
  s.child.kill('SIGINT');
  await sleep(100);
  s.child.kill('SIGTERM');
  const end = await s.exited;
  assert.ok([130, 143].includes(end.code), JSON.stringify(end));
  assert.deepEqual(privateFolders(), [], 'the private files went with the server');
  await until(() => !alive(agy), 'agy has stopped', 15000);
  await until(() => runFolders().length === 0, 'the copies are gone', 15000);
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
  // Its private files outlive it, until the next server starts.
  const its = () => privateFolders().filter((name) => name.startsWith(`claumini-mcp-${s.child.pid}-`));
  assert.equal(its().length, 1);
  const next = serve();
  await next.start();
  assert.deepEqual(its(), [], 'the next server removed them');
  await next.close();
});

test('a server removes only folders that a server of this user left, and in them only the files it puts there', async () => {
  const ended = spawnSync(process.execPath, ['-e', '']).pid; // a process that is no longer running
  const left = (tag) => path.join(tmp, `claumini-mcp-${ended}-${tag}`);
  const folder = (tag, names) => {
    mkdirSync(left(tag));
    chmodSync(left(tag), 0o700);
    for (const name of names) writeFileSync(path.join(left(tag), name), 'x');
  };
  folder('plain', ['request.txt', 'schema.json']); // as a server killed outright leaves it
  folder('more', ['request.txt', 'notes.txt']); // with more in it than a server puts there
  mkdirSync(path.join(left('more'), 'sub'));
  writeFileSync(path.join(left('more'), 'sub', 'request.txt'), 'x');
  const posix = process.platform !== 'win32';
  const elsewhere = path.join(work, 'sweep-elsewhere');
  if (posix) {
    folder('open', ['request.txt']);
    chmodSync(left('open'), 0o755); // a folder others may open: not one a server made
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, 'request.txt'), 'keep');
    symlinkSync(elsewhere, left('link')); // a link under the name of a private folder
  }
  try {
    const s = serve();
    await s.start();
    assert.equal(existsSync(left('plain')), false, 'a folder as a server leaves it is removed');
    assert.deepEqual(readdirSync(left('more')).sort(), ['notes.txt', 'sub'], 'only the files a server puts there are removed');
    assert.deepEqual(readdirSync(path.join(left('more'), 'sub')), ['request.txt'], 'and nothing in a folder below');
    if (posix) {
      assert.deepEqual(readdirSync(left('open')), ['request.txt'], 'a folder others may open is left as it is');
      assert.equal(lstatSync(left('link')).isSymbolicLink(), true, 'a link is left as it is');
      assert.deepEqual(readdirSync(elsewhere), ['request.txt'], 'and so is what it leads to');
    }
    await s.close();
  } finally {
    for (const tag of ['plain', 'more', 'open', 'link']) rmSync(left(tag), { recursive: true, force: true });
  }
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
  const images = agyImages;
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

  // A file that turns out not to hold an image is saved, but not shown.
  const plain = serve({ env: { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: images } });
  await plain.start();
  const odd = await plain.call('generate_image', { prompt: 'x', path: 'assets/plain.png', include_image: true });
  assert.equal(odd.result.isError, undefined, JSON.stringify(odd.result));
  assert.deepEqual(odd.result.content.map((c) => c.type), ['text', 'text']);
  assert.equal(texts(odd)[1], 'The image is not included here: it does not hold an image.');
  await plain.close();

  // Showing an image does not move the folder the server works from: here the one it was started in (no --folder).
  const started = serve({ args: [], cwd: project, env: { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: images, FAKE_IMAGE_BYTES: 'jpeg' } });
  await started.start();
  const shown = await started.call('generate_image', { prompt: 'x', path: 'assets/deep/shown.jpg', include_image: true });
  assert.ok(shown.result.content.some((c) => c.type === 'image'), JSON.stringify(shown.result));
  const next = await started.call('generate_image', { prompt: 'x', path: 'top.jpg' });
  assert.match(texts(next)[0], new RegExp(`^Saved the image at ${escapeRe(path.join(project, 'top.jpg'))}\\.`));
  await started.close();
});

test('showing an image leaves the server in the folder it holds, even one renamed meanwhile', { skip: !existsSync('/proc/self/cwd') && 'needs /proc to see where a process is' }, async () => {
  const start = path.join(work, 'start-here');
  mkdirSync(start, { recursive: true });
  const s = serve({ cwd: start, env: { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: agyImages, FAKE_IMAGE_BYTES: 'jpeg' } });
  await s.start();
  // Node remembers the name the folder had at the start; the server must go back to the folder itself.
  const renamed = path.join(work, 'start-renamed');
  renameSync(start, renamed);
  const shown = await s.call('generate_image', { prompt: 'x', path: 'assets/stay/cover.jpg', include_image: true });
  assert.ok(shown.result.content.some((c) => c.type === 'image'), JSON.stringify(shown.result));
  assert.equal(readlinkSync(`/proc/${s.child.pid}/cwd`), renamed);
  await s.close();
});

test('an image swapped for a named pipe before it is shown is refused at once, and the server goes on', { skip: process.platform !== 'linux' && 'needs inotify, to swap the image the moment it is made' }, async () => {
  const folder = path.join(project, 'piped');
  mkdirSync(folder);
  const pipe = path.join(project, 'pipe.tmp');
  assert.equal(spawnSync('mkfifo', [pipe]).status, 0);
  const target = path.join(folder, 'cover.jpg');
  let swapped = false;
  // Someone who can write in the project puts a pipe in the image's place as soon as it is there.
  const watcher = watch(folder, () => {
    if (swapped) return;
    try { if (!lstatSync(target).isFile()) return; } catch { return; }
    renameSync(pipe, target);
    swapped = true;
  });
  try {
    const s = serve({ env: { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: agyImages, FAKE_IMAGE_BYTES: 'jpeg' } });
    await s.start();
    const reply = await s.call('generate_image', { prompt: 'x', path: 'piped/cover.jpg', include_image: true });
    assert.equal(swapped, true);
    assert.deepEqual(reply.result.content.map((c) => c.type), ['text', 'text'], JSON.stringify(reply.result));
    assert.equal(texts(reply)[1], 'The image is not included here: it was changed after it was saved.');
    assert.deepEqual((await s.request('ping')).result, {});
    await s.close();
  } finally {
    watcher.close();
    rmSync(folder, { recursive: true, force: true });
    rmSync(pipe, { force: true });
  }
});

test('a link at the image\'s name is a name taken, even one to a folder: the image goes beside it', { skip: links }, async () => {
  const gallery = path.join(project, 'shelf', 'gallery');
  mkdirSync(gallery, { recursive: true });
  symlinkSync(gallery, path.join(project, 'shelf', 'latest.jpg'));
  const s = serve({ env: { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: agyImages, FAKE_IMAGE_BYTES: 'jpeg' } });
  await s.start();
  const reply = await s.call('generate_image', { prompt: 'x', path: 'shelf/latest.jpg' });
  assert.equal(reply.result.isError, undefined, JSON.stringify(reply.result));
  assert.match(texts(reply)[0], new RegExp(`^Saved the image at ${escapeRe(path.join(project, 'shelf', 'latest-2.jpg'))}\\.`));
  assert.deepEqual(readdirSync(gallery), [], 'nothing went into the folder the link leads to');
  await s.close();
});

test('generate_image takes only an image agy made in its own folders, never a file the reply names in the project', async () => {
  // A home of its own, so no picture of another test's can turn up in agy's folders.
  const own = path.join(work, 'home-planted');
  mkdirSync(own, { recursive: true });
  // The reply names a picture someone put in the project, new enough to pass for this run's.
  const planted = path.join(project, 'incoming');
  mkdirSync(planted, { recursive: true });
  const s = serve({ env: { FAKE_AGY_MODE: 'image', FAKE_IMAGE_DIR: planted, FAKE_IMAGE_BYTES: 'jpeg', HOME: own, USERPROFILE: own } });
  await s.start();
  const reply = await s.call('generate_image', { prompt: 'x', path: 'art/planted.jpg', include_image: true });
  assert.equal(reply.result.isError, true, JSON.stringify(reply.result));
  assert.match(texts(reply)[0], /no new image came back/);
  assert.ok(!existsSync(path.join(project, 'art')), 'nothing was saved');
  assert.equal(reply.result.content.filter((c) => c.type === 'image').length, 0);
  await s.close();
});

test('a short name of a hidden file or folder counts as hidden (Windows makes them)', { skip: process.platform !== 'win32' && 'short names are a Windows volume\'s' }, async (t) => {
  const dir = path.join(project, 'short');
  mkdirSync(path.join(dir, '.media'), { recursive: true });
  writeFileSync(path.join(dir, '.env'), 'SECRET=1');
  writeFileSync(path.join(dir, '.media', 'clip.wav'), 'RIFF');
  if (!existsSync(path.join(dir, 'ENV~1')) || !existsSync(path.join(dir, 'MEDIA~1'))) {
    t.skip('this volume makes no short names');
    return;
  }
  const s = serve();
  await s.start();
  for (const f of ['short/ENV~1', 'short/MEDIA~1/clip.wav']) {
    rmSync(log, { force: true });
    const reply = await s.call('ask_gemini', { prompt: 'x', files: [f] });
    assert.equal(reply.result.isError, true, f);
    assert.match(texts(reply)[0], /is hidden or in a hidden folder/, f);
    assert.ok(!existsSync(log), `agy was not called for ${f}`);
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
  assert.ok(!('id' in s.stray[0]), 'no id, as none could be read');
  assert.equal(s.stray[0].error.code, -32700);
  s.child.stdin.write('{"jsonrpc":"2.0","id":77}\n');
  s.child.stdin.write('{"jsonrpc":"2.0","id":{"x":1},"method":"ping"}\n');
  await until(() => s.stray.length === 3, 'both are answered');
  assert.deepEqual(s.stray[1], { jsonrpc: '2.0', id: 77, error: { code: -32600, message: 'Invalid Request: no method' } });
  assert.equal(s.stray[2].error.code, -32600);
  assert.ok(!('id' in s.stray[2]));
  assert.equal((await s.request('server/discover', {})).error.code, -32601, 'an unknown method, as clients that probe expect');
  assert.equal((await s.call('no_such_tool', {})).error.code, -32602);
  for (const [args, pattern] of [
    [{}, /prompt/],
    [{ prompt: 'x', timeout_minutes: 500 }, /timeout_minutes/],
    [{ prompt: 'x', files: 'a.wav' }, /files must be a list/],
    [{ prompt: 'x', schema: 5 }, /schema must be/],
    [{ prompt: 'x', file: 'a.wav' }, /^ask_gemini has no argument "file"\. It takes prompt, files, schema, model, timeout_minutes, keep_names\.$/],
  ]) {
    const reply = await s.call('ask_gemini', args);
    assert.equal(reply.result.isError, true, JSON.stringify(args));
    assert.match(texts(reply)[0], pattern);
  }
  assert.equal(texts(await s.call('check_setup', { verbose: true }))[0], 'check_setup has no argument "verbose". It takes none.');
  // Arguments that are not an object are refused, not taken for none: nothing runs.
  for (const [name, args, kind] of [
    ['ask_gemini', JSON.stringify({ prompt: 'Transcribe it', files: ['a.wav'] }), 'text'],
    ['ask_gemini', [{ prompt: 'x' }], 'a list'],
    ['generate_image', 5, 'a number'],
    ['check_setup', 'verbose', 'text'],
  ]) {
    const reply = await s.call(name, args);
    assert.equal(reply.result.isError, true, JSON.stringify(args));
    assert.match(texts(reply)[0], new RegExp(`^${name} takes its arguments as an object of names and values, not as ${kind}\\. It takes `));
  }
  assert.match(texts(await s.call('ask_gemini', null))[0], /^prompt/, 'null is taken for no arguments');
  await s.close();
});

test('takes a batch of messages, and answers it with one array once all its answers are ready', async () => {
  const s = serve();
  await s.start();
  s.child.stdin.write(`${JSON.stringify([
    { jsonrpc: '2.0', id: 'b-1', method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'none' } },
    { jsonrpc: '2.0', id: 'b-2', method: 'tools/call', params: { name: 'ask_gemini', arguments: {} } },
    5,
  ])}\n`);
  await until(() => s.batches.length === 1, 'the batch is answered');
  const [answers] = s.batches;
  assert.equal(answers.length, 3, JSON.stringify(answers));
  assert.deepEqual(answers[0], { jsonrpc: '2.0', id: 'b-1', result: {} });
  assert.equal(answers[1].id, 'b-2');
  assert.equal(answers[1].result.isError, true);
  assert.deepEqual(answers[2], { jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Request' } });
  s.child.stdin.write('[]\n');
  await until(() => s.stray.length === 1, 'the empty batch is answered');
  assert.deepEqual(s.stray[0], { jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Request: an empty batch' } });
  await s.close();
});

test('a value that cannot be turned into text, such as {"toString": 1}, is shown as JSON, and the server goes on', async () => {
  file('a.wav');
  const odd = { toString: 1 };
  let answer = { result: { roots: [{ uri: odd }] } };
  const s = serve({
    args: [], cwd: project, capabilities: { roots: { listChanged: true } },
    onRequest: (m, srv) => { if (m.method === 'roots/list') srv.send({ id: m.id, ...answer }); },
  });
  await s.start();
  assert.deepEqual((await s.call(odd, {})).error, { code: -32602, message: 'Unknown tool: {"toString":1}' });
  s.child.stdin.write(`${JSON.stringify([
    { jsonrpc: '2.0', id: 'odd-1', method: 'ping' },
    { jsonrpc: '2.0', id: 'odd-2', method: 'tools/call', params: { name: [odd] } },
  ])}\n`);
  await until(() => s.batches.length === 1, 'the batch is answered');
  assert.deepEqual(s.batches[0], [
    { jsonrpc: '2.0', id: 'odd-1', result: {} },
    { jsonrpc: '2.0', id: 'odd-2', error: { code: -32602, message: 'Unknown tool: [{"toString":1}]' } },
  ]);
  const odd1 = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] });
  assert.equal(odd1.result.isError, true);
  assert.match(texts(odd1)[0], /the client's root \{"toString":1\} is not a file on this computer/);
  answer = { error: { code: -32603, message: odd } };
  s.send({ method: 'notifications/roots/list_changed' });
  const odd2 = await s.call('ask_gemini', { prompt: 'x', files: ['a.wav'] });
  assert.equal(odd2.result.isError, true);
  assert.match(texts(odd2)[0], /the client could not list its roots \(\{"toString":1\}\)/);
  assert.deepEqual((await s.request('ping')).result, {});
  assert.equal(s.child.exitCode, null, 'still running');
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
