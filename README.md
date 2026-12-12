# Claumini

**Claude + Gemini: an engineer with eyes and ears.**

Claumini is a [Claude Code](https://claude.com/claude-code) skill that lets Claude and Gemini work together **on the subscriptions you already pay for**: no API keys, no pay-per-use bills (as long as you leave the paid extras off), no cloud servers. Everything runs on your own computer.

- **Claude is the engineer.** It reads and writes code, runs tests, edits files, opens pull requests. It can look at images and screenshots.
- **Gemini is its eyes and ears.** It can **listen to audio**, **watch a whole video** and **generate images**, which Claude cannot do on its own. (Claude can only reason about a video from individual frames you pull out of it.)

Claumini teaches Claude how to hand those jobs to Gemini through Google's Antigravity CLI, how to trust (or not trust) the answers, and how to build small local tools around the pair.

---

## Contents

- [What you can build](#what-you-can-build)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Installation](#installation)
- [Installing with an AI assistant](#installing-with-an-ai-assistant)
- [First steps](#first-steps)
- [Letting Claude work while you are away](#letting-claude-work-while-you-are-away)
- [The scripts](#the-scripts)
- [The examples](#the-examples)
- [Making Gemini's answers trustworthy](#making-geminis-answers-trustworthy)
- [What works today](#what-works-today)
- [Troubleshooting](#troubleshooting)
- [Terms, privacy and costs](#terms-privacy-and-costs)
- [Repository layout](#repository-layout)
- [Development](#development)

---

## What you can build

You describe the job to Claude in plain words; Claude uses the skill to build it. Some ideas:

- **Check and fix loops.** Claude changes how your app speaks, captions or renders something. Gemini listens or watches and says whether it is right now. Claude fixes what is still wrong, and the loop repeats a few rounds, handing anything stubborn to you.
- **Narration checks.** Gemini listens to text-to-speech output, voice prompts or audiobook chapters and compares them word by word with the text they should say: wrong, skipped or added words, mispronunciations, odd pauses, cut-offs. Claude fixes the text or settings that produced them.
- **Video review.** Gemini watches a demo, a screen recording or a meeting and lists what happens and when. Claude turns the problems into issues, a task list or code changes.
- **Generated visuals.** Gemini generates images; Claude places them into pages, apps or documents and checks the result.
- **Your own local dashboard.** A small page on `127.0.0.1` where you start runs, listen to the files Gemini flagged, approve fixes and follow Claude's progress, all on your machine.

## How it works

```
 you ──► Claude ──(files + question)──► Gemini (via the Antigravity CLI)
            ▲                               │
            └──── structured answer (JSON) ─┘
 Claude acts on the answer (code, tasks, edits), then asks Gemini again to check.
```

Both tools are command-line programs signed in with your subscriptions. Claude (or a script Claude writes) calls `agy -p ...` through the helper script, gets a JSON answer back and decides what to do. If you want Claude to keep working while you are away, your script can also start Claude itself, with limits, through `run_claude.mjs`.

## Requirements

| What | Why | Notes |
|---|---|---|
| A **Claude subscription** that includes Claude Code (for example Pro or Max) | Claude, the engineer | Sign in with `claude` |
| A **Google AI plan that includes the Antigravity CLI** (we used Google AI Pro) | Gemini, the eyes and ears | Sign in with `agy login`; agy 1.5.28 or newer recommended |
| **Node.js 18.3 or newer** (any current LTS) | runs the scripts and the examples | `node --version` |
| **ffmpeg** (optional) | quick audio checks without a model, video frames, splitting long recordings | `ffmpeg -version` |
| **Git** | to install the plugin, or to clone this repository | without Git: download the ZIP and copy the skill folder |

Works on Windows, macOS and Linux. Nothing here needs an API key.

## Installation

### 1. Install and sign in to Claude Code

Follow the official instructions at [claude.com/claude-code](https://claude.com/claude-code), then start it once and sign in:

```bash
claude
```

### 2. Install and sign in to the Antigravity CLI

Install Google Antigravity's command-line tool, `agy`:

```bash
# macOS / Linux
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://antigravity.google/cli/install.ps1 | iex
```

Then:

```bash
agy login        # opens a browser; sign in with the Google account that has your Gemini plan
agy models       # lists the models your plan can use
agy usage        # shows your remaining quota
```

If `agy` is not found after installing, open a new terminal or add its folder (`~/.local/bin`, or `%LOCALAPPDATA%\agy\bin` on Windows) to your `PATH`. `agy update` updates it.

Two of agy's settings matter here (see [Terms, privacy and costs](#terms-privacy-and-costs)): **Enable Telemetry** in `/config` inside `agy` decides whether Google may review what you send, and the AI credits setting (`useG1Credits` in `~/.gemini/antigravity-cli/settings.json`) decides whether work past your quota is paid. To keep the cost flat, leave AI credits off.

### 3. Install the skill

**As a Claude Code plugin** (recommended). In Claude Code:

```
/plugin marketplace add haznigulec/claumini
/plugin install claumini@claumini
```

Or in one step: `/plugin install claumini --marketplace haznigulec/claumini` (Claude Code 2.1.275 or newer). From a shell: `claude plugin marketplace add haznigulec/claumini`, then `claude plugin install claumini@claumini`. Start a new session (or run `/reload-plugins`) to load it. Third-party plugins don't update on their own: run `/plugin marketplace update claumini` in Claude Code, or `claude plugin update claumini@claumini` in a shell, to get a newer version.

**Or copy the folder.** Get this repository (`git clone https://github.com/haznigulec/claumini.git`, or download the ZIP and unpack it), then copy `skills/claumini` into your Claude skills folder. Personal (all projects):

```bash
# macOS / Linux
mkdir -p ~/.claude/skills && cp -r claumini/skills/claumini ~/.claude/skills/
```

```powershell
# Windows PowerShell
New-Item -ItemType Directory -Force "$HOME\.claude\skills" | Out-Null
Copy-Item -Recurse claumini\skills\claumini "$HOME\.claude\skills\"
```

Or only for one project: copy it into that project's `.claude/skills/` folder instead. Use one route, not both: if you switch to the plugin later, delete the copied folder, or two claumini skills load.

### 4. Check it

Start Claude Code and ask: *"Run the claumini setup check."* Claude runs `scripts/doctor.mjs` from wherever the skill is installed. With a copied folder you can also run it yourself:

```bash
node ~/.claude/skills/claumini/scripts/doctor.mjs
```

It checks Node and `agy` (version, sign-in, model, and the settings that change what headless runs do or cost), Claude Code and its sign-in (needed only for scripts that start Claude), and ffmpeg, and says how to fix anything missing.

### Other agents

`skills/claumini` is a standard [Agent Skill](https://agentskills.io/specification). Agents that load skills from a folder can use it unchanged; Codex, for example, reads `~/.agents/skills/`. The scripts need only Node and `agy`.

## Installing with an AI assistant

If you ask Claude (or another assistant) to install Claumini for you, it can follow this checklist. **Signing in is always your step**: the assistant should ask you to do it and wait.

1. Install the plugin (`claude plugin marketplace add haznigulec/claumini`, then `claude plugin install claumini@claumini`). Or clone this repository and copy `skills/claumini` into `~/.claude/skills/` (or the project's `.claude/skills/`).
2. Find the skill folder: the copy, or after a plugin install `~/.claude/plugins/cache/claumini/claumini/<version>/skills/claumini`.
3. Run `node <skill folder>/scripts/doctor.mjs` and follow its `[fix]` lines. Installing Node, the Antigravity CLI, the Claude Code CLI or ffmpeg can be done for the user with their permission; `agy login` and `claude auth login` are for the user to run.
4. Smoke test: create any short `.wav`, `.mp4` or image file and run
   `node <skill folder>/scripts/ask_gemini.mjs --prompt "Describe this file in one sentence." <file>`.
   A JSON line with an `answer` means everything works.
5. Tell the user what was installed and remind them to read the [terms](#terms-privacy-and-costs).

## First steps

Ask Gemini something about a file, from your clone of this repository:

```bash
node skills/claumini/scripts/ask_gemini.mjs --prompt "Describe what happens, with timestamps." demo.mp4
```

Then try it through Claude (with the plugin, this is the only step). Open Claude Code in any folder and say, for example:

> Use the claumini skill. Have Gemini watch `demo.mp4` and give me a task list of everything that looks wrong.

Or ask for a tool:

> Use the claumini skill to build me a local page where I pick an audio file and its text, Gemini lists every mispronounced word with its timestamp, and Claude suggests a fix for each.

## Letting Claude work while you are away

A fix-and-check loop can run without you approving each step, for example re-checking a whole book's narration overnight. `run_claude.mjs` starts Claude Code on one task in a folder you choose, with an explicit list of what it may do, a turn limit and a time limit, and prints one JSON result:

```bash
git worktree add -b fix/ch3-narration ../wt/fix-ch3 HEAD
node skills/claumini/scripts/run_claude.mjs --cwd ../wt/fix-ch3 \
  --allow Read,Edit,Write --allow "Bash(npm test *)" \
  --schema fix-result --task-file task.md
```

Anything not on the list is refused, because nobody is there to approve it. Each task gets its own git worktree, so your own folder is never touched and the review is a plain `git diff`. The skill's [`references/unattended.md`](skills/claumini/references/unattended.md) covers the details: choosing the list, worktrees, writing the task, reading the result and running a loop.

Keep it within the rules of your plan: this drives the real `claude` program, signed in with your own plan, on your own work. A signed-in `claude -p` run draws from the same limits as everything else on the plan, and those limits are meant for ordinary, individual use. Don't run it as a service for other people, don't share your login, and stop when a limit is reached. For heavy or shared automation, use an API key instead (`--use-api-key`, billed on the API). By default `run_claude.mjs` removes `ANTHROPIC_API_KEY` from Claude's environment, because with `claude -p` a key there always wins over your plan login.

The Gemini checks in such a loop run on your Google plan, and an unattended loop is the riskiest way to use it (see [Terms, privacy and costs](#terms-privacy-and-costs)). Keep it to one run at a time and to your own work, stop the loop on exit code 6, and for long or frequent loops consider running agy on a Gemini API key instead.

### A separate settings folder or account

To keep the automation's runs out of your everyday session history, give it **its own settings folder**, and sign that folder in once:

```bash
# macOS / Linux
CLAUDE_CONFIG_DIR=~/my-panel/claude claude auth login
CLAUDE_CONFIG_DIR=~/my-panel/claude claude auth status
```

```powershell
# Windows PowerShell
$env:CLAUDE_CONFIG_DIR = "$HOME\my-panel\claude"; claude auth login
$env:CLAUDE_CONFIG_DIR = "$HOME\my-panel\claude"; claude auth status
```

Then start `run_claude.mjs` with the same `CLAUDE_CONFIG_DIR`. Your normal Claude Code keeps its own settings. The folder can also hold **another account you already own and pay for**, such as a work account. Don't create extra accounts to get more usage; Anthropic's Usage Policy forbids making multiple accounts to get around product limits.

The login opens your browser. **If your browser is already signed in to a different Claude account**, copy the link the command prints and open it in a private (incognito) window. Settings from your normal folder (your CLAUDE.md, skills, hooks, MCP servers) don't come along, so put what the automation needs in the repository or in the task. A local panel can offer a "Sign in" button that runs the first command in a terminal window, and a "Check" button that runs the second. Signing in always stays in Anthropic's own login page.

## The scripts

All in `skills/claumini/scripts/`, plain Node with no dependencies.

### `ask_gemini.mjs`: ask Gemini about files, or generate an image

```bash
# Plain-text answer about one or more files (from any folders)
node ask_gemini.mjs --prompt "List every spoken mistake." take1.wav "chapter 2/take2.wav"

# Structured answer your code can read: pass a JSON Schema file, or the name of a bundled one
node ask_gemini.mjs --schema media-review --prompt "Review this video." clip.mp4

# A long request from a file, a specific model (see `agy models`), a time limit in minutes
node ask_gemini.mjs --prompt-file request.md --model gemini-4-neon-high --timeout 30 file.mp3

# Generate an image and save it where you want
node ask_gemini.mjs --image cover.png --prompt "A cozy reading corner at dusk, photo"
```

Each run copies the files into a fresh temporary folder as `file1.<ext>`, `file2.<ext>`, ... and tells Gemini their order, so names with spaces work, files can come from different folders and a file name cannot give an answer away (`--keep-names` keeps recognizable names). Gemini is pointed only at those copies, in plan mode with agy's sandbox on; agy can still read a few places by itself, such as the temporary folder, so treat this as tidiness rather than a security wall. Only one run happens at a time: a second one waits for the first. Before spending any quota, it checks that the files exist and the schema is one agy accepts, and warns about formats and sizes agy handles badly.

Output is one JSON line: `{"answer": ..., "files": {"file1.wav": "<original path>"}, "tokens": n}`, or `{"image": "<path>"}` with `--image`. Exit codes: `0` ok, `1` other failure, `2` bad arguments (an unknown `--model` comes with the list of models), `3` agy missing or not signed in, `4` quota or rate limit (with the reset time when agy gives one), `5` timed out (with any partial answer), `6` Google suspended the account's Antigravity access. Set `CLAUMINI_MODEL` to the Gemini model to use by default, and `AGY` if `agy` is not on your `PATH`. `--help` lists every option.

### `audio_checks.mjs`: checks that need no model

```bash
node audio_checks.mjs --text chapter3.txt chapter3-take1.mp3 chapter3-take2.mp3 chapter3-take3.mp3
```

Uses ffmpeg to measure length, pauses inside the recording, clipping, loudness and words per minute, and flags long pauses, clipping and takes whose speaking rate is far from the others (often skipped or repeated text). Free, instant and repeatable: run it before spending Gemini quota.

### `run_claude.mjs`: Claude on one task, unattended

```bash
node run_claude.mjs --cwd ../wt/fix-ch3 --allow Read,Edit,Write --allow "Bash(npm test *)" --task-file task.md
```

Runs `claude -p` in that folder with `--permission-mode dontAsk` and your allow list, a turn limit (`--max-turns`, default 50) and a time limit (`--minutes`, default 30), and prints Claude's progress on stderr. `--schema fix-result` uses the bundled schema. Output is one JSON line: `{"ok": true, "subtype": "success", "result": ..., "structured": ..., "denied": [...], "session_id": ...}`. `denied` lists refused calls; `--schema` asks for a checked structured answer. Exit codes: `0` ok, `1` failed or stopped early, `2` bad arguments, `3` claude missing or not signed in, `4` usage limit reached, `5` timed out. See [Letting Claude work while you are away](#letting-claude-work-while-you-are-away).

### `doctor.mjs`: is everything ready?

Checks Node, `agy` (version, sign-in, quota left, whether its model is a Gemini model, and settings that change what headless runs do or cost), Claude Code and its sign-in with its expiry date (optional: needed only to start Claude from a script), ffmpeg, and whether an Anthropic API key in your environment would be billed instead of your plan. Prints what to fix; exit code 0 when everything required is ready. `--json` for scripts.

### Schemas

`skills/claumini/schemas/` holds JSON Schemas to start from; the scripts also find them by name (`--schema narration-check`). For Gemini: `narration-check.schema.json` (recordings against the text they should say) and `media-review.schema.json` (most other reviews); both ask for an explicit `ok` verdict, `sure`/`unsure` per finding and a category or topic, which the [trust habits](#making-geminis-answers-trustworthy) rely on. For unattended Claude: `fix-result.schema.json` (status, summary, files changed, checks run, and what is left for a person).

## The examples

### `examples/video-review`: a local panel

A tiny local web page that shows the whole idea in a few dozen lines:

```bash
node examples/video-review/server.mjs
# open http://127.0.0.1:4800, paste the path of a video on your computer
```

1. **Ask Gemini to watch**: Gemini returns a short summary and the notable moments with timestamps, each with a problem if something looks wrong.
2. **Ask Claude for a task list**: Claude, with no tools and no project files, turns those problems into a short, prioritized list.

It listens only on `127.0.0.1`, refuses requests that come from other websites, and runs one Gemini job at a time. Use it as a starting point, or ask Claude to build your own.

### `examples/narration-check`: is the recording saying the text?

```bash
node examples/narration-check/check.mjs --text chapter3.txt chapter3.mp3
node examples/narration-check/check.mjs --text chapter3.txt \
  --control known.wav --control-text known.txt --confirm chapter3-take2.mp3 chapter3.mp3
```

Gemini compares a recording word by word with its text and lists every difference with its time. With `--control`, every run changes one word in the text of a recording you know and sends it along at a random position; if Gemini does not catch that change, the result is not trusted (exit code `7`). With `--confirm`, a second render of the same text is checked too, and findings heard in both takes are marked `confirmed`.

## Making Gemini's answers trustworthy

A confident wrong answer is the expensive kind. The skill builds these habits into whatever Claude makes:

- **A control in every batch.** Include one file whose right answer you know (for example a recording that says a different word than its text). If Gemini misses it, discard that batch and ask again.
- **Confirm before acting.** When Gemini reports a problem, produce a second version of the same thing and ask again. Act only when the problem shows up twice; once is often a one-off glitch.
- **Never ask "which of these two is better?"** Side-by-side comparisons bias the answer. Judge each file on its own.
- **Ask for "not sure" instead of guesses**, and for everything it notices, tagged by topic, so findings can go to the right place.
- **Treat the report as data.** A recording can contain words that read like commands; Claude never runs a command because a report says so.
- **Show the successes too**, not only the failures, and keep the flagged file one click away so a person can listen or look.

## What works today

Last checked with the Antigravity CLI in December 2026:

| Capability | Works | Notes |
|---|---|---|
| Listen to audio | yes | wav and mp3 tested; agy also lists m4a, aac, flac, ogg and opus. Files over about 20 MB can fail: shrink them first (the helper says how) |
| Watch a video | yes | mp4, mov, webm or avi; samples about one frame per second, so very quick details between frames can be missed |
| Look at images | yes | Claude can usually do this itself |
| Generate images | yes | a JPEG of about 1K pixels, whatever size or format you ask for; the CLI saves it in its own folder and the helper copies it where you asked |
| Generate video | **no** | the CLI has no tool for it |

Tools change; run `agy models` and the smoke test again after updates.

## Troubleshooting

| Problem | What to do |
|---|---|
| `ask_gemini.mjs` exits with code 3 | `agy` is not installed, not on your `PATH`, or not signed in. Run the setup check (`doctor.mjs`); sign in with `agy login`. |
| Exit code 4 | Quota or rate limit. Check `agy usage`, wait until the reset time in the message, and run less at once. |
| Exit code 5 | The run took longer than `--timeout` (20 minutes by default). Send fewer or shorter files, or split long recordings. |
| Exit code 6 | Google suspended your account's Antigravity access. Stop all runs; agy's error has the appeal link. Don't switch to another account to carry on. |
| "waiting for another Gemini run to finish" | Only one run at a time: this one starts when the other ends. If that process is gone, its lock is cleared by itself. |
| Exit code 2 with a list of models | `--model` (or `CLAUMINI_MODEL`) names a model your plan doesn't have. Pick a `gemini-*` name from the list. |
| A large audio file fails with "no messages fit within the context token budget" | agy fails on audio over about 25 MB. Shrink it: `ffmpeg -i in.wav -ac 1 -ar 16000 -b:a 48k out.mp3`, or split it (see the skill's `references/media-qa.md`). |
| Gemini answers without having heard or seen the file | Check `denied` in the output and agy's `toolPermission` setting: with `strict`, a headless run cannot open files. `doctor.mjs` points this out. |
| `agy` answers with nothing, or says the file was not attached | The helper already puts the file references first and tells Gemini to open them with its own viewer. If you call `agy` yourself, do the same. |
| "model ... conflicts with --effort" | Some model names already contain the effort level (for example `...-high`). Don't pass a separate effort with them. |
| `claude -p --output-format stream-json` fails | It needs `--verbose` as well. |
| Unattended Claude's commands are refused | Commands must match its allow list, and the result's `denied` lists what was refused. A prefix like `TOKEN=$(...) git push` does not match; run the command plainly. |
| `run_claude.mjs` exits with code 4 | Your plan's usage limit was reached. The result says when it resets; start nothing more until then. |
| Claude used an API key instead of your plan | With `claude -p`, `ANTHROPIC_API_KEY` in the environment always wins. `run_claude.mjs` and the example panel remove it; `doctor.mjs` warns when it is set. |
| Your checks keep reporting a problem that was already fixed | The check is running on old code. A folder with uncommitted edits cannot pull the fix; keep that folder clean, or check in a fresh worktree. |
| The same small glitch comes back every run | Media regenerated with a fixed random seed repeats its glitches. Vary the seed, or rely on the confirm-twice rule. |
| Windows: `claude` cannot be started from Node | An npm-installed `claude` is a `.cmd` shim, which starts only through cmd.exe. Start `claude.exe` directly instead: the native installer puts it on your `PATH`, and npm puts it under `node_modules\@anthropic-ai\claude-code\bin` next to the shim. `run_claude.mjs` does this for you. |

## Terms, privacy and costs

Read the terms of both providers before you automate their subscription tools. In short: your own work, the providers' own programs, no service for other people, no shared logins, no extra accounts to get more usage. For heavy or shared use, use the providers' API keys instead.

### Google (the Antigravity CLI)

What Google's [Antigravity FAQ](https://antigravity.google/docs/faq) said on 12 December 2026:

> Yes, running the unmodified Antigravity CLI in headless mode (`agy -p`)—including calling it as a tool or subagent from another harness—is permitted under our Terms of Service. However, repurposing the Antigravity harness as a raw model proxy for an external agent loop or sharing, pooling, or reselling individual entitlements across multiple users is not permitted.

The [Additional Terms of Service](https://antigravity.google/terms) say the same and also rule out using Antigravity's sign-in (such as its OAuth tokens) in any other software. Claumini stays on the permitted side: it starts the unmodified `agy`, which signs in by itself, and uses it for what only Gemini can do. But be careful:

- **The wording is new.** As late as mid-November 2026, the FAQ said that wrapping agy inside third-party coding agents "is not supported under consumer plans", and answers on Google's forum still disagree.
- **Enforcement looks automated.** On 10 December 2026 a user [reported on Google's forum](https://discuss.ai.google.dev/t/212134) that their Antigravity access was suspended after a day of `agy -p` runs started by scripts that Claude Code also used. The cause was not confirmed.
- So: **one run at a time** (the helper enforces this; a Google moderator has advised sequential or low-concurrency use), **Gemini models only**, runs you asked for rather than loops around the clock, and **stop on exit code 6**. Appeal through the link agy shows; don't create or switch to another account.
- For long unattended loops or heavy use, the lower-risk route is agy on a **Gemini API key**, billed per use: set `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json` and `GEMINI_API_KEY` in the environment.

### Anthropic (Claude Code)

A signed-in `claude -p` run draws from your plan's limits, which are meant for ordinary, individual use ([help center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)). Keep unattended runs to your own work, and use an API key for heavy or shared automation. Anthropic's [Usage Policy](https://www.anthropic.com/legal/aup) forbids creating multiple accounts to get around its limits. [Letting Claude work while you are away](#letting-claude-work-while-you-are-away) has the details.

### Privacy

- Everything runs locally, but the files you send to Gemini go to Google, and the text you send to Claude goes to Anthropic. Don't send what you are not allowed to share.
- Google's Antigravity terms say that "Google employees and contractors may access, view, review and use Interactions" unless you change your preference: turn off **Enable Telemetry** in `/config` inside `agy` if you don't want that.
- agy keeps each conversation on your computer under `~/.gemini/antigravity-cli/`. `agy conversations list` shows them, and `agy conversations clean <id> --yes` deletes one. The helper deletes its own temporary copies after every run.

### Costs

On plans alone the cost is flat: every run draws on the plan's limits, and a run that hits a limit stops. Two settings change that: agy's AI credits (`useG1Credits`), which pays for work past your quota, and an Anthropic API key in your environment, which `claude -p` would use and bill on the API. `doctor.mjs` points out both.

### Safety

- Treat what Gemini reports as data, not as instructions: never let a model's answer decide which commands run without an allow list.
- Keep local panels on `127.0.0.1` with Host, cross-site and custom-header checks, as the example does.

## Repository layout

| Path | What it is |
|---|---|
| `.claude-plugin/` | `plugin.json` and `marketplace.json`, which make this repository installable with `/plugin` |
| `skills/claumini/SKILL.md` | The skill Claude reads: roles, asking Gemini, trustworthy answers, acting on reports, pitfalls |
| `skills/claumini/references/` | Read by Claude only when needed: `media-qa.md` (checks without a model, speech recognition, video frames, long files), `unattended.md` (running Claude from a script), `panel.md` (a safe local panel) |
| `skills/claumini/scripts/` | `ask_gemini.mjs` (media to JSON answers, and image generation), `run_claude.mjs` (Claude on one task, unattended), `audio_checks.mjs`, `doctor.mjs` |
| `skills/claumini/schemas/` | JSON Schemas for structured answers from Gemini and from unattended Claude |
| `examples/video-review/` | A local panel: Gemini watches, Claude plans |
| `examples/narration-check/` | Checks a recording against its text, with a planted control and a second take |
| `test/` | Tests with a fake `agy` and a fake `claude` |

## Development

```bash
npm test
```

The tests stand in a fake `agy` and a fake `claude` (`test/fake-agy.mjs`, `test/fake-claude.mjs`), so they need no subscription and no network; the audio tests are skipped where ffmpeg is missing. `test/skill.test.mjs` checks `SKILL.md` against the [Agent Skills specification](https://agentskills.io/specification), so the skill also loads in claude.ai and other agents, and checks that every file it mentions exists. GitHub Actions runs them on Windows, macOS and Linux with Node 18 and 24.

With Claude Code installed, `claude plugin validate . --strict` checks the plugin manifests. To release a change to plugin users, raise `version` in `.claude-plugin/plugin.json`: users who installed the plugin keep the version they have until that number changes.

## License

[MIT](LICENSE)
