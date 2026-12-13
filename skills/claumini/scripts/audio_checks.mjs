#!/usr/bin/env node
// Quick audio checks that need no model, using ffmpeg: length, pauses, clipping, loudness, cut-offs and speaking rate.
// Run them before asking Gemini: they are free, quick and repeatable, and they catch many rendering problems.
//
//   node audio_checks.mjs take1.mp3 take2.mp3
//   node audio_checks.mjs --text chapter3.txt --long-pause 2 chapter3-*.mp3
//
// Options:
//   --text <file>          the text the recordings say; adds words per minute (Unicode letters count as words; a word
//                          with an apostrophe, such as Ankara'ya, counts once; digits do not count, so spell numbers out)
//   --long-pause <sec>     a pause inside a recording at least this long is flagged (default 2.5)
//   --silence-db <dB>      what counts as silence (default -50)
//   -h, --help             print this help
//
// Prints one JSON line: {"files": [{"file", "seconds", "lead_in_seconds", "tail_seconds", "words_per_minute",
//   "pauses": [{"start", "end", "seconds"}], "max_volume_db", "near_full_scale_ratio", "flat_factor", "loudness_lufs",
//   "true_peak_dbfs", "start_db", "end_db", "flags": [...]}], "loudness_spread_lu": n}
// "seconds" is the length of the decoded audio; silence at the very start and end (from 0.3 s) is reported as
// lead_in_seconds and tail_seconds, not as pauses; words per minute leave both out. start_db and end_db are the level
// of the first and last 50 ms.
// Flags: "silent" (nothing to hear), "long_pause" (a pause inside the recording; often a stalled or dropped sentence),
// "clipping" (more than 0.1% of samples within 1 dB of full scale, or flat tops at full scale: likely distortion),
// "too_hot" (true peak above -1 dBFS, the most EBU R 128 allows), "cut_off_start" / "cut_off_end" (sound in the first
// or last 50 ms: the take may start or end in the middle of a word; some engines leave no lead-in, so listen),
// "rate_outlier" (with --text and three or more files: words per minute more than 15% away from the median, which
// often means skipped or repeated text).
// Exit codes: 0 ok, 2 bad arguments, 3 ffmpeg not found, 1 ffmpeg failed. FFMPEG overrides the ffmpeg path.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';

// --help prints the comment at the top of this file, so the help and the file's own notes never disagree.
function helpText() {
  const lines = [];
  for (const line of readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1)) {
    if (!line.startsWith('//')) break;
    lines.push(line.replace(/^\/\/ ?/, ''));
  }
  return lines.join('\n');
}

class Stop extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// On Windows a program named without a folder is looked for in the current folder before PATH (by Node, and by cmd.exe),
// so a project's own ffmpeg.exe would win over the real one. There a program is found on PATH alone, in its whole folders
// (a relative one is the current folder again), and started by its whole path; one that is not found is not started.
// Elsewhere the name is used as it is. `exts` are tried when it has none.
function onPath(name, exts) {
  if (process.platform !== 'win32' || /[\\/]/.test(name)) return name;
  const tries = path.extname(name) ? ['', ...exts] : exts;
  for (const dir of (process.env.PATH || '').split(';').map((d) => d.replace(/"/g, '').trim())) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const ext of tries) {
      const full = path.join(dir, name + ext);
      try { if (statSync(full).isFile()) return full; } catch { /* not here */ }
    }
  }
  return null;
}

function ffmpeg(args) {
  return new Promise((resolve) => {
    const file = onPath(FFMPEG, ['.com', '.exe']);
    if (!file) { resolve({ code: null, err: `${FFMPEG} was not found on PATH`, missing: true }); return; }
    const child = spawn(file, args, { windowsHide: true });
    let err = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.resume();
    child.on('error', (e) => resolve({ code: null, err: e.message, missing: e.code === 'ENOENT' }));
    child.on('close', (code) => resolve({ code, err }));
  });
}

const num = (text, re) => { const m = text.match(re); return m ? Number(m[1]) : null; };
const round = (x, digits = 2) => (x == null ? null : Math.round(x * 10 ** digits) / 10 ** digits);

async function measure(file, opts) {
  // One pass: silencedetect, volumedetect, astats and ebur128 all pass the audio through and report on stderr. Times
  // count from the audio's first sample (asetpts), also in a video whose sound starts after its picture.
  const r = await ffmpeg(['-hide_banner', '-nostats', '-i', file, '-vn',
    '-af', `asetpts=PTS-STARTPTS,silencedetect=noise=${opts.silenceDb}dB:d=0.3,volumedetect,astats,ebur128=peak=true`, '-f', 'null', '-']);
  if (r.missing) throw new Stop(3, 'ffmpeg was not found. Install it (https://ffmpeg.org) or set FFMPEG to its path.');
  if (r.code !== 0) throw new Stop(1, `ffmpeg could not read ${file}:\n${r.err.trim().slice(-600)}`);
  const overall = r.err.slice(r.err.lastIndexOf('] Overall'));
  // The length of the decoded audio. A file's own Duration can include encoder padding (MP3 does), which would turn the
  // silence at the end into a pause in the middle.
  const rate = num(r.err, /Input #0[\s\S]*?Audio:[^\n]*?(\d+) Hz/);
  const samples = num(overall, /Number of samples:\s*(\d+)/);
  const d = r.err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)(?:,\s*start:\s*(-?[\d.]+))?/);
  const seconds = rate && samples ? samples / rate
    : d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) - Math.max(0, Number(d[4] || 0)) : null;
  const pauses = [];
  for (const m of r.err.matchAll(/silence_start:\s*(-?[\d.]+)|silence_end:\s*([\d.]+)/g)) {
    if (m[1] != null) pauses.push({ start: Math.max(0, Number(m[1])), end: null });
    else if (pauses.length && pauses[pauses.length - 1].end == null) pauses[pauses.length - 1].end = Number(m[2]);
  }
  for (const p of pauses) if (p.end == null) p.end = seconds; // silence that runs to the end of the file
  // Silence at the very start or end is the lead-in and the tail, not a pause.
  const leadIn = pauses.find((p) => p.start <= 0.1);
  const tail = seconds == null ? null : pauses.find((p) => p !== leadIn && p.end >= seconds - 0.1);
  const inside = pauses.filter((p) => p !== leadIn && p !== tail)
    .map((p) => ({ start: round(p.start), end: round(p.end), seconds: round(p.end - p.start) }));
  // volumedetect's histogram_0db counts samples within 1 dB of full scale: loud, not always clipped, so it counts as
  // clipping only when there are many. Flat tops (astats' flat factor) count only at full scale, since quiet noise has
  // flat runs too. A probe instance of volumedetect also prints "n_samples: 0", so take the largest count.
  const nSamples = Math.max(0, ...[...r.err.matchAll(/n_samples:\s*(\d+)/g)].map((m) => Number(m[1])));
  const nearFullScale = num(r.err, /histogram_0db:\s*(\d+)/) || 0;
  const peakDb = num(overall, /Peak level dB:\s*(-?[\d.]+)/);
  const flatFactor = peakDb != null && peakDb > -0.5 ? num(overall, /Flat factor:\s*(-?[\d.]+)/) || 0 : 0;
  const summary = r.err.slice(r.err.lastIndexOf('Summary:'));
  // The level of the first and last 50 ms, on the decoded audio. Speech there means the take may be cut off.
  const edge = async (filter) => {
    const e = await ffmpeg(['-hide_banner', '-nostats', '-i', file, '-vn', '-af', `asetpts=PTS-STARTPTS,${filter},astats`, '-f', 'null', '-']);
    return num(e.err.slice(e.err.lastIndexOf('] Overall')), /RMS level dB:\s*(-?[\d.]+)/) ?? -120; // "-inf" is digital silence
  };
  return {
    file,
    seconds: round(seconds),
    lead_in_seconds: leadIn ? round(leadIn.end - leadIn.start) : 0,
    tail_seconds: tail ? round(tail.end - tail.start) : 0,
    pauses: inside,
    max_volume_db: num(r.err, /max_volume:\s*(-?[\d.]+) dB/),
    near_full_scale_ratio: nSamples ? round(nearFullScale / nSamples, 5) : null,
    flat_factor: round(flatFactor),
    loudness_lufs: num(summary, /I:\s*(-?[\d.]+) LUFS/),
    true_peak_dbfs: num(summary, /Peak:\s*(-?[\d.]+) dBFS/), // null for digital silence
    start_db: round(await edge('atrim=end=0.05'), 1),
    end_db: seconds ? round(await edge(`atrim=start=${Math.max(0, seconds - 0.05).toFixed(3)}`), 1) : null,
  };
}

async function main() {
  let opts, files;
  try {
    const parsed = parseArgs({
      args: process.argv.slice(2), allowPositionals: true, strict: true,
      options: { text: { type: 'string' }, 'long-pause': { type: 'string' }, 'silence-db': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    });
    if (parsed.values.help) { process.stdout.write(`${helpText()}\n`); return 0; }
    files = parsed.positionals;
    opts = {
      text: parsed.values.text,
      longPause: Number(parsed.values['long-pause'] ?? 2.5),
      silenceDb: Number(parsed.values['silence-db'] ?? -50),
    };
  } catch (e) { throw new Stop(2, e.message); }
  if (!files.length) throw new Stop(2, 'usage: node audio_checks.mjs [--text <file>] [--long-pause <sec>] [--silence-db <dB>] <recording>...');
  if (!(opts.longPause > 0) || !Number.isFinite(opts.silenceDb)) throw new Stop(2, '--long-pause must be a positive number of seconds and --silence-db a number');
  for (const f of [...files, opts.text].filter(Boolean)) if (!existsSync(f)) throw new Stop(2, `not found: ${f}`);
  // A suffix after an apostrophe belongs to its word (Turkish Ankara'ya, English don't).
  const words = opts.text ? (readFileSync(opts.text, 'utf8').replace(/(\p{L})['\u2019](\p{L})/gu, '$1$2').match(/\p{L}+/gu) || []).length : null;

  const results = [];
  for (const f of files) results.push(await measure(path.resolve(f), opts));
  for (const r of results) {
    const speaking = r.seconds == null ? null : r.seconds - r.lead_in_seconds - r.tail_seconds;
    r.words_per_minute = words && speaking > 0 ? round(words / (speaking / 60), 1) : null;
    r.flags = [];
    // Loudness needs 0.4 s of audio; a shorter clip counts as silent only if nothing in it passes --silence-db.
    if (r.max_volume_db == null || r.max_volume_db <= opts.silenceDb
      || (r.seconds >= 0.4 && r.loudness_lufs != null && r.loudness_lufs <= -60)) r.flags.push('silent');
    if (r.pauses.some((p) => p.seconds >= opts.longPause)) r.flags.push('long_pause');
    if (r.near_full_scale_ratio > 0.001 || r.flat_factor > 0) r.flags.push('clipping');
    if (r.true_peak_dbfs != null && r.true_peak_dbfs > -1) r.flags.push('too_hot');
    if (r.start_db > -35) r.flags.push('cut_off_start');
    if (r.end_db != null && r.end_db > -35) r.flags.push('cut_off_end');
  }
  const rates = results.map((r) => r.words_per_minute).filter((x) => x != null).sort((a, b) => a - b);
  if (rates.length >= 3) {
    const median = rates[Math.floor(rates.length / 2)];
    for (const r of results) if (r.words_per_minute != null && Math.abs(r.words_per_minute - median) / median > 0.15) r.flags.push('rate_outlier');
  }
  const loud = results.map((r) => r.loudness_lufs).filter((x) => x != null);
  process.stdout.write(`${JSON.stringify({ files: results, loudness_spread_lu: loud.length > 1 ? round(Math.max(...loud) - Math.min(...loud), 1) : null })}\n`);
  return 0;
}

main().then((code) => { process.exitCode = code; }, (e) => {
  process.stderr.write(`${e instanceof Stop ? e.message : (e && e.stack) || e}\n`);
  process.exitCode = e instanceof Stop ? e.code : 1;
});
