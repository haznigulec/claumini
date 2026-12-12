#!/usr/bin/env node
// Check that everything Claumini needs is installed and signed in, and say how to fix what is not.
//
//   node doctor.mjs          a readable checklist
//   node doctor.mjs --json   the same, as JSON: {"ready": true, "checks": [{"name", "kind", "required", "ok", "detail", "fix"}]}
//
// Required: Node.js 18.3+, agy installed and signed in. Optional: Claude Code installed and signed in (needed to start
// Claude from a script, as run_claude.mjs and the examples do), ffmpeg. Notes, which never block: an old agy, a model
// that is not a Gemini model, agy settings that change how headless runs behave or what they cost, a Claude sign-in
// about to expire, an Anthropic API key in the environment.
// Exit codes: 0 every required piece is ready, 1 something required is missing, 2 bad arguments.
// It only looks: it installs nothing, signs nothing in and starts no model turn. AGY and CLAUDE override where the two
// tools are found, as in ask_gemini.mjs and run_claude.mjs.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AGY = process.env.AGY || 'agy';
const CLAUDE = process.env.CLAUDE || 'claude';
const RECOMMENDED_AGY = [1, 5, 28]; // sign-in status, quota and media fixes

// --help prints the comment at the top of this file, so the help and the file's own notes never disagree.
function helpText() {
  const lines = [];
  for (const line of readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1)) {
    if (!line.startsWith('//')) break;
    lines.push(line.replace(/^\/\/ ?/, ''));
  }
  return lines.join('\n');
}

const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help')) {
  process.stdout.write(`${helpText()}\n`);
  process.exit(0);
}
const unknown = argv.filter((a) => a !== '--json');
if (unknown.length) {
  process.stderr.write(`unknown option: ${unknown[0]}\nusage: node doctor.mjs [--json]\n`);
  process.exit(2);
}
const asJson = argv.includes('--json');

const winQuote = (arg) => (/^[\w\-.:\\/=@]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`);

// Run a tool and capture its output. It gets no input and, on macOS and Linux, no terminal: so a tool that is not signed
// in reports it instead of waiting for a code to be typed. On Windows, a program that is not an .exe (such as an
// npm-installed claude.cmd) only starts through cmd.exe, which is tried when starting it directly fails.
function tool(cmd, args) {
  const start = (file, argv, shell) => new Promise((resolve) => {
    const child = spawn(file, argv, {
      shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', env: { ...process.env, NO_COLOR: '1' },
    });
    let text = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    const timer = setTimeout(() => {
      try { if (process.platform === 'win32') child.kill(); else process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    }, 60000);
    child.on('error', (e) => { clearTimeout(timer); resolve({ error: e, status: null, text }); });
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, text }); });
  });
  const finish = (r) => {
    const text = r.text.trim();
    const missing = (r.error && r.error.code === 'ENOENT') || /is not recognized as an internal or external command/i.test(text);
    return { ok: !r.error && r.status === 0, status: r.status, missing, text, firstLine: text.split(/\r?\n/)[0] || '' };
  };
  if (/\.[cm]?js$/i.test(cmd)) return start(process.execPath, [cmd, ...args], false).then(finish);
  return start(cmd, args, false).then((r) => {
    if (process.platform === 'win32' && r.error && r.error.code === 'ENOENT' && !/\.(exe|com)$/i.test(cmd)) {
      return start([cmd, ...args].map(winQuote).join(' '), [], true);
    }
    return r;
  }).then(finish);
}

const version = (text) => (String(text).match(/(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
const older = (v, than) => v.length === 3 && (v[0] - than[0] || v[1] - than[1] || v[2] - than[2]) < 0;
function envelopeOf(text) {
  const line = String(text).split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
  try { return line ? JSON.parse(line) : null; } catch { return null; }
}

const checks = [];
// kind: 'required' must be ok; 'optional' is nice to have; 'note' is something to know about, not a blocker.
const add = (name, kind, ok, detail, fix) => checks.push({ name, kind, required: kind === 'required', ok, detail, fix: ok ? undefined : fix });
const SIGNED_OUT = /not (?:signed|logged) in|authentication required|agy login|unauthenticated|sign in/i;

async function checkAgy() {
  const installed = await tool(AGY, ['--version']);
  add('Antigravity CLI (agy) installed', 'required', installed.ok, installed.ok ? installed.firstLine : installed.text.slice(0, 300) || 'not found',
    installed.missing
      ? 'Install it (macOS/Linux: curl -fsSL https://antigravity.google/cli/install.sh | bash; Windows PowerShell: '
        + 'irm https://antigravity.google/cli/install.ps1 | iex), then open a new terminal (or set AGY to its full path).'
      : 'agy is installed but did not start; run `agy --version` in a terminal to see why.');
  if (!installed.ok) return;
  const v = version(installed.text);
  if (older(v, RECOMMENDED_AGY)) {
    add(`agy ${RECOMMENDED_AGY.join('.')} or newer`, 'note', false, `agy ${v.join('.')}`,
      'Run `agy update`: newer versions fix sign-in races, quota retries and media handling, and have `agy login --status`.');
  }

  // `agy login --status` exits 0 when signed in (1.5.28+). Older versions answer `agy -p "/usage"` without a model turn.
  let signedIn;
  let detail;
  if (v.length === 3 && !older(v, [1, 5, 28])) {
    const status = await tool(AGY, ['login', '--status']);
    signedIn = status.ok;
    detail = status.firstLine;
  } else {
    const usage = await tool(AGY, ['-p', '/usage', '--output-format', 'json']);
    const env = envelopeOf(usage.text);
    signedIn = usage.ok && !SIGNED_OUT.test(env ? `${env.error || ''}` : usage.text) && (!env || String(env.status || 'SUCCESS').toUpperCase() === 'SUCCESS');
    detail = env && env.response ? String(env.response).split(/\r?\n/).slice(0, 3).join(' | ') : usage.firstLine;
  }
  if (signedIn && !older(v, [1, 5, 22])) {
    const usage = await tool(AGY, ['usage']);
    if (usage.ok && usage.text) detail = usage.text.split(/\r?\n/).filter(Boolean).slice(0, 3).join(' | ');
  }
  add('agy signed in', 'required', signedIn, String(detail || (signedIn ? 'signed in' : 'not signed in')).slice(0, 300),
    'Run `agy login` in a terminal (it opens a browser; over SSH use `agy login --no-browser`) and sign in with the Google account '
    + 'that has your Gemini plan. This is a step for the person, not for Claude.');
  if (!signedIn) return;

  // Media and images need a Gemini model; agy uses whatever model was last saved in it unless one is named.
  let model = process.env.CLAUMINI_MODEL ? `CLAUMINI_MODEL=${process.env.CLAUMINI_MODEL}` : '';
  if (!model) {
    const current = await tool(AGY, ['-p', '/model', '--output-format', 'json']);
    const env = envelopeOf(current.text);
    if (current.ok && env && env.response) model = String(env.response).split(/\r?\n/)[0];
  }
  if (model) {
    add('A Gemini model for media', 'note', /gemini/i.test(model), model.slice(0, 200),
      'Media and images need a Gemini model. Pass --model with a gemini-* name from `agy models`, or set CLAUMINI_MODEL.');
  }

  // Settings of the user's own agy apply to every headless run.
  const settingsFile = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
  let settings = null;
  try { settings = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : null; } catch { /* not plain JSON */ }
  if (settings) {
    if (settings.toolPermission === 'strict') {
      add('agy permission setting', 'note', false, 'toolPermission: strict',
        'agy then asks before every action, which a headless run cannot answer, so Gemini may be unable to open the files.');
    }
    if (settings.toolPermission === 'always-proceed') {
      add('agy permission setting', 'note', false, 'toolPermission: always-proceed',
        'agy then runs commands without asking. ask_gemini.mjs keeps each run in a temporary folder with a sandbox, but the default setting is safer.');
    }
    if (settings.useG1Credits === true) {
      add('agy AI credits', 'note', false, 'useG1Credits: true',
        'When the plan\'s quota runs out, agy spends AI credits, which cost money. Turn "Use AI Credits" off if you want no usage-based bills.');
    }
    if (settings.modelProvider === 'gemini') {
      add('agy model provider', 'note', false, 'modelProvider: gemini',
        'agy uses a Gemini API key, billed per use, instead of your plan. That is fine if it is what you want.');
    }
  }
}

// Claude Code is optional here: inside Claude Code the skill needs nothing more, and only starting Claude from a script
// (run_claude.mjs, the example panel) needs the command-line program and its sign-in.
async function checkClaude() {
  const needed = ' Needed only to start Claude from a script (run_claude.mjs, the example panel).';
  const installed = await tool(CLAUDE, ['--version']);
  add('Claude Code installed', 'optional', installed.ok, installed.ok ? installed.firstLine : installed.text.slice(0, 300) || 'not found',
    `Install Claude Code (https://claude.com/claude-code) and open a new terminal (or set CLAUDE to its full path).${needed}`);
  if (installed.ok) {
    const status = await tool(CLAUDE, ['auth', 'status', '--json']);
    let info = {};
    try { info = JSON.parse(status.text.slice(status.text.indexOf('{'))); } catch { /* older versions print text */ }
    const where = process.env.CLAUDE_CONFIG_DIR ? ` (settings folder ${process.env.CLAUDE_CONFIG_DIR})` : '';
    const until = info.loginExpiresAt ? `, until ${String(info.loginExpiresAt).slice(0, 10)}` : '';
    add('Claude Code signed in', 'optional', info.loggedIn === true,
      info.loggedIn ? `signed in with ${info.authMethod || 'an account'}${until}${where}` : status.text.slice(0, 300),
      `Run \`claude auth login\`${where ? ' with the same CLAUDE_CONFIG_DIR' : ''} in a terminal and sign in. This is a step for the person, not for Claude.${needed}`);
    const left = info.loggedIn && info.loginExpiresAt ? Date.parse(info.loginExpiresAt) - Date.now() : NaN;
    if (left < 10 * 86400000) {
      add('Claude Code sign-in not about to expire', 'note', false, `expires ${String(info.loginExpiresAt).slice(0, 10)}`,
        `Run \`claude auth login\`${where ? ' with the same CLAUDE_CONFIG_DIR' : ''} again soon: using Claude does not extend the sign-in.`);
    }
  }
  // With claude -p, a key in the environment always wins over the plan login, and its use is billed on the API.
  const keys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].filter((k) => process.env[k]);
  add('No Anthropic API key in the environment', 'note', keys.length === 0, keys.length ? `${keys.join(' and ')} set` : 'none set',
    'claude -p would use this key, billed on the API, instead of your plan. run_claude.mjs and the example panel leave it out of their runs; '
    + 'remove it from your environment if you start claude -p yourself and want your plan to be used.');
}

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  add('Node.js 18.3 or newer', 'required', major > 18 || (major === 18 && minor >= 3), `Node.js ${process.versions.node}`,
    'Install a current Node.js LTS from https://nodejs.org and open a new terminal.');
  await checkAgy();
  await checkClaude();
  const ffmpeg = await tool('ffmpeg', ['-version']);
  add('ffmpeg (optional)', 'optional', ffmpeg.ok, ffmpeg.ok ? ffmpeg.firstLine : 'not found',
    'Optional: install ffmpeg to cut long recordings into parts and to run quick audio checks (see references/media-qa.md).');

  const ready = checks.every((c) => c.ok || !c.required);
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ready, checks }, null, 2)}\n`);
  } else {
    const lines = ['Claumini setup check'];
    for (const c of checks) {
      const mark = c.ok ? '[ok]' : { required: '[fix]', optional: '[optional]', note: '[note]' }[c.kind];
      lines.push(`  ${mark.padEnd(10)} ${c.name}: ${c.detail}`);
      if (c.fix) lines.push(`             ${c.fix}`);
    }
    lines.push(ready ? 'Ready.' : 'Not ready yet: fix the [fix] lines above, then run this check again.');
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  process.exitCode = ready ? 0 : 1;
}

main();
