// Tests for examples/narration-check/check.mjs with a fake agy that "listens" perfectly (or not at all):
//   node --test test/narration-check.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK = path.join(HERE, '../examples/narration-check/check.mjs');
const work = mkdtempSync(path.join(os.tmpdir(), 'claumini-narration-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

const put = (name, content) => { const p = path.join(work, name); writeFileSync(p, content); return p; };
const TEXT = 'The quiet harbor woke slowly under a pale morning sky';
const CONTROL_TEXT = 'Seven brave sailors carried heavy ropes across the wooden deck before sunrise';
const files = {
  text: put('chapter.txt', TEXT),
  take1: put('take 1.mp3', 'AUDIO-take1'),
  take2: put('take 2.mp3', 'AUDIO-take2'),
  control: put('known.wav', 'AUDIO-control'),
  controlText: put('known.txt', CONTROL_TEXT),
};
// What each recording really says: both takes swap "pale" for "gray"; take 2 also drops "slowly" for "softly".
const SPOKEN = {
  'AUDIO-take1': 'The quiet harbor woke slowly under a gray morning sky',
  'AUDIO-take2': 'The quiet harbor woke softly under a gray morning sky',
  'AUDIO-control': CONTROL_TEXT,
};

const checkEnv = (mode, env) => ({
  ...process.env, AGY: path.join(HERE, 'fake-agy.mjs'), FAKE_AGY_MODE: mode, FAKE_SPOKEN: JSON.stringify(SPOKEN), CLAUMINI_TMP: path.join(work, 'runs'), ...env,
});
function check(args, mode = 'narration', env = {}) {
  const r = spawnSync(process.execPath, [CHECK, ...args], { cwd: work, encoding: 'utf8', env: checkEnv(mode, env) });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

test('reports the differences of a recording without a control', () => {
  const r = check(['--text', files.text, files.take1]);
  assert.equal(r.code, 0, r.err);
  const out = r.json();
  assert.equal(out.status, 'problems');
  assert.deepEqual(out.findings.map((f) => [f.heard, f.expected]), [['gray', 'pale']]);
  assert.equal(out.control, undefined);
});

test('trusts the result when the planted mistake is caught (any position, any word)', () => {
  for (let i = 0; i < 6; i++) {
    const r = check(['--text', files.text, '--control', files.control, '--control-text', files.controlText, files.take1]);
    assert.equal(r.code, 0, r.err);
    const out = r.json();
    assert.equal(out.control.caught, true, JSON.stringify(out.control));
    assert.notEqual(out.control.takes[0].says, out.control.takes[0].text_says);
    assert.deepEqual(out.findings.map((f) => f.heard), ['gray'], 'control findings do not leak into the result');
  }
});

test('exits 7 when Gemini misses the planted mistake', () => {
  const r = check(['--text', files.text, '--control', files.control, '--control-text', files.controlText, files.take1], 'narration-deaf');
  assert.equal(r.code, 7, r.err);
  assert.equal(r.json().control.caught, false);
  assert.match(r.err, /not reliable/);
});

test('counts what Gemini reports in the control recording besides the planted mistake', () => {
  // The control recording really says "a" for "the" too, so its report has one finding too many. (Mistakes are only
  // planted in words of four or more letters, so this one can never be taken for the planted one.)
  const spoken = { ...SPOKEN, 'AUDIO-control': CONTROL_TEXT.replace(' the ', ' a ') };
  for (let i = 0; i < 6; i++) {
    const r = check(['--text', files.text, '--control', files.control, '--control-text', files.controlText, files.take1], 'narration', { FAKE_SPOKEN: JSON.stringify(spoken) });
    assert.equal(r.code, 0, r.err);
    const out = r.json();
    assert.equal(out.control.caught, true, JSON.stringify(out.control));
    assert.equal(out.control.false_alarms, 1, JSON.stringify(out.control));
    assert.deepEqual(out.control.takes[0].false_alarms.map((f) => [f.heard, f.expected]), [['a', 'the']]);
  }
});

test('plants whole words and recognises them in any script, however Gemini quotes them', () => {
  const cases = [
    // Hindi: the vowel signs are combining marks inside the words.
    { text: 'बहादुर नाविकों रस्सियाँ पहुँचाईं किनारे पहाड़ों' },
    // German written with separate accent marks (NFD): "Ma" + "\u0308" + "dchen" is one word.
    { text: 'Mädchen Bücher Häuser Brücken Gärten Türme Öfen'.normalize('NFD') },
    // Turkish, quoted in lower case: "Irmak" becomes "ırmak", with a dotless i.
    { text: 'Irmak Ilgaz Isparta Ihlamur Işıklı Ilıca', env: { FAKE_QUOTE_LOWER: 'tr' } },
    // Ukrainian, written with the apostrophe letter ʼ and quoted with ’.
    { text: 'пʼять мʼята пʼятниця сімʼя здоровʼя памʼять', env: { FAKE_QUOTE_APOSTROPHE: '\u2019' } },
  ];
  for (const { text, env = {} } of cases) {
    const controlText = put('control-words.txt', text);
    const spoken = JSON.stringify({ ...SPOKEN, 'AUDIO-control': text });
    const words = text.split(' ');
    for (let i = 0; i < 4; i++) {
      const r = check(['--text', files.text, '--control', files.control, '--control-text', controlText, files.take1], 'narration', { FAKE_SPOKEN: spoken, ...env });
      assert.equal(r.code, 0, `${text}: ${r.err}`);
      const [take] = r.json().control.takes;
      assert.ok(words.includes(take.says) && words.includes(take.text_says), `${text}: "${take.text_says}" planted for "${take.says}"`);
      assert.equal(take.false_alarms.length, 0, JSON.stringify(take));
    }
  }
});

test('a finding makes the status "problems", whatever verdict Gemini gave', () => {
  for (const verdict of ['ok', 'could_not_check']) {
    const r = check(['--text', files.text, files.take1], 'narration-says-ok', { FAKE_VERDICT: verdict });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.json().status, 'problems', verdict);
  }
});

test('a stop signal also stops the Gemini run and removes the temporary files', { skip: process.platform === 'win32' && 'Windows has no signals' }, async () => {
  const tmp = path.join(work, 'tmp-signal'), runs = path.join(work, 'runs-signal'), pidFile = path.join(work, 'helper.pid');
  mkdirSync(tmp);
  const child = spawn(process.execPath, [CHECK, '--text', files.text, files.take1], {
    cwd: work, stdio: 'ignore', env: checkEnv('hang', { FAKE_AGY_PIDFILE: pidFile, CLAUMINI_TMP: runs, TMPDIR: tmp }),
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(50);
  assert.ok(existsSync(pidFile), 'agy started');
  assert.equal(readdirSync(tmp).length, 1, 'check.mjs made its temporary folder');
  child.kill('SIGTERM');
  assert.deepEqual(await exited, { code: 143, signal: null });
  assert.deepEqual(readdirSync(tmp), [], 'its temporary folder is gone');
  assert.deepEqual(readdirSync(runs), [], 'the run folder and the lock are gone');
  const helper = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 40 && alive(helper); i++) await sleep(100);
  assert.ok(!alive(helper), 'what agy started is stopped too');
});

test('fails, and prints no result, when ask_gemini.mjs is killed', () => {
  const r = check(['--text', files.text, files.take1], 'kill-parent');
  assert.equal(r.code, 1, r.err);
  // Windows has no signals: a killed process simply ends with exit code 1.
  assert.match(r.err, process.platform === 'win32' ? /exited with code 1/ : /stopped by SIGKILL/);
  assert.equal(r.out, '');
});

test('marks findings that a second take confirms', () => {
  const r = check(['--text', files.text, '--control', files.control, '--control-text', files.controlText, '--confirm', files.take2, files.take1]);
  assert.equal(r.code, 0, r.err);
  const out = r.json();
  assert.deepEqual(out.findings.map((f) => [f.heard, f.confirmed]), [['gray', true]]);
  assert.deepEqual(out.second_take_only.map((f) => f.heard), ['softly']);
  assert.equal(out.control.takes.length, 2);
});

test('rejects bad arguments with exit code 2', () => {
  assert.equal(check([files.take1]).code, 2);
  assert.equal(check(['--text', files.text, '--control', files.control, files.take1]).code, 2);
  assert.equal(check(['--text', files.text, path.join(work, 'missing.mp3')]).code, 2);
});
