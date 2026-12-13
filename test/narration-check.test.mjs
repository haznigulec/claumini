// Tests for examples/narration-check/check.mjs with a fake agy that "listens" perfectly (or not at all):
//   node --test test/narration-check.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK = path.join(HERE, '../examples/narration-check/check.mjs');
const work = mkdtempSync(path.join(os.tmpdir(), 'claumini-narration-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

const put = (name, content) => { const p = path.join(work, name); writeFileSync(p, content); return p; };
const TEXT = 'The quiet harbor woke slowly under a pale morning sky';
const CONTROL_TEXT = 'Seven brave sailors carried heavy ropes across the wooden deck before sunrise';
const files = {
  text: put('chapter.txt', TEXT),
  take1: put('take 1.mp3', 'AUDIO-take1'),
  take2: put('take 2.mp3', 'AUDIO-take2'),
  control: put('known.wav', 'AUDIO-control'),
  controlText: put('known.txt', CONTROL_TEXT),
};
// What each recording really says: both takes swap "pale" for "gray"; take 2 also drops "slowly" for "softly".
const SPOKEN = {
  'AUDIO-take1': 'The quiet harbor woke slowly under a gray morning sky',
  'AUDIO-take2': 'The quiet harbor woke softly under a gray morning sky',
  'AUDIO-control': CONTROL_TEXT,
};

// A home folder of its own, so the developer's agy settings (a saved model, toolPermission) change nothing here.
const home = path.join(work, 'home');
mkdirSync(home);
const checkEnv = (mode, env) => ({
  ...process.env, AGY: path.join(HERE, 'fake-agy.mjs'), FAKE_AGY_MODE: mode, FAKE_SPOKEN: JSON.stringify(SPOKEN), CLAUMINI_TMP: path.join(work, 'runs'),
  HOME: home, USERPROFILE: home, CLAUMINI_MODEL: '', CLAUMINI_PROGRESS: '', CLAUMINI_START_LIMIT_MINUTES: '', CLAUMINI_AGY_OUTPUT: '', ...env,
});
function check(args, mode = 'narration', env = {}) {
  const r = spawnSync(process.execPath, [CHECK, ...args], { cwd: work, encoding: 'utf8', env: checkEnv(mode, env) });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

test('reports the differences of a recording without a control', () => {
  const r = check(['--text', files.text, files.take1]);
  assert.equal(r.code, 0, r.err);
  const out = r.json();
  assert.equal(out.status, 'problems');
  assert.deepEqual(out.findings.map((f) => [f.heard, f.expected]), [['gray', 'pale']]);
  assert.equal(out.control, undefined);
});

test('trusts the result when the planted mistake is caught (any position, any word)', () => {
  for (let i = 0; i < 6; i++) {
    const r = check(['--text', files.text, '--control', files.control, '--control-text', files.controlText, files.take1]);
    assert.equal(r.code, 0, r.err);
    const out = r.json();
    assert.equal(out.control.caught, true, JSON.stringify(out.control));
    assert.notEqual(out.control.takes[0].says, out.control.takes[0].text_says);
    assert.deepEqual(out.findings.map((f) => f.heard), ['gray'], 'control findings do not leak into the result');
  }
});

test('passes on only the warnings of ask_gemini.mjs, each once, and prints its notes with --help', () => {
  const runs = path.join(work, 'runs-warned');
  const warning = 'warning: other-model does not look like a Gemini model; listening, watching and making images need one.\n';
  const r = check(['--text', files.text, '--model', 'other-model', '--confirm', files.take2, files.take1], 'narration', { CLAUMINI_TMP: runs });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, warning, 'the warning once, though both takes had it');
  // A lock left by a run that is gone: ask_gemini.mjs says that it waits, which is over once the take is checked.
  const lock = path.join(runs, 'agy.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.pid, since: Date.now() - 3600000, most: 1000, until: Date.now() - 1000 }));
  const old = new Date(Date.now() - 3600000);
  utimesSync(lock, old, old);
  const waited = check(['--text', files.text, '--model', 'other-model', files.take1], 'narration', { CLAUMINI_TMP: runs, CLAUMINI_TEST_LOCK_STALL_MS: '1000' });
  assert.equal(waited.code, 0, waited.err);
  assert.equal(waited.err, warning, 'no note about the wait that is over');
  assert.ok(!existsSync(lock), 'the lock that was left was taken over, and removed at the end');
  const help = check(['--help']);
  assert.equal(help.code, 0, help.err);
  assert.match(help.out, /^Narration check: /);
  assert.match(help.out, /^-h, --help/m);
  assert.equal(help.err, '');
});

test('exits 7 when Gemini misses the planted mistake', () => {
  const r = check(['--text', files.text, '--control', files.control, '--control-text', files.controlText, files.take1], 'narration-deaf');
  assert.equal(r.code, 7, r.err);
  assert.equal(r.json().control.caught, false);
  assert.match(r.err, /not reliable/);
});

test('counts what Gemini reports in the control recording besides the planted mistake', () => {
  // The control recording really says "a" for "the" too, so its report has one finding too many. (Mistakes are only
  // planted in words of four or more letters, so this one can never be taken for the planted one.)
  const spoken = { ...SPOKEN, 'AUDIO-control': CONTROL_TEXT.replace(' the ', ' a ') };
  for (let i = 0; i < 6; i++) {
    const r = check(['--text', files.text, '--control', files.control, '--control-text', files.controlText, files.take1], 'narration', { FAKE_SPOKEN: JSON.stringify(spoken) });
    assert.equal(r.code, 0, r.err);
    const out = r.json();
    assert.equal(out.control.caught, true, JSON.stringify(out.control));
    assert.equal(out.control.false_alarms, 1, JSON.stringify(out.control));
    assert.deepEqual(out.control.takes[0].false_alarms.map((f) => [f.heard, f.expected]), [['a', 'the']]);
  }
});

test('plants whole words and recognises them in any script, however Gemini quotes them', () => {
  const cases = [
    // Hindi: the vowel signs are combining marks inside the words.
    { text: 'बहादुर नाविकों रस्सियाँ पहुँचाईं किनारे पहाड़ों' },
    // German written with separate accent marks (NFD): "Ma" + "\u0308" + "dchen" is one word.
    { text: 'Mädchen Bücher Häuser Brücken Gärten Türme Öfen'.normalize('NFD') },
    // Turkish, quoted in lower case: "Irmak" becomes "ırmak", with a dotless i.
    { text: 'Irmak Ilgaz Isparta Ihlamur Işıklı Ilıca', env: { FAKE_QUOTE_LOWER: 'tr' } },
    // Ukrainian, written with the apostrophe letter ʼ and quoted with ’.
    { text: 'пʼять мʼята пʼятниця сімʼя здоровʼя памʼять', env: { FAKE_QUOTE_APOSTROPHE: '\u2019' } },
    // Uzbek, written with the okina ʻ and quoted with a plain apostrophe (every word long enough to be planted has one).
    { text: 'Oʻqituvchi bogʻda toʻgʻri oʻquvchi qoʻshiq oʻzbek', env: { FAKE_QUOTE_APOSTROPHE: "'" } },
    // German, quoted in capitals, where ß becomes SS (every word long enough to be planted has one).
    { text: 'Die Straße große Grüße Füße heißt Spaß weiß', env: { FAKE_QUOTE_UPPER: 'de' } },
    // Parts joined by an apostrophe are one word, never planted or replaced in half.
    { text: "Je vois aujourd'hui l'Europe et Ankara'ya" },
    // Gemini quotes "Windows11" as one token, which neither "Windows" nor anything planted in it would match.
    { text: 'Seven brave Windows11 Ubuntu24 Fedora41 Debian12 sailors yesterday' },
  ];
  for (const { text, env = {} } of cases) {
    const controlText = put('control-words.txt', text);
    const spoken = JSON.stringify({ ...SPOKEN, 'AUDIO-control': text });
    const words = text.split(' ');
    for (let i = 0; i < 4; i++) {
      const r = check(['--text', files.text, '--control', files.control, '--control-text', controlText, files.take1], 'narration', { FAKE_SPOKEN: spoken, ...env });
      assert.equal(r.code, 0, `${text}: ${r.err}`);
      const [take] = r.json().control.takes;
      assert.ok(words.includes(take.says) && words.includes(take.text_says), `${text}: "${take.text_says}" planted for "${take.says}"`);
      assert.equal(take.false_alarms.length, 0, JSON.stringify(take));
    }
  }
});

test('plants words in languages written without spaces, as the system\'s word list splits them', () => {
  const segments = (text) => [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)].filter((s) => s.isWordLike).map((s) => s.segment);
  const cases = [
    '今天天气很好。我们去公园散步吧。', // Chinese
    '今日は天気がいいので、公園を散歩します。', // Japanese: kanji, with grammar in hiragana (は, が, いい, ので, ます)
    'วันนี้อากาศดีมาก เราไปเดินเล่นที่สวน', // Thai, with vowel signs that are not letters
  ];
  for (const text of cases) {
    const controlText = put('control-unspaced.txt', text);
    const spoken = JSON.stringify({ ...SPOKEN, 'AUDIO-control': text });
    const words = segments(text);
    for (let i = 0; i < 4; i++) {
      const r = check(['--text', files.text, '--control', files.control, '--control-text', controlText, files.take1], 'narration', { FAKE_SPOKEN: spoken });
      assert.equal(r.code, 0, `${text}: ${r.err}`);
      const [take] = r.json().control.takes;
      for (const w of [take.says, take.text_says]) {
        assert.ok(words.includes(w), `${text}: "${w}" is one word, not a whole phrase`);
        assert.ok([...w.replace(/\p{M}/gu, '')].length >= 2 && !/^[\p{Script=Hiragana}\u30FC]+$/u.test(w), `${text}: "${w}"`);
      }
      assert.equal(take.caught, true, JSON.stringify(take));
      assert.equal(take.false_alarms.length, 0, JSON.stringify(take));
    }
  }
});

test('catches a planted Latin word between Chinese letters, and changes whole phrases of text in hiragana alone', () => {
  const run = (text, name) => {
    const r = check(['--text', files.text, '--control', files.control, '--control-text', put(name, text), files.take1], 'narration',
      { FAKE_SPOKEN: JSON.stringify({ ...SPOKEN, 'AUDIO-control': text }) });
    assert.equal(r.code, 0, `${text}: ${r.err}`);
    return r.json().control.takes[0];
  };
  // The only words to plant here are the two Latin ones, each with Chinese letters right before and after it, or
  // after the long-vowel mark ー, which belongs to no script of its own.
  for (const [text, latin] of [['用Python写，用Google搜。', ['Google', 'Python']], ['ねーLinuxだよ、ほらーPythonもね。', ['Linux', 'Python']]]) {
    for (let i = 0; i < 3; i++) {
      const take = run(text, 'control-latin.txt');
      assert.deepEqual([take.says, take.text_says].sort(), latin);
      assert.equal(take.caught, true, JSON.stringify(take));
      assert.equal(take.false_alarms.length, 0, JSON.stringify(take));
    }
  }
  // The word list splits hiragana into grammar-sized pieces; the runs of letters between spaces are changed instead.
  const phrases = ['きょうは', 'こうえんで', 'あそびましょう'];
  for (let i = 0; i < 3; i++) {
    const take = run('きょうは いい てんき です。 こうえんで あそびましょう。', 'control-kana.txt');
    assert.ok(phrases.includes(take.says) && phrases.includes(take.text_says), JSON.stringify(take));
    assert.equal(take.caught, true, JSON.stringify(take));
    assert.equal(take.false_alarms.length, 0, JSON.stringify(take));
  }
});

test('plants only words of four letters or more, counting letters, not the marks on them', () => {
  // Only बहादुर has four letters; the others have three, with vowel signs that make them six or seven characters long.
  const controlText = put('short-words.txt', 'नाविकों किनारे पहाड़ों बहादुर');
  const r = check(['--text', files.text, '--control', files.control, '--control-text', controlText, files.take1]);
  assert.equal(r.code, 2, r.err);
  assert.match(r.err, /at least two different words of four or more letters/);
});

test('a finding makes the status "problems", whatever verdict Gemini gave', () => {
  for (const verdict of ['ok', 'could_not_check']) {
    const r = check(['--text', files.text, files.take1], 'narration-says-ok', { FAKE_VERDICT: verdict });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.json().status, 'problems', verdict);
  }
});

test('a stop signal also stops the Gemini run and removes the temporary files', { skip: process.platform === 'win32' && 'Windows has no signals' }, async () => {
  const tmp = path.join(work, 'tmp-signal'), runs = path.join(work, 'runs-signal'), pidFile = path.join(work, 'helper.pid');
  mkdirSync(tmp);
  const child = spawn(process.execPath, [CHECK, '--text', files.text, files.take1], {
    cwd: work, stdio: 'ignore', env: checkEnv('hang', { FAKE_AGY_PIDFILE: pidFile, CLAUMINI_TMP: runs, TMPDIR: tmp }),
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(50);
  assert.ok(existsSync(pidFile), 'agy started');
  assert.equal(readdirSync(tmp).length, 1, 'check.mjs made its temporary folder');
  child.kill('SIGTERM');
  assert.deepEqual(await exited, { code: 143, signal: null });
  assert.deepEqual(readdirSync(tmp), [], 'its temporary folder is gone');
  assert.deepEqual(readdirSync(runs), [], 'the run folder and the lock are gone');
  const helper = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 40 && alive(helper); i++) await sleep(100);
  assert.ok(!alive(helper), 'what agy started is stopped too');
});

test('fails, and prints no result, when ask_gemini.mjs is killed', () => {
  // These agy settings make ask_gemini.mjs print a warning first; the reason it ended must still be given.
  const warned = path.join(work, 'home-warned');
  mkdirSync(path.join(warned, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(path.join(warned, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ toolPermission: 'always-proceed' }));
  const r = check(['--text', files.text, files.take1], 'kill-parent', { HOME: warned, USERPROFILE: warned });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /warning: .*toolPermission/);
  // Windows has no signals: a killed process simply ends with exit code 1.
  assert.match(r.err, process.platform === 'win32' ? /exited with code 1/ : /stopped by SIGKILL/);
  assert.equal(r.out, '');
});

test('passes on why a run failed after Gemini had begun, without pointing to a line it does not print', () => {
  const r = check(['--text', files.text, files.take1], 'stream-schema-timeout', { CLAUMINI_PROGRESS: 'json' });
  assert.equal(r.code, 5, r.err);
  assert.doesNotMatch(r.err, /"progress"/, 'no progress lines around the reason');
  assert.match(r.err, /stopped at its limit[\s\S]*Gemini had begun to answer, unfinished and unchecked: "file1\.wav: at 00:03/);
  assert.doesNotMatch(r.err, /stdout/);
  assert.equal(r.out, '');
});

test('marks findings that a second take confirms', () => {
  const r = check(['--text', files.text, '--control', files.control, '--control-text', files.controlText, '--confirm', files.take2, files.take1]);
  assert.equal(r.code, 0, r.err);
  const out = r.json();
  assert.deepEqual(out.findings.map((f) => [f.heard, f.confirmed]), [['gray', true]]);
  assert.deepEqual(out.second_take_only.map((f) => f.heard), ['softly']);
  assert.equal(out.control.takes.length, 2);
});

test('rejects bad arguments with exit code 2', () => {
  assert.equal(check([files.take1]).code, 2);
  assert.equal(check(['--text', files.text, '--control', files.control, files.take1]).code, 2);
  assert.equal(check(['--text', files.text, path.join(work, 'missing.mp3')]).code, 2);
});
