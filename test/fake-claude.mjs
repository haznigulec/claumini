#!/usr/bin/env node
// Stands in for `claude -p` in the tests. Records its arguments, working folder, standard input and which billing
// variables reached it in FAKE_CLAUDE_LOG, then answers in the --output-format it was given (text, json, stream-json).
// FAKE_CLAUDE_MODE picks what happens: ok (default), denied, max-turns, no-structured, not-signed-in, limit, no-result,
// hang (stops politely on SIGINT, and on SIGTERM ends at once with 143 as Claude Code does), hang-hard (ignores
// SIGINT). FAKE_CLAUDE_ANSWER sets structured_output (JSON); FAKE_CLAUDE_PIDFILE receives its process id.
// `--version` and `auth status` answer as Claude Code does (FAKE_CLAUDE_EXPIRES sets loginExpiresAt; an API key in
// the environment makes it report api_key; FAKE_CLAUDE_HELPER=1, an apiKeyHelper in its settings, api_key_helper, and
// FAKE_CLAUDE_HELPER=beside-token the same next to an auth token in its settings, which makes it report oauth_token with
// the helper as the key's source; a provider switch in the environment, or FAKE_CLAUDE_PROVIDER for one in its
// settings, makes it report third_party).
import { realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isBilled } from './billing.mjs';

const args = process.argv.slice(2);
const mode = process.env.FAKE_CLAUDE_MODE || 'ok';
const format = args.includes('--output-format') ? args[args.indexOf('--output-format') + 1] : 'text';
const TASKS = '1. Fix the cut-off intro (00:12)';
// Written whole or not at all (a new file, then renamed), so a test never reads an empty one.
if (process.env.FAKE_CLAUDE_PIDFILE) {
  writeFileSync(`${process.env.FAKE_CLAUDE_PIDFILE}.tmp`, String(process.pid));
  renameSync(`${process.env.FAKE_CLAUDE_PIDFILE}.tmp`, process.env.FAKE_CLAUDE_PIDFILE);
}

// The commands doctor.mjs uses.
if (args[0] === '--version') {
  console.log('2.1.346 (Claude Code)');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  const helper = process.env.FAKE_CLAUDE_HELPER;
  const key = process.env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY' : helper ? 'apiKeyHelper' : null;
  const method = !helper ? 'api_key' : helper === 'beside-token' ? 'oauth_token' : 'api_key_helper';
  const switches = Object.keys(process.env).filter((name) => isBilled(name) && name.startsWith('CLAUDE_CODE_USE_'));
  const provider = process.env.FAKE_CLAUDE_PROVIDER || (switches.length ? switches[0].slice('CLAUDE_CODE_USE_'.length).toLowerCase() : null);
  const expires = process.env.FAKE_CLAUDE_EXPIRES || '2099-01-01T00:00:00.000Z';
  const info = provider ? { loggedIn: true, authMethod: 'third_party', apiProvider: provider, loginExpiresAt: null }
    : key ? { loggedIn: true, authMethod: method, apiKeySource: key, apiProvider: 'firstParty', loginExpiresAt: null }
      : mode !== 'not-signed-in' ? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', loginExpiresAt: expires }
        : { loggedIn: false, authMethod: 'none' };
  console.log(JSON.stringify(info));
  process.exit(info.loggedIn ? 0 : 1);
}

const line = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const result = (fields) => ({
  type: 'result', subtype: 'success', is_error: false, num_turns: 3, session_id: 'fake-session', total_cost_usd: 0.01,
  permission_denials: [], ...fields,
});

function finish(res, code = 0) {
  if (format === 'text') {
    if (res.is_error) process.stderr.write(`${res.result || res.subtype}\n`);
    else process.stdout.write(`${res.result}\n`);
  } else {
    // Split the last line inside a multi-byte character, as a pipe may deliver it.
    const bytes = Buffer.from(`${JSON.stringify(res)}\n`);
    const cut = bytes.indexOf(Buffer.from('✓')) + 1 || Math.floor(bytes.length / 2);
    process.stdout.write(bytes.subarray(0, cut));
    setTimeout(() => process.stdout.write(bytes.subarray(cut)), 20);
  }
  setTimeout(() => process.exit(code), 60);
}

// A real claude can be told to stop at any moment, even before it has read its task.
if (mode === 'hang') {
  process.on('SIGINT', () => finish(result({ subtype: 'error_during_execution', is_error: true, result: undefined }), 130));
  process.on('SIGTERM', () => process.exit(143));
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  if (process.env.FAKE_CLAUDE_LOG) {
    writeFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({
      args, cwd: realpathSync.native(process.cwd()), input,
      apiKey: 'ANTHROPIC_API_KEY' in process.env, authToken: 'ANTHROPIC_AUTH_TOKEN' in process.env,
      billed: Object.keys(process.env).filter(isBilled).sort(), bashMaxTimeout: process.env.BASH_MAX_TIMEOUT_MS ?? null,
    }));
  }
  if (format === 'stream-json' && !args.includes('--verbose')) {
    process.stderr.write('Error: When using --print, --output-format=stream-json requires --verbose\n');
    process.exit(1);
  }
  if (format === 'stream-json') {
    line({ type: 'system', subtype: 'init', apiKeySource: process.env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY' : 'none', model: 'fake' });
    line({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Running the tests first.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] },
    });
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } });
  }
  const wantsSchema = args.includes('--json-schema');
  const structured = process.env.FAKE_CLAUDE_ANSWER ? JSON.parse(process.env.FAKE_CLAUDE_ANSWER) : { status: 'fixed', summary: 'Fixed it ✓' };
  switch (mode) {
    case 'ok':
      if (format === 'stream-json') line({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } });
      return finish(result({ result: format === 'stream-json' ? 'Done ✓' : TASKS, ...(wantsSchema ? { structured_output: structured } : {}) }));
    case 'denied':
      return finish(result({
        result: 'Done, but I could not push ✓',
        permission_denials: [{ tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'git push origin main' } }],
      }));
    case 'max-turns':
      return finish(result({ subtype: 'error_max_turns', is_error: true, result: undefined, num_turns: 51 }), 1);
    case 'no-structured':
      return finish(result({ result: 'I would rather not ✓' }));
    case 'not-signed-in':
      return finish(result({ is_error: true, result: 'Not logged in · Please run /login ✓', num_turns: 0 }), 1);
    case 'limit':
      line({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1767225600 } });
      return finish(result({ is_error: true, result: "You've hit your usage limit ✓", num_turns: 1 }), 1);
    case 'no-result':
      process.stderr.write('boom\n');
      return setTimeout(() => process.exit(1), 20);
    case 'hang':
      return setInterval(() => {}, 1000);
    case 'hang-hard':
      process.on('SIGINT', () => {});
      return setInterval(() => {}, 1000);
    default:
      process.stderr.write(`unknown FAKE_CLAUDE_MODE ${mode}\n`);
      return process.exit(2);
  }
});
