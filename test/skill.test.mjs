// Checks the skill against the Agent Skills specification (https://agentskills.io/specification), which claude.ai
// uploads and other agents enforce even where Claude Code does not, and checks that the documents point at files and
// headings that exist:
//   node --test test/skill.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BILLED } from './billing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_DIR = path.join(ROOT, 'skills', 'claumini');
const read = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const skill = read(path.join(SKILL_DIR, 'SKILL.md'));
const references = readdirSync(path.join(SKILL_DIR, 'references')).filter((f) => f.endsWith('.md'))
  .map((f) => ({ name: `references/${f}`, file: path.join(SKILL_DIR, 'references', f), text: read(path.join(SKILL_DIR, 'references', f)) }));

// The frontmatter is a few `key: value` lines; that simple form is what every agent's YAML parser reads the same way.
function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(m, 'SKILL.md starts with a --- frontmatter block');
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([a-z-]+): (.*)$/);
    assert.ok(kv, `one "key: value" per line: ${line}`);
    fields[kv[1]] = kv[2];
  }
  return { fields, body: text.slice(m[0].length) };
}

// GitHub's heading anchors: lowercase, punctuation dropped, spaces turned into hyphens. A "# ..." line inside a fenced
// code block is a comment of the code, not a heading.
const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const noFences = (text) => text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '');
const anchors = (text) => new Set(noFences(text).split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, ''))));

test('the frontmatter follows the Agent Skills specification', () => {
  const { fields } = frontmatter(skill);
  const allowed = ['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'];
  for (const key of Object.keys(fields)) assert.ok(allowed.includes(key), `${key} is not a standard key: claude.ai uploads refuse it`);
  assert.match(fields.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(fields.name.length <= 64);
  assert.equal(fields.name, path.basename(SKILL_DIR), 'the name matches the folder');
  assert.ok(fields.description.length >= 1 && fields.description.length <= 1024, `description is ${fields.description.length} characters`);
  assert.doesNotMatch(fields.description, /[<>]/, 'no angle brackets in the description');
  if (fields.compatibility) assert.ok(fields.compatibility.length <= 500);
  for (const [key, value] of Object.entries(fields)) {
    // In a plain YAML value, ": " starts a mapping and " #" a comment, and some first characters mean something else.
    assert.doesNotMatch(value, /: | #/, `${key} must not contain ": " or " #" unless it is quoted`);
    assert.doesNotMatch(value, /^[\s'"&*!|>%@`{[\-?,]/, `${key} must not start with a YAML indicator`);
  }
});

test('SKILL.md stays short enough to load whole', () => {
  const { body } = frontmatter(skill);
  assert.ok(body.split('\n').length < 500, 'the body is under 500 lines');
  assert.ok(skill.split(/\s+/).length < 3500, 'roughly under 5,000 tokens');
});

test('every script, reference and schema the skill mentions exists', () => {
  for (const doc of [{ name: 'SKILL.md', text: skill }, ...references]) {
    for (const [mention] of doc.text.matchAll(/\b(?:scripts|references|schemas)\/[\w.-]+\.(?:mjs|md|json)\b/g)) {
      assert.ok(existsSync(path.join(SKILL_DIR, mention)), `${doc.name} mentions ${mention}, which does not exist`);
    }
  }
});

test('every repository path the README mentions exists', () => {
  const readme = read(path.join(ROOT, 'README.md'));
  for (const [mention] of readme.matchAll(/(?<![\w.-])(?:skills\/claumini|examples|test|\.claude-plugin|assets)\/[\w./-]*[\w-]/g)) {
    assert.ok(existsSync(path.join(ROOT, mention)), `README mentions ${mention}, which does not exist`);
  }
});

test('links to other files lead to a file, and to a heading that exists there', () => {
  const docs = [{ name: 'README.md', file: path.join(ROOT, 'README.md') }, { name: 'SKILL.md', file: path.join(SKILL_DIR, 'SKILL.md') }, ...references];
  let checked = 0;
  for (const doc of docs) {
    const text = read(doc.file);
    // Markdown links and images, and the README's own <img src="...">; not web addresses, not links within the file.
    const targets = [...text.matchAll(/\]\(([^)\s]+)\)/g), ...(doc.name === 'README.md' ? text.matchAll(/<img src="([^"]+)"/g) : [])].map((m) => m[1]);
    for (const target of targets) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
      const [file, anchor] = target.split('#');
      const full = path.resolve(path.dirname(doc.file), decodeURIComponent(file));
      assert.ok(existsSync(full), `${doc.name} links to ${file}, which does not exist`);
      if (anchor) assert.ok(anchors(read(full)).has(anchor), `${doc.name} links to ${target}, but ${file} has no heading for #${anchor}`);
      checked++;
    }
  }
  assert.ok(checked >= 4, 'the README links to its pictures, its license and the references');
});

test('links inside a document point at headings that exist', () => {
  for (const doc of [{ name: 'README.md', text: read(path.join(ROOT, 'README.md')) }, { name: 'SKILL.md', text: skill }, ...references]) {
    const known = anchors(doc.text);
    for (const [, anchor] of doc.text.matchAll(/\]\(#([^)]+)\)/g)) {
      assert.ok(known.has(anchor), `${doc.name} links to #${anchor}, which is not a heading there`);
    }
  }
});

test('long reference files start with a list of contents', () => {
  for (const ref of references) {
    if (ref.text.split('\n').length > 100) {
      assert.match(ref.text.split('\n').slice(0, 15).join('\n'), /^Contents:$/m, `${ref.name} is long and needs a Contents list near the top`);
    }
  }
});

test('the plugin manifests describe this skill', () => {
  const plugin = JSON.parse(read(path.join(ROOT, '.claude-plugin', 'plugin.json')));
  const market = JSON.parse(read(path.join(ROOT, '.claude-plugin', 'marketplace.json')));
  assert.equal(plugin.name, 'claumini');
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/, 'a version, so `claude plugin update` sees new releases');
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, plugin.name, 'the marketplace entry has the plugin\'s name');
  assert.equal(market.plugins[0].source, './');
  assert.equal(market.plugins[0].version, undefined, 'the version lives only in plugin.json');
  assert.ok(existsSync(path.join(ROOT, 'skills', plugin.name, 'SKILL.md')), 'the plugin finds the skill at skills/<name>/SKILL.md');
  assert.match(read(path.join(ROOT, 'README.md')), new RegExp(`/plugin install ${plugin.name} --marketplace haznigulec/claumini`));
});

test('every list of the variables that bill something else is complete', () => {
  // The scripts keep their own copies, so that each one also works when copied alone.
  for (const rel of ['skills/claumini/scripts/run_claude.mjs', 'skills/claumini/scripts/doctor.mjs', 'examples/video-review/server.mjs']) {
    const m = read(path.join(ROOT, rel)).match(/const PAID_ENV = \[([^\]]*)\]/);
    assert.ok(m, `${rel} has a PAID_ENV list`);
    assert.deepEqual([...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]), BILLED, rel);
  }
  const help = read(path.join(SKILL_DIR, 'scripts', 'run_claude.mjs')).split('\nimport ')[0];
  const unattended = read(path.join(SKILL_DIR, 'references', 'unattended.md'));
  const panel = read(path.join(SKILL_DIR, 'references', 'panel.md'));
  for (const name of BILLED) {
    assert.ok(help.includes(name), `run_claude.mjs --help names ${name}`);
    assert.ok(panel.includes(`\`${name}\``), `references/panel.md names ${name}`);
    assert.ok(unattended.includes(`-u ${name} `), `the env -u command in references/unattended.md removes ${name}`);
    assert.ok(new RegExp(`Env:${name}[,\\s]`).test(unattended), `the PowerShell command in references/unattended.md removes ${name}`);
  }
});
