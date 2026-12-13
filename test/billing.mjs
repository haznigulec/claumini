// The environment variables that make `claude -p` use something other than the plan login: an API key, an API
// organization, or a cloud provider (Claude Code's own CLAUDE_CODE_USE_* switches). The scripts keep their own copies,
// so that each one still works when copied on its own; test/skill.test.mjs checks that every copy, and every document
// that lists them, names all of these.
export const BILLED = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_ORGANIZATION_ID', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_GATEWAY'];
// A provider switch that does not exist yet, but would follow the same pattern.
export const NEWER_SWITCH = 'CLAUDE_CODE_USE_ANTHROPIC_NEXT_CLOUD';
export const isBilled = (name) => BILLED.includes(name) || /^CLAUDE_CODE_USE_ANTHROPIC_\w+$/.test(name);
// All of them set, as a user with several accounts might have them.
export const billedEnv = () => Object.fromEntries([...BILLED, NEWER_SWITCH]
  .map((name) => [name, name.startsWith('CLAUDE_CODE_USE_') ? '1' : `test-${name.toLowerCase()}`]));
