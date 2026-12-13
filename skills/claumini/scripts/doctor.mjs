#!/usr/bin/env node
// Check that everything Claumini needs is installed and signed in, and say how to fix what is not.
//
//   node doctor.mjs          a readable checklist
//   node doctor.mjs --json   the same, as JSON: {"ready": true, "checks": [{"name", "kind", "required", "ok", "detail", "fix"}]}
//   --stop-on-stdin-close    for a program that keeps standard input open while it wants the checklist (the MCP server):
//                            when the input closes, the checks still running are ended and this script exits (143)
//
// Required: Node.js 18.3+, agy installed and signed in (or, when agy's settings say "modelProvider": "gemini", a
// GEMINI_API_KEY). Optional: Claude Code installed and signed in (needed to start Claude from a script, as
// run_claude.mjs and the examples do), ffmpeg. Notes, which never block: an old agy, a model that is not a Gemini model,
// agy settings and global rules that change how headless runs behave or what they cost, a Claude sign-in about to
// expire, an Anthropic API key that Claude Code would use instead of the plan.
// Exit codes: 0 every required piece is ready, 1 something required is missing, 2 bad arguments.
// It only looks: it installs nothing, signs nothing in and starts no model turn. AGY, CLAUDE and FFMPEG override where
// the three tools are found, as in ask_gemini.mjs, run_claude.mjs and audio_checks.mjs. A stop signal ends the checks
// still running too.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AGY = process.env.AGY || 'agy';
const CLAUDE = process.env.CLAUDE || 'claude';
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const RECOMMENDED_AGY = [1, 5, 29]; // sign-in status, quota, media and streaming fixes
// What run_claude.mjs leaves out of Claude's environment, because with -p each of them makes Claude Code use something
// else than the plan login (the two federation variables count only together).
const PAID_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_ORGANIZATION_ID', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_GATEWAY'];
// Also any newer CLAUDE_CODE_USE_ANTHROPIC_* switch. Names are compared without regard to case, as Windows does.
const isPaid = (name) => PAID_ENV.includes(name.toUpperCase()) || /^CLAUDE_CODE_USE_ANTHROPIC_\w+$/i.test(name);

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
const unknown = argv.filter((a) => a !== '--json' && a !== '--stop-on-stdin-close');
if (unknown.length) {
  process.stderr.write(`unknown option: ${unknown[0]}\nusage: node doctor.mjs [--json] [--stop-on-stdin-close]\n`);
  process.exit(2);
}
const asJson = argv.includes('--json');

// The checks that are running. On macOS and Linux each has a session of its own (see tool()), which a signal meant for
// this script does not reach; on Windows one started through cmd.exe has agy as a grandchild, which would outlive this
// script. So stopping ends each check with everything it started, first.
const running = new Set();
const TASKKILL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
function endCheck(child) {
  try {
    if (process.platform === 'win32') spawnSync(TASKKILL, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch { /* gone */ }
}
function stopNow(code) {
  for (const child of running) endCheck(child);
  process.exit(code);
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => stopNow(code));
if (argv.includes('--stop-on-stdin-close')) {
  const onClose = () => stopNow(143);
  process.stdin.on('end', onClose);
  process.stdin.on('close', onClose);
  process.stdin.on('error', onClose);
  process.stdin.resume();
  if (typeof process.stdin.unref === 'function') process.stdin.unref();
}

// On Windows a program named without a folder is looked for in the current folder before PATH (by Node, and by cmd.exe),
// so a project's own agy.exe or agy.cmd would win over the real one. There a program is found on PATH alone, in its whole folders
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

// Only for the fixed arguments this file passes: it is no general quoting for cmd.exe.
const winQuote = (arg) => (/^[\w\-.:\\/=@]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`);

// Run a tool and capture its output. It gets no input and, on macOS and Linux, no terminal: so a tool that is not signed
// in reports it instead of waiting for a code to be typed. On Windows, a program that is not an .exe (such as an
// npm-installed claude.cmd) only starts through cmd.exe, by its whole path (see onPath). cmd.exe is started by its whole
// path too, and told not to look in the current folder (the project) for what it starts: an npm .cmd file starts node
// by its bare name, which cmd.exe would otherwise look for there first.
const CMD = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
function tool(cmd, args, env = process.env) {
  const start = (file, argv, shell) => new Promise((resolve) => {
    const child = spawn(file, argv, {
      shell: shell ? CMD : false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
      env: { ...env, NO_COLOR: '1', ...(shell ? { NoDefaultCurrentDirectoryInExePath: '1' } : {}) },
    });
    let text = '';
    if (child.pid) running.add(child);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    const timer = setTimeout(() => endCheck(child), 60000);
    child.on('error', (e) => { clearTimeout(timer); running.delete(child); resolve({ error: e, status: null, text }); });
    child.on('close', (status) => { clearTimeout(timer); running.delete(child); resolve({ status, text }); });
  });
  const finish = (r) => {
    const text = r.text.trim();
    // cmd.exe says a program is missing in the system's language, but always with exit code 9009.
    const missing = (r.error && r.error.code === 'ENOENT') || r.status === 9009 || /is not recognized as an internal or external command/i.test(text);
    return { ok: !r.error && r.status === 0, status: r.status, missing, text, firstLine: text.split(/\r?\n/)[0] || '' };
  };
  if (/\.[cm]?js$/i.test(cmd)) return start(process.execPath, [cmd, ...args], false).then(finish);
  const file = onPath(cmd, ['.com', '.exe', '.bat', '.cmd']);
  if (!file) return Promise.resolve(finish({ error: Object.assign(new Error(`${cmd} was not found on PATH`), { code: 'ENOENT' }), status: null, text: '' }));
  if (process.platform === 'win32' && !/\.(exe|com)$/i.test(file)) return start([file, ...args].map(winQuote).join(' '), [], true).then(finish);
  return start(file, args, false).then(finish);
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

function readJson(file) {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : null; } catch { return null; /* not plain JSON */ }
}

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
      'Run `agy update`: newer versions fix sign-in races, quota retries, media handling and streamed text (older ones can garble it, '
        + 'and before 1.4.11 report an answer cut off at the time limit as complete), and have `agy login --status`.');
  }
  // Settings of the user's own agy apply to every headless run, and decide how it signs in.
  const settings = readJson(path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json')) || {};
  // With this setting, a request that starts with "/" goes to the model as typed: a slash command would cost a turn.
  const slashOff = settings.disableSlashCommands === true;

  let signedIn = false;
  if (settings.modelProvider === 'gemini') {
    // The API-key route: agy keeps no sign-in, has no `agy usage`, and reads the key from GEMINI_API_KEY only.
    signedIn = Boolean(process.env.GEMINI_API_KEY);
    add('Gemini API key for agy', 'required', signedIn,
      signedIn ? 'GEMINI_API_KEY is set (modelProvider: gemini)' : 'modelProvider is "gemini" in agy\'s settings, but GEMINI_API_KEY is not set',
      'Set GEMINI_API_KEY in the environment Claude runs in (agy reads no other variable and no .env file), '
      + 'or remove "modelProvider" from agy\'s settings to use your plan with `agy login`.');
    add('agy runs on a Gemini API key', 'note', false, 'modelProvider: gemini',
      'Requests go to the Gemini API with your key and are billed per use; `agy login` and `agy usage` do not apply. Use a key from a '
      + 'Google Cloud project with billing turned on: on the free tier, Google may use what you send to improve its products, and people may review it.');
  } else if ((v.length === 3 && !older(v, [1, 5, 28])) || !slashOff) {
    let detail;
    if (v.length === 3 && !older(v, [1, 5, 28])) {
      // `agy login --status` exits 0 when signed in (1.5.28+).
      const status = await tool(AGY, ['login', '--status']);
      signedIn = status.ok;
      detail = status.firstLine;
    } else {
      // Older versions answer `agy -p "/usage"` without a model turn.
      const usage = await tool(AGY, ['-p', '/usage', '--output-format', 'json']);
      const env = envelopeOf(usage.text);
      signedIn = usage.ok && !SIGNED_OUT.test(env ? `${env.error || ''}` : usage.text) && (!env || String(env.status || 'SUCCESS').toUpperCase() === 'SUCCESS');
      detail = env && env.response ? String(env.response).split(/\r?\n/).slice(0, 3).join(' | ') : usage.firstLine;
    }
    if (signedIn && !older(v, [1, 5, 22])) {
      const usage = await tool(AGY, ['usage']);
      if (usage.ok && usage.text) detail = usage.text.split(/\r?\n/).filter(Boolean).slice(0, 3).join(' | ');
    }
    agySignIn(signedIn, detail, 'required');
  } else {
    signedIn = true; // cannot tell without spending a turn; ask_gemini.mjs will say so if it is not
    add('agy signed in', 'note', false, 'not checked: this agy has no `agy login --status`, and disableSlashCommands is on',
      'Run `agy update`, then this check again.');
  }
  if (!signedIn) return;

  // Media and images need a Gemini model; agy uses whatever model was last saved in it unless one is named.
  let model = process.env.CLAUMINI_MODEL ? `CLAUMINI_MODEL=${process.env.CLAUMINI_MODEL}` : '';
  if (!model && typeof settings.model === 'string' && settings.model) model = `saved in agy: ${settings.model}`;
  if (!model && !slashOff) {
    const current = await tool(AGY, ['-p', '/model', '--output-format', 'json']);
    const env = envelopeOf(current.text);
    if (current.ok && env && env.response) model = String(env.response).split(/\r?\n/)[0];
  }
  if (model) {
    add('A Gemini model for media', 'note', /gemini/i.test(model), model.slice(0, 200),
      'Media and images need a Gemini model. Pass --model with a gemini-* name from `agy models`, or set CLAUMINI_MODEL.');
  }

  if (settings.toolPermission === 'strict') {
    add('agy permission setting', 'note', false, 'toolPermission: strict',
      'agy then asks before every action, which a headless run cannot answer, so Gemini may be unable to open the files.');
  }
  if (settings.toolPermission === 'always-proceed') {
    add('agy permission setting', 'note', false, 'toolPermission: always-proceed',
      'agy then runs Gemini\'s actions, commands included, without asking, and its sandbox does nothing where the system offers none. '
      + 'ask_gemini.mjs asks Gemini not to run commands and warns on every run, but the default setting is the safe one.');
  }
  if (settings.useG1Credits === true) {
    add('agy AI credits', 'note', false, 'useG1Credits: true',
      'When the plan\'s quota runs out, agy spends AI credits, which cost money. Turn "Use AI Credits" off if you want no usage-based bills.');
  }
  if (slashOff) {
    add('agy slash commands', 'note', false, 'disableSlashCommands: true',
      'Fine for ask_gemini.mjs. This check then skips `-p /model` and `-p /usage`, which would each cost a model turn.');
  }
  // Global rules reach every agy run, these ones too.
  for (const name of ['GEMINI.md', 'AGENTS.md']) {
    const file = path.join(os.homedir(), '.gemini', name);
    let text = '';
    try { text = readFileSync(file, 'utf8').trim(); } catch { /* none */ }
    if (text) {
      add('agy global rules', 'note', false, file,
        'agy follows these rules in every run, ask_gemini.mjs\'s too. If answers come back in an odd shape or language, look there first.');
    }
  }
}

function agySignIn(signedIn, detail, kind) {
  add('agy signed in', kind, signedIn, String(detail || (signedIn ? 'signed in' : 'not signed in')).slice(0, 300),
    'Run `agy login` in a terminal (it opens a browser; over SSH use `agy login --no-browser`) and sign in with the Google account '
    + 'that has your Gemini plan. This is a step for the person, not for Claude.');
}

// Claude Code is optional here: inside Claude Code the skill needs nothing more, and only starting Claude from a script
// (run_claude.mjs, the example panel) needs the command-line program and its sign-in.
async function checkClaude() {
  const needed = ' Needed only to start Claude from a script (run_claude.mjs, the example panel).';
  const installed = await tool(CLAUDE, ['--version']);
  add('Claude Code installed', 'optional', installed.ok, installed.ok ? installed.firstLine : installed.text.slice(0, 300) || 'not found',
    `Install Claude Code (https://claude.com/claude-code) and open a new terminal (or set CLAUDE to its full path).${needed}`);
  if (installed.ok) {
    // Asked the way run_claude.mjs starts Claude: without the variables that would bill an API key or a cloud account.
    const plain = { ...process.env };
    for (const name of Object.keys(plain)) if (isPaid(name)) delete plain[name];
    const status = await tool(CLAUDE, ['auth', 'status', '--json'], plain);
    let info = {};
    try { info = JSON.parse(status.text.slice(status.text.indexOf('{'))); } catch { /* older versions print text */ }
    const where = process.env.CLAUDE_CONFIG_DIR ? ` (settings folder ${process.env.CLAUDE_CONFIG_DIR})` : '';
    const until = info.loginExpiresAt ? `, until ${String(info.loginExpiresAt).slice(0, 10)}` : '';
    add('Claude Code signed in', 'optional', info.loggedIn === true,
      info.loggedIn ? `signed in with ${info.authMethod || 'an account'}${until}${where}` : status.text.slice(0, 300),
      `Run \`claude auth login\`${where ? ' with the same CLAUDE_CONFIG_DIR' : ''} in a terminal and sign in. This is a step for the person, not for Claude.${needed}`);
    // Asked without those variables, another provider can only come from Claude Code's settings (an env block there).
    if (info.authMethod === 'third_party' || (info.apiProvider && info.apiProvider !== 'firstParty')) {
      add('Claude Code uses your plan', 'note', false, `sends its requests to ${info.apiProvider || 'a cloud provider'}`,
        'Claude Code\'s settings switch it to another provider (a CLAUDE_CODE_USE_... variable in an env block), so claude -p '
        + 'runs, run_claude.mjs\'s too, are billed on that cloud account. Remove it from the settings if you want your plan to be used.');
    }
    // A key from the settings: an env block, or an apiKeyHelper command (reported as its source even when a token
    // decides the sign-in method).
    const keySource = info.apiKeySource && info.apiKeySource !== 'none' ? info.apiKeySource : null;
    if (info.authMethod === 'api_key' || info.authMethod === 'api_key_helper' || keySource) {
      add('Claude Code uses your plan', 'note', false, `uses an API key from ${keySource || 'its settings'}`,
        'Its settings give Claude Code an API key (an apiKeyHelper or an env block), so claude -p runs, run_claude.mjs\'s too, are '
        + 'billed on the API. Remove it from the settings if you want your plan to be used.');
    }
    const left = info.loggedIn && info.loginExpiresAt ? Date.parse(info.loginExpiresAt) - Date.now() : NaN;
    if (left < 10 * 86400000) {
      add('Claude Code sign-in not about to expire', 'note', false, `expires ${String(info.loginExpiresAt).slice(0, 10)}`,
        `Run \`claude auth login\`${where ? ' with the same CLAUDE_CONFIG_DIR' : ''} again soon: using Claude does not extend the sign-in.`);
    }
  }
  // With claude -p, a key or a cloud provider in the environment always wins over the plan login, and is billed.
  const keys = Object.keys(process.env).filter((k) => isPaid(k) && process.env[k]);
  add('No Anthropic API key or cloud provider in the environment', 'note', keys.length === 0, keys.length ? `${keys.join(', ')} set` : 'none set',
    'claude -p would use this instead of your plan, billed per use. run_claude.mjs and the example panel leave it out of their runs; '
    + 'remove it from your environment if you start claude -p yourself and want your plan to be used.');
}

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  add('Node.js 18.3 or newer', 'required', major > 18 || (major === 18 && minor >= 3), `Node.js ${process.versions.node}`,
    'Install a current Node.js LTS from https://nodejs.org and open a new terminal.');
  await checkAgy();
  await checkClaude();
  const ffmpeg = await tool(FFMPEG, ['-version']);
  add('ffmpeg (optional)', 'optional', ffmpeg.ok, ffmpeg.ok ? ffmpeg.firstLine : 'not found',
    'Optional: install ffmpeg (or set FFMPEG to its path) to cut long recordings into parts and to run quick audio checks (see references/media-qa.md).');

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
