#!/usr/bin/env node
// Quick audio checks that need no model, using ffmpeg: length, pauses, clipping, loudness and speaking rate.
// Run them before asking Gemini: they are free, instant and repeatable, and they catch many rendering problems.
//
//   node audio_checks.mjs take1.mp3 take2.mp3
//   node audio_checks.mjs --text chapter3.txt --long-pause 2 chapter3-*.mp3
//
// Options:
//   --text <file>          the text the recordings say; adds words per minute (Unicode letters count as words)
//   --long-pause <sec>     a pause inside a recording at least this long is flagged (default 2.5)
//   --silence-db <dB>      what counts as silence (default -50)
//   -h, --help             print this help
//
// Prints one JSON line: {"files": [{"file", "seconds", "words_per_minute", "pauses": [{"start", "end", "seconds"}],
//   "max_volume_db", "clipped_samples", "loudness_lufs", "true_peak_dbfs", "flags": [...]}], "loudness_spread_lu": n}
// Flags: "long_pause" (a pause inside the recording; often a stalled or dropped sentence), "clipping" (samples at
// full scale; a few may be inaudible, many mean distortion), "rate_outlier" (with --text and three or more files:
// words per minute more than 15% away from the median, which often means skipped or repeated text).
// Exit codes: 0 ok, 2 bad arguments, 3 ffmpeg not found, 1 ffmpeg failed. FFMPEG overrides the ffmpeg path.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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

function ffmpeg(args) {
  return new Promise((resolve) => {
    const child = spawn(FFMPEG, args, { windowsHide: true });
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
  // One pass: silencedetect, volumedetect and ebur128 all pass the audio through and report on stderr.
  const r = await ffmpeg(['-hide_banner', '-nostats', '-i', file, '-vn',
    '-af', `silencedetect=noise=${opts.silenceDb}dB:d=0.3,volumedetect,ebur128=peak=true`, '-f', 'null', '-']);
  if (r.missing) throw new Stop(3, 'ffmpeg was not found. Install it (https://ffmpeg.org) or set FFMPEG to its path.');
  if (r.code !== 0) throw new Stop(1, `ffmpeg could not read ${file}:\n${r.err.trim().slice(-600)}`);
  const d = r.err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const seconds = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null;
  const pauses = [];
  for (const m of r.err.matchAll(/silence_start:\s*(-?[\d.]+)|silence_end:\s*([\d.]+)/g)) {
    if (m[1] != null) pauses.push({ start: Math.max(0, Number(m[1])), end: null });
    else if (pauses.length && pauses[pauses.length - 1].end == null) pauses[pauses.length - 1].end = Number(m[2]);
  }
  for (const p of pauses) {
    if (p.end == null) p.end = seconds; // silence that runs to the end of the file
    p.seconds = round(p.end - p.start);
    p.start = round(p.start);
    p.end = round(p.end);
  }
  // Pauses at the very start or end are the usual lead-in and tail, not a problem.
  const inside = pauses.filter((p) => p.start > 0.05 && seconds != null && p.end < seconds - 0.05);
  const maxVolume = num(r.err, /max_volume:\s*(-?[\d.]+) dB/);
  const atFullScale = num(r.err, /histogram_0db:\s*(\d+)/) || 0;
  const summary = r.err.slice(r.err.lastIndexOf('Summary:'));
  return {
    file,
    seconds: round(seconds),
    pauses: inside,
    max_volume_db: maxVolume,
    clipped_samples: maxVolume != null && maxVolume >= -0.1 ? atFullScale : 0,
    loudness_lufs: num(summary, /I:\s*(-?[\d.]+) LUFS/),
    true_peak_dbfs: num(summary, /Peak:\s*(-?[\d.]+|-inf) dBFS/),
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
  const words = opts.text ? (readFileSync(opts.text, 'utf8').match(/\p{L}+/gu) || []).length : null;

  const results = [];
  for (const f of files) results.push(await measure(path.resolve(f), opts));
  for (const r of results) {
    r.words_per_minute = words && r.seconds ? round(words / (r.seconds / 60), 1) : null;
    r.flags = [];
    if (r.pauses.some((p) => p.seconds >= opts.longPause)) r.flags.push('long_pause');
    if (r.clipped_samples > 0) r.flags.push('clipping');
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
