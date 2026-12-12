// Tests for examples/narration-check/check.mjs with a fake agy that "listens" perfectly (or not at all):
//   node --test test/narration-check.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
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

function check(args, mode = 'narration', env = {}) {
  const r = spawnSync(process.execPath, [CHECK, ...args], {
    cwd: work, encoding: 'utf8',
    env: { ...process.env, AGY: path.join(HERE, 'fake-agy.mjs'), FAKE_AGY_MODE: mode, FAKE_SPOKEN: JSON.stringify(SPOKEN), CLAUMINI_TMP: path.join(work, 'runs'), ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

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

test('a finding makes the status "problems", whatever verdict Gemini gave', () => {
  const r = check(['--text', files.text, files.take1], 'narration-says-ok');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().status, 'problems');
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
