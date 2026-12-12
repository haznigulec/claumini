#!/usr/bin/env node
// Ask Gemini (through the Antigravity CLI, `agy`) about audio, video or image files, or have it generate an image.
//
//   node ask_gemini.mjs --prompt "What happens in this video?" [--schema answer.schema.json] [--model gemini-4-neon-high] clip.mp4
//   node ask_gemini.mjs --image out.jpg --prompt "An orange cat reading a book at a desk, warm evening light"
//
// Prints one JSON object: { "answer": <structured answer or text>, "tokens": n } or, with --image, { "image": "<path>" }.
// Needs: Node 18+, `agy` signed in (`agy login`). Set AGY to its path if it is not on PATH.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2), opt = {}, files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) opt[args[i].slice(2)] = args[++i];
  else files.push(path.resolve(args[i]));
}
if (!opt.prompt) { console.error('usage: node ask_gemini.mjs --prompt "..." [--schema file] [--model id] [--image out.jpg] [files...]'); process.exit(2); }

function agy(cliArgs, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.env.AGY || 'agy', cliArgs, { cwd, windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.stdin.end();
    child.on('close', (code) => resolve({ code, out, err }));
    child.on('error', (e) => resolve({ code: -1, out, err: String(e) }));
  });
}
// The envelope can follow a log line, so read from the first "{".
const envelope = (out) => JSON.parse(out.slice(out.indexOf('{')));

if (opt.image) {
  // Image generation runs as an agent step; the CLI saves the picture in its own folder, so we copy it out.
  const r = await agy(['-p', `Generate one image: ${opt.prompt}\nDo not run shell commands. When done, reply with the full path of the image file only.`,
    '--output-format', 'json', '--mode', 'accept-edits', '--sandbox', '--print-timeout', '10m', ...(opt.model ? ['--model', opt.model] : [])], process.cwd());
  const text = r.code === 0 ? envelope(r.out).response || '' : '';
  const found = (text.match(/[A-Za-z]:\\[^\s`'"()<>]+\.(?:png|jpe?g|webp)|\/[^\s`'"()<>]+\.(?:png|jpe?g|webp)/i) || [])[0];
  if (!found || !existsSync(found)) { console.error('no image came back:', (text || r.err || r.out).slice(-500)); process.exit(1); }
  copyFileSync(found, path.resolve(opt.image));
  console.log(JSON.stringify({ image: path.resolve(opt.image) }));
  process.exit(0);
}

// shortcut: all files must sit in one folder (the CLI reads them relative to its working folder); copy them together otherwise.
const dir = files.length ? path.dirname(files[0]) : process.cwd();
if (files.some((f) => path.dirname(f) !== dir)) { console.error('put all files in one folder'); process.exit(2); }
// Files first, then the request: with the request first the CLI sometimes ends its turn without reading them.
const prompt = `${files.map((f) => '@' + path.basename(f)).join(' ')} ${opt.prompt}\n\n`
  + 'Open the attached files with your own viewer/listener; do not run shell commands and do not create files. If you are not sure about something, say so instead of guessing.';
const r = await agy(['-p', prompt, '--output-format', 'json', '--mode', 'plan', '--print-timeout', '20m',
  ...(opt.schema ? ['--json-schema', path.resolve(opt.schema)] : []), ...(opt.model ? ['--model', opt.model] : [])], dir);
if (r.code !== 0) { console.error('agy failed:', (r.err || r.out).slice(-800)); process.exit(1); }
const e = envelope(r.out);
const answer = opt.schema ? e.structured_output : e.response;
if (answer == null || answer === '') { console.error('empty answer:', JSON.stringify(e).slice(0, 800)); process.exit(1); }
console.log(JSON.stringify({ answer, tokens: (e.usage && e.usage.total_tokens) || 0 }));
