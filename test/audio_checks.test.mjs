// Tests for skills/claumini/scripts/audio_checks.mjs. They make short synthetic recordings with ffmpeg and are
// skipped where ffmpeg is not installed:
//   node --test test/audio_checks.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECKS = path.join(HERE, '../skills/claumini/scripts/audio_checks.mjs');
const work = mkdtempSync(path.join(os.tmpdir(), 'claumini-audio-test-'));
after(() => rmSync(work, { recursive: true, force: true }));
const noFfmpeg = spawnSync('ffmpeg', ['-version']).status !== 0 && 'ffmpeg is not installed';

// A tone, optionally with a silent stretch, at a given loudness (amplitude above 1 clips).
function tone(name, { seconds, gap, amplitude = 0.3 }) {
  const expr = gap ? `if(between(t\\,${gap[0]}\\,${gap[1]})\\,0\\,${amplitude}*sin(2*PI*440*t))` : `${amplitude}*sin(2*PI*440*t)`;
  const file = path.join(work, name);
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc=${expr}:s=16000:d=${seconds}`, file]);
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}
function checks(args, env = {}) {
  const r = spawnSync(process.execPath, [CHECKS, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

test('flags a long pause inside a recording, but not the lead-in', { skip: noFfmpeg }, () => {
  const file = tone('pause.wav', { seconds: 8, gap: [3, 6] });
  const r = checks([file]);
  assert.equal(r.code, 0, r.err);
  const [result] = r.json().files;
  assert.equal(result.seconds, 8);
  assert.equal(result.pauses.length, 1);
  assert.ok(Math.abs(result.pauses[0].start - 3) < 0.1 && Math.abs(result.pauses[0].end - 6) < 0.1, JSON.stringify(result.pauses));
  assert.deepEqual(result.flags, ['long_pause']);
  assert.deepEqual(checks(['--long-pause', '4', file]).json().files[0].flags, [], 'a shorter pause than the threshold is fine');
});

test('flags clipping', { skip: noFfmpeg }, () => {
  const r = checks([tone('loud.wav', { seconds: 2, amplitude: 1.6 })]);
  assert.equal(r.code, 0, r.err);
  const [result] = r.json().files;
  assert.ok(result.clipped_samples > 0);
  assert.deepEqual(result.flags, ['clipping']);
});

test('computes words per minute and flags a take far from the others', { skip: noFfmpeg }, () => {
  const text = path.join(work, 'text.txt');
  writeFileSync(text, 'one two three four five six seven eight nine ten eleven twelve');
  const takes = [tone('a.wav', { seconds: 8 }), tone('b.wav', { seconds: 8.4 }), tone('c.wav', { seconds: 12 })];
  const r = checks(['--text', text, ...takes]);
  assert.equal(r.code, 0, r.err);
  const out = r.json();
  assert.deepEqual(out.files.map((f) => f.words_per_minute), [90, 85.7, 60]);
  assert.deepEqual(out.files.map((f) => f.flags.includes('rate_outlier')), [false, false, true]);
  assert.equal(typeof out.loudness_spread_lu, 'number');
});

test('says when ffmpeg is missing (exit 3)', () => {
  const file = path.join(work, 'any.wav');
  writeFileSync(file, 'x');
  const r = checks([file], { FFMPEG: path.join(work, 'no-such-ffmpeg') });
  assert.equal(r.code, 3, r.err);
  assert.match(r.err, /ffmpeg was not found/);
});

test('--help prints the notes at the top of the script', () => {
  const r = checks(['--help']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Quick audio checks that need no model/);
  assert.match(r.out, /Exit codes:/);
});

test('rejects bad arguments with exit code 2', () => {
  assert.equal(checks([]).code, 2);
  assert.equal(checks(['--long-pause', 'soon', 'x.wav']).code, 2);
  assert.equal(checks([path.join(work, 'missing.wav')]).code, 2);
});
