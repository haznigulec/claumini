#!/usr/bin/env node
// Start Claude Code on one task with nobody watching, inside limits, and print one JSON result.
//
//   node run_claude.mjs --cwd ../wt/fix-42 --allow Edit --allow "Bash(npm test *)" --task-file task.md
//   node run_claude.mjs --cwd ../wt/fix-42 --allow Edit,Write --schema fix-result.schema.json --minutes 45 < task.md
//
// Options:
//   --cwd <folder>       where Claude works (required): a git worktree made for this task, not the user's own checkout
//   --allow <rules>      what Claude may do, repeatable or comma-separated: Edit, Write, "Bash(npm test *)", ...
//                        Anything else that needs approval is refused, because nobody is there to give it. Reading
//                        the working folder needs no rule; a bare Read (or Edit, Write) rule reaches other folders too.
//   --task-file <path>   the task; without it, the task is read from standard input
//   --schema <path|name> a JSON Schema for the final answer; Claude Code checks it, and it comes back as "structured".
//                        A name such as fix-result finds the schema bundled in ../schemas from any folder.
//   --minutes <n>        wall-clock limit (default 30): Claude is then asked to stop, and stopped for good soon after
//   --max-turns <n>      limit on agentic turns (default 50)
//   --model <id>         a model for this run
//   --use-api-key        keep the variables that bill an API key or a cloud account instead of your plan:
//                        ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_PROFILE, ANTHROPIC_FEDERATION_RULE_ID,
//                        ANTHROPIC_ORGANIZATION_ID, CLAUDE_CODE_USE_BEDROCK, CLAUDE_CODE_USE_VERTEX,
//                        CLAUDE_CODE_USE_FOUNDRY, CLAUDE_CODE_USE_ANTHROPIC_AWS, CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD,
//                        CLAUDE_CODE_USE_MANTLE and CLAUDE_CODE_USE_GATEWAY. By default they are removed: with -p they
//                        win over the plan login. A provider set in Claude Code's settings files still applies
//                        (doctor.mjs says so).
//   --quiet              do not print progress on stderr
//   -h, --help           print this help
//   -- <args>            anything after -- goes to claude as it is (for example --settings '{"disableAllHooks":true}')
//
// Claude runs with -p, --permission-mode dontAsk, --output-format stream-json --verbose, and a short note that nobody is
// watching. Its progress (text and tool calls) is printed on stderr as it arrives. Claude Code's Bash tool waits 2
// minutes for a command unless the call asks for more, up to BASH_MAX_TIMEOUT_MS: unless that is set, it is set to 30
// minutes, and the note tells Claude to ask for that much for a long command (such as ask_gemini.mjs). Set
// CLAUDE_CONFIG_DIR to the automation's own settings folder if it signs in to a separate account
// (references/unattended.md), and CLAUDE to the program if `claude` is not on PATH (a .js/.mjs path is run with Node;
// the tests use this for a fake claude). Stopping this script (Ctrl+C, SIGTERM) stops Claude and what it started.
// Before leaving a run alone, contain it as references/unattended.md shows: a container, or Claude Code's sandbox
// and its write block in a settings file passed after --.
//
// Prints one JSON line on stdout whenever Claude produced a result, whatever the exit code:
//   {"ok": true, "subtype": "success", "result": "<final text>", "structured": {...} | null, "turns": 12,
//    "session_id": "...", "denied": ["Bash: git push"], "api_key_source": "none"}
// "denied" lists the calls that were refused (widen --allow if they were needed). "rate_limit" is added when the plan's
// limit is close or reached. "session_id" lets a person look at the run later with `claude --resume <id>`, started from
// the same folder with the same CLAUDE_CONFIG_DIR.
// Exit codes: 0 ok, 1 failed or stopped early (for example at --max-turns), 2 bad arguments, 3 claude missing or not
// signed in, 4 usage limit reached, 5 timed out, 129, 130 or 143 when this script was stopped by a signal.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const CLAUDE = process.env.CLAUDE || 'claude';
const EXIT = { ok: 0, failed: 1, usage: 2, signIn: 3, limit: 4, timeout: 5 };
const USAGE = 'usage: node run_claude.mjs --cwd <folder> [--allow <rules>]... [--task-file <path>] [--schema <path|name>] '
  + '[--minutes <n>] [--max-turns <n>] [--model <id>] [--use-api-key] [--quiet] [-- <claude args>]';
const note = (maxMs) => 'You are running unattended: nobody will answer questions or approve anything while you work. '
  + 'Only the tools and commands on your allow list run; anything else is refused, so do not try a refused action another way. '
  + 'Run each shell command plainly, one per call: no VAR=value prefixes, no $(...), no chains with && or ;. '
  + `A command that can take minutes, such as a Gemini check with ask_gemini.mjs, needs a timeout on its Bash call (up to ${maxMs} ms): `
  + 'without one, the Bash tool stops waiting for it after 2 minutes. '
  + 'When you are done or blocked, end with a short summary: what you changed, how you checked it, and what is left.';
const SIGN_IN = /not logged in|please run \/login|failed to authenticate|invalid api key|oauth token (?:expired|revoked)/i;
// With -p, each of these makes Claude Code use something other than the plan login (the two federation variables count
// only together), and what Claude does is then billed on the API or a cloud account.
const PAID_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_ORGANIZATION_ID', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_GATEWAY'];
// Also any newer CLAUDE_CODE_USE_ANTHROPIC_* switch. Names are compared without regard to case, as Windows does.
const isPaid = (name) => PAID_ENV.includes(name.toUpperCase()) || /^CLAUDE_CODE_USE_ANTHROPIC_\w+$/i.test(name);
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
const LIMIT = /usage limit|hit your (?:usage )?limit|5-hour limit|weekly limit|credit balance (?:is )?too low/i;

// --help prints the comment at the top of this file, so the help and the file's own notes never disagree.
function helpText() {
  const lines = [];
  for (const line of readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1)) {
    if (!line.startsWith('//')) break;
    lines.push(line.replace(/^\/\/ ?/, ''));
  }
  return lines.join('\n');
}

// A schema path that does not exist from here is also looked up, by its file name, in the schemas folder next to this
// script. So `--schema fix-result` and the skill's own `schemas/...` paths work from any folder.
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
function findSchema(value) {
  if (isFile(value)) return value;
  const bundled = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'schemas');
  const name = path.basename(value);
  for (const candidate of [name, `${name}.schema.json`, `${name}.json`]) {
    const file = path.join(bundled, candidate);
    if (isFile(file)) return file;
  }
  return value; // reported as not found
}

class Stop extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// --- Starting claude --------------------------------------------------------------------------------------------------
// On Windows, claude.exe is started directly when it can be found: through cmd.exe, %VAR% and quotes in arguments get
// mangled, and stopping cmd.exe would leave Claude running. npm installs put claude.exe under node_modules next to
// claude.cmd. Only when there is no .exe at all does it go through cmd.exe, quoted the way cross-spawn does
// (qntm.org/cmd), with metacharacters escaped twice because the .cmd file reads its arguments a second time.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
const cmdArg = (arg) => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`
  .replace(CMD_META, '^$1').replace(CMD_META, '^$1');

// A program named without a folder is found on PATH alone, in its whole folders: Node and cmd.exe would look in the
// current folder first (the project), where a planted claude.exe would win. One that is not found is not started.
function findOnWindowsPath(cmd) {
  const exts = path.extname(cmd) ? [''] : ['.exe', '.com', '.cmd', '.bat'];
  const dirs = /[\\/]/.test(cmd) ? [''] : (process.env.PATH || '').split(';').map((d) => d.replace(/"/g, '').trim()).filter((d) => d && path.isAbsolute(d));
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.resolve(dir, cmd + ext);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

// cmd.exe by its whole path, told not to look in the current folder (the project) for the programs it starts: an npm
// claude.cmd starts node by its bare name, and cmd.exe would otherwise look for it there first.
const CMD = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
function command(cmd, args) {
  if (/\.[cm]?js$/i.test(cmd)) return { file: process.execPath, args: [cmd, ...args] };
  if (process.platform !== 'win32') return { file: cmd, args };
  const found = findOnWindowsPath(cmd);
  if (!found) return { file: null, args };
  if (/\.(exe|com)$/i.test(found)) return { file: found, args };
  const exe = path.join(path.dirname(found), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  if (existsSync(exe)) return { file: exe, args };
  const line = [found.replace(CMD_META, '^$1'), ...args.map(cmdArg)].join(' ');
  return { file: CMD, args: ['/d', '/s', '/c', `"${line}"`], verbatim: true, env: { NoDefaultCurrentDirectoryInExePath: '1' } };
}

// Ask Claude to stop: SIGINT lets it end the turn and still report a result (SIGTERM would record none). Whatever is
// still running after the grace period is killed. Windows has no gentle signal for this, so the whole tree ends at once.
const TASKKILL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
function halt(child, graceMs) {
  if (process.platform === 'win32') {
    spawn(TASKKILL, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
    return;
  }
  child.kill('SIGINT');
  setTimeout(() => child.kill('SIGKILL'), graceMs).unref();
}

// --- Reading the event stream -----------------------------------------------------------------------------------------
function describe(name, input) {
  const i = input || {};
  const detail = i.command || i.file_path || i.path || i.pattern || i.url || '';
  return `${name}${detail ? `: ${String(detail).split('\n')[0].slice(0, 160)}` : ''}`;
}

function progress(event) {
  if (event.type !== 'assistant' || !event.message || !Array.isArray(event.message.content)) return;
  for (const block of event.message.content) {
    if (block.type === 'text' && block.text && block.text.trim()) process.stderr.write(`${block.text.trim()}\n`);
    if (block.type === 'tool_use') process.stderr.write(`-> ${describe(block.name, block.input)}\n`);
  }
}

// --- Main -------------------------------------------------------------------------------------------------------------
async function main() {
  const argv = process.argv.slice(2);
  const cut = argv.indexOf('--');
  let o;
  try {
    o = parseArgs({
      args: cut < 0 ? argv : argv.slice(0, cut), strict: true, allowPositionals: false,
      options: {
        cwd: { type: 'string' }, allow: { type: 'string', multiple: true }, 'task-file': { type: 'string' },
        schema: { type: 'string' }, minutes: { type: 'string' }, 'max-turns': { type: 'string' }, model: { type: 'string' },
        'use-api-key': { type: 'boolean' }, quiet: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    }).values;
  } catch (e) { throw new Stop(EXIT.usage, `${e.message}\n${USAGE}`); }
  if (o.help) { process.stdout.write(`${helpText()}\n`); return EXIT.ok; }
  const extra = cut < 0 ? [] : argv.slice(cut + 1);

  if (!o.cwd || !existsSync(o.cwd) || !statSync(o.cwd).isDirectory()) {
    throw new Stop(EXIT.usage, `--cwd must name an existing folder (a worktree made for this task)\n${USAGE}`);
  }
  const minutes = Number(o.minutes ?? 30), maxTurns = Number(o['max-turns'] ?? 50);
  if (!(minutes > 0)) throw new Stop(EXIT.usage, '--minutes must be a positive number');
  if (!(Number.isInteger(maxTurns) && maxTurns > 0)) throw new Stop(EXIT.usage, '--max-turns must be a positive whole number');
  let schema = null;
  if (o.schema) {
    const file = findSchema(o.schema);
    if (!isFile(file)) throw new Stop(EXIT.usage, `schema not found: ${o.schema}`);
    try { schema = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Stop(EXIT.usage, `schema is not valid JSON: ${file}: ${e.message}`); }
  }
  let task;
  if (o['task-file']) {
    if (!existsSync(o['task-file'])) throw new Stop(EXIT.usage, `task file not found: ${o['task-file']}`);
    task = readFileSync(o['task-file'], 'utf8');
  } else if (process.stdin.isTTY) {
    throw new Stop(EXIT.usage, `give the task with --task-file or pipe it in\n${USAGE}`);
  } else {
    task = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) task += chunk;
  }
  if (!task.trim()) throw new Stop(EXIT.usage, 'the task is empty');

  // One --allowedTools value, rules joined by commas: several separate values can stop newer versions from starting.
  const env = { ...process.env };
  if (!o['use-api-key']) for (const name of Object.keys(env)) if (isPaid(name)) delete env[name];
  if (!env.BASH_MAX_TIMEOUT_MS) env.BASH_MAX_TIMEOUT_MS = '1800000';
  const rules = (o.allow || []).flatMap((a) => a.split(/,(?![^(]*\))/)).map((r) => r.trim()).filter(Boolean);
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk',
    '--max-turns', String(maxTurns), '--append-system-prompt', note(env.BASH_MAX_TIMEOUT_MS)];
  if (rules.length) args.push('--allowedTools', rules.join(','));
  if (schema) args.push('--json-schema', JSON.stringify(schema));
  if (o.model) args.push('--model', o.model);
  args.push(...extra);

  const missing = 'claude was not found. Install Claude Code, or set CLAUDE to its full path.';
  const run = command(CLAUDE, args);
  if (!run.file) throw new Stop(EXIT.signIn, missing);
  const child = spawn(run.file, run.args, {
    cwd: path.resolve(o.cwd), env: { ...env, ...run.env }, windowsHide: true, windowsVerbatimArguments: Boolean(run.verbatim),
  });

  // When this script is told to stop, Claude stops too. SIGTERM makes Claude Code end its turn, stop the commands it
  // started and exit; if it is still there 10 seconds later, or a second signal comes, it is ended outright.
  let stoppedBy = null;
  const onSignal = (signal) => {
    if (process.platform === 'win32') {
      spawn(TASKKILL, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
    } else if (!stoppedBy) {
      child.kill('SIGTERM');
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 10000).unref();
    } else {
      child.kill('SIGKILL');
    }
    stoppedBy = stoppedBy || signal;
  };
  for (const signal of Object.keys(SIGNALS)) process.on(signal, onSignal);

  let buffer = '', err = '', result = null, init = null, rateLimit = null, timedOut = false;
  const onLine = (line) => {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type === 'result') result = event;
    else if (event.type === 'system' && event.subtype === 'init') init = event;
    else if (event.type === 'rate_limit_event' && event.rate_limit_info) rateLimit = event.rate_limit_info;
    else if (!o.quiet) progress(event);
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buffer += d;
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      onLine(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
  });
  child.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
  child.stdin.on('error', () => {});
  child.stdin.end(task);

  const ms = minutes * 60000;
  const timer = setTimeout(() => { timedOut = true; halt(child, Math.min(30000, Math.max(1000, ms / 10))); }, ms);
  const outcome = await new Promise((resolve) => {
    child.on('error', (e) => resolve({ spawnError: e }));
    child.on('close', (code) => resolve({ code }));
    // Something Claude started may keep the output open after Claude itself has exited; do not wait for it forever.
    child.on('exit', (code) => setTimeout(() => resolve({ code }), 3000).unref());
  });
  clearTimeout(timer);
  for (const signal of Object.keys(SIGNALS)) process.off(signal, onSignal);
  onLine(buffer);
  child.stdout.destroy();
  child.stderr.destroy();

  if (outcome.spawnError) {
    if (outcome.spawnError.code === 'ENOENT') throw new Stop(EXIT.signIn, missing);
    throw new Stop(EXIT.failed, `could not start claude: ${outcome.spawnError.message}`);
  }
  // cmd.exe says so in the system's language; its exit code 9009 is the same everywhere.
  if (!result && (outcome.code === 9009 || /is not recognized as an internal or external command/i.test(err))) throw new Stop(EXIT.signIn, missing);

  const structured = result ? result.structured_output ?? null : null;
  if (result) {
    const ok = !timedOut && result.subtype === 'success' && result.is_error !== true && (!schema || structured !== null);
    const report = {
      ok, subtype: result.subtype ?? null, result: result.result ?? null, structured, turns: result.num_turns ?? null,
      session_id: result.session_id ?? null,
      denied: (result.permission_denials || []).map((d) => describe(d.tool_name, d.tool_input)),
      api_key_source: init ? init.apiKeySource ?? null : null,
    };
    if (rateLimit && rateLimit.status && rateLimit.status !== 'allowed') report.rate_limit = rateLimit;
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (init && init.apiKeySource && init.apiKeySource !== 'none' && !o['use-api-key']) {
      process.stderr.write(`note: Claude did not use the plan login (apiKeySource: ${init.apiKeySource}). `
        + 'If that is not what you meant, look for ANTHROPIC_* variables or an apiKeyHelper in its settings.\n');
    }
    if (ok && !stoppedBy) return EXIT.ok;
  }

  if (stoppedBy) throw new Stop(SIGNALS[stoppedBy], `stopped by ${stoppedBy}; Claude was stopped too. The work so far is in the folder.`);
  if (timedOut) throw new Stop(EXIT.timeout, `the run did not finish within ${minutes} minutes and was stopped.`);
  if (result && result.subtype === 'error_max_turns') {
    throw new Stop(EXIT.failed, 'stopped at --max-turns before finishing; the work so far is in the folder.');
  }
  if (schema && result && (result.subtype === 'error_max_structured_output_retries' || (result.subtype === 'success' && structured === null))) {
    throw new Stop(EXIT.failed, 'Claude finished without the structured answer the schema asks for.');
  }
  const said = [result && result.result, ...(result && Array.isArray(result.errors) ? result.errors : []), err]
    .filter((s) => typeof s === 'string').join('\n');
  if (SIGN_IN.test(said)) {
    throw new Stop(EXIT.signIn, 'Claude is not signed in. Run `claude auth login` yourself (with the same CLAUDE_CONFIG_DIR, if you use one).');
  }
  if ((rateLimit && rateLimit.status === 'rejected') || LIMIT.test(said)) {
    const r = rateLimit && Number(rateLimit.resetsAt);
    const at = r ? ` It resets at ${new Date(r < 1e12 ? r * 1000 : r).toISOString()}.` : '';
    throw new Stop(EXIT.limit, `the plan's usage limit was reached; start no more runs until it resets.${at}`);
  }
  if (!result) throw new Stop(EXIT.failed, `claude ended without a result (exit code ${outcome.code}).\n${err.trim().slice(-800)}`);
  throw new Stop(EXIT.failed, `Claude reported a failure (${result.subtype || 'error'}).${said.trim() ? `\n${said.trim().slice(-800)}` : ''}`);
}

main().then((code) => { process.exitCode = code; }, (e) => {
  process.stderr.write(`${e instanceof Stop ? e.message : (e && e.stack) || e}\n`);
  process.exitCode = e instanceof Stop ? e.code : EXIT.failed;
});
