// Tests for skills/claumini/scripts/audio_checks.mjs. They make short synthetic recordings with ffmpeg and are
// skipped where ffmpeg is not installed, unless REQUIRE_FFMPEG is set (CI sets it where it installs ffmpeg):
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
const noFfmpeg = !process.env.REQUIRE_FFMPEG && spawnSync('ffmpeg', ['-version']).status !== 0 && 'ffmpeg is not installed';
const noMp3 = noFfmpeg || (!/libmp3lame/.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout)
  && 'this ffmpeg cannot write MP3');

// A tone standing in for speech: silent for `lead` seconds at the start and `tail` at the end (0.15 s by default, too
// short to count as a lead-in or tail), with optional silent `gaps` inside, at a given loudness (above 1 clips).
// `rate` is the sample rate and `file` names the output, whose extension picks the format.
function tone(name, { seconds, gaps = [], lead = 0.15, tail = 0.15, amplitude = 0.3, rate = 16000, codec = [] }) {
  const quiet = [`lt(t\\,${lead})`, `gte(t\\,${seconds - tail})`, ...gaps.map(([a, b]) => `between(t\\,${a}\\,${b})`)];
  const expr = `if(${quiet.join('+')}\\,0\\,${amplitude}*sin(2*PI*440*t))`;
  const file = path.join(work, name);
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
    `aevalsrc=${expr}:s=${rate}:d=${seconds}`, ...codec, file]);
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}
// A short black video with the recording as its sound, starting `offset` seconds after the picture. The sound stays
// PCM, so no encoder adds silence of its own at either end.
function video(name, audio, offset) {
  const file = path.join(work, name);
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=5',
    '-itsoffset', String(offset), '-i', audio, '-map', '0:v', '-map', '1:a', '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', file]);
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}
function checks(args, env = {}) {
  const r = spawnSync(process.execPath, [CHECKS, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

const near = (a, b) => Math.abs(a - b) < 0.1;

test('flags a long pause inside a recording', { skip: noFfmpeg }, () => {
  const file = tone('pause.wav', { seconds: 8, gaps: [[3, 6]] });
  const r = checks([file]);
  assert.equal(r.code, 0, r.err);
  const [result] = r.json().files;
  assert.equal(result.seconds, 8);
  assert.equal(result.pauses.length, 1);
  assert.ok(near(result.pauses[0].start, 3) && near(result.pauses[0].end, 6), JSON.stringify(result.pauses));
  assert.deepEqual(result.flags, ['long_pause']);
  assert.deepEqual(checks(['--long-pause', '4', file]).json().files[0].flags, [], 'a shorter pause than the threshold is fine');
});

test('reports the lead-in and the tail apart from pauses, and leaves them out of words per minute', { skip: noFfmpeg }, () => {
  const text = path.join(work, 'six.txt');
  writeFileSync(text, 'one two three four five six');
  const r = checks(['--text', text, tone('edges.wav', { seconds: 8, lead: 1, tail: 2, gaps: [[4, 5]] })]);
  assert.equal(r.code, 0, r.err);
  const [result] = r.json().files;
  assert.ok(near(result.lead_in_seconds, 1) && near(result.tail_seconds, 2), JSON.stringify(result));
  assert.equal(result.pauses.length, 1, JSON.stringify(result.pauses));
  assert.ok(near(result.pauses[0].start, 4) && near(result.pauses[0].end, 5), JSON.stringify(result.pauses));
  assert.ok(near(result.words_per_minute, 72), `6 words in 5 s of speaking: ${result.words_per_minute}`);
  assert.deepEqual(result.flags, []);
});

test('measures an MP3 by its decoded audio, so encoder padding is neither length nor tail', { skip: noMp3 }, () => {
  const mp3 = ['-c:a', 'libmp3lame', '-b:a', '64k'];
  const ends = tone('ends.mp3', { seconds: 3, tail: 1, rate: 22050, codec: mp3 });
  const cut = tone('cut.mp3', { seconds: 3, tail: 0, rate: 22050, codec: mp3 });
  const r = checks([ends, cut]);
  assert.equal(r.code, 0, r.err);
  const [a, b] = r.json().files;
  assert.equal(a.seconds, 3, 'the header says about 3.06 s; the audio is 3 s');
  assert.ok(near(a.tail_seconds, 1), JSON.stringify(a));
  assert.deepEqual(a.pauses, []);
  assert.deepEqual(a.flags, []);
  assert.equal(b.seconds, 3);
  assert.deepEqual(b.flags, ['cut_off_end'], 'the last 50 ms of the decoded audio still has sound');
});

test('flags a take that starts or ends in the middle of a sound', { skip: noFfmpeg }, () => {
  const r = checks([tone('abrupt.wav', { seconds: 2, lead: 0, tail: 0 })]);
  assert.equal(r.code, 0, r.err);
  const [result] = r.json().files;
  assert.ok(result.start_db > -35 && result.end_db > -35, JSON.stringify(result));
  assert.deepEqual(result.flags, ['cut_off_start', 'cut_off_end']);
});

test('measures a video by its sound, also when the sound starts after the picture', { skip: noFfmpeg }, () => {
  const late = video('late.mov', tone('late-sound.wav', { seconds: 4, lead: 1 }), 0.5);
  const abrupt = video('abrupt.mov', tone('abrupt-sound.wav', { seconds: 2, lead: 0 }), 0.06);
  const r = checks([late, abrupt]);
  assert.equal(r.code, 0, r.err);
  const [a, b] = r.json().files;
  assert.ok(near(a.lead_in_seconds, 1), `the silent second is the lead-in, not a pause: ${JSON.stringify(a)}`);
  assert.deepEqual(a.pauses, []);
  assert.deepEqual(a.flags, []);
  assert.ok(b.start_db > -35, `the first 50 ms of sound are loud: ${JSON.stringify(b)}`);
  assert.ok(b.flags.includes('cut_off_start'), JSON.stringify(b));
});

test('flags clipping and a true peak above -1 dBFS', { skip: noFfmpeg }, () => {
  const r = checks([tone('loud.wav', { seconds: 2, amplitude: 1.6 })]);
  assert.equal(r.code, 0, r.err);
  const [result] = r.json().files;
  assert.ok(result.near_full_scale_ratio > 0.001, JSON.stringify(result));
  assert.ok(result.flat_factor > 0, JSON.stringify(result));
  assert.deepEqual(result.flags, ['clipping', 'too_hot']);
  const quiet = checks([tone('quiet.wav', { seconds: 2 })]).json().files[0];
  assert.equal(quiet.near_full_scale_ratio, 0);
  assert.deepEqual(quiet.flags, []);
});

test('flags a silent recording, and a very short one is not silent', { skip: noFfmpeg }, () => {
  const text = path.join(work, 'two.txt');
  writeFileSync(text, 'two words');
  const r = checks(['--text', text, tone('silent.wav', { seconds: 2, amplitude: 0 }), tone('short.wav', { seconds: 0.35, lead: 0.05, tail: 0.05 })]);
  assert.equal(r.code, 0, r.err);
  const [silent, short] = r.json().files;
  assert.deepEqual(silent.flags, ['silent']);
  assert.equal(silent.words_per_minute, null);
  assert.ok(near(silent.lead_in_seconds, 2) && silent.tail_seconds === 0, JSON.stringify(silent));
  assert.deepEqual(short.flags, [], 'loudness cannot be measured under 0.4 s, which does not make it silent');
});

test('computes words per minute and flags a take far from the others', { skip: noFfmpeg }, () => {
  const text = path.join(work, 'text.txt');
  // Twelve words: a suffix after an apostrophe belongs to its word, and digits are not words.
  writeFileSync(text, "Ankara'ya two three four five six seven eight nine ten eleven don\u2019t 1923");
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
