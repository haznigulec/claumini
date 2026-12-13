<p align="center"><img src="assets/icon.png" width="160" alt="Van Gogh, painted in his own style, wearing golden headphones over his bandaged ear"></p>

<h1 align="center">Claumini</h1>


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
- [Use it from other apps (MCP)](#use-it-from-other-apps-mcp)
- [The examples](#the-examples)
- [Making Gemini's answers trustworthy](#making-geminis-answers-trustworthy)
- [What works today](#what-works-today)
- [Troubleshooting](#troubleshooting)
- [Terms, privacy and costs](#terms-privacy-and-costs)
- [Repository layout](#repository-layout)
- [Development](#development)
- [License](#license)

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
| A **Google AI plan that includes the Antigravity CLI** (we used Google AI Pro) | Gemini, the eyes and ears | Sign in with `agy login`; agy 1.5.29 or newer recommended |
| **Node.js 18.3 or newer** (any current LTS) | runs the scripts and the examples | `node --version` |
| **ffmpeg** (optional) | quick audio checks without a model, video frames, splitting long recordings | `ffmpeg -version` |
| **Git** | to install the plugin, to clone this repository, and for the worktrees of unattended runs | without Git: download the ZIP and copy the skill folder |

Works on Windows, macOS and Linux. Nothing here needs an API key.

## Installation

### 1. Install and sign in to Claude Code

Follow the official instructions at [claude.com/claude-code](https://claude.com/claude-code), then start it once and sign in:

```bash
claude
```

### 2. Install and sign in to the Antigravity CLI

Install Google Antigravity's command-line tool (`agy`) following the [official install guide](https://antigravity.google/docs/cli/install). At the time of writing it is one line:

```bash
# macOS / Linux
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://antigravity.google/cli/install.ps1 | iex
```

Then sign in and check:

```bash
agy login        # opens a browser (over SSH: agy login --no-browser); sign in with the Google account that has your Gemini plan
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

Or in one step: `/plugin install claumini --marketplace haznigulec/claumini` (Claude Code 2.1.275 or newer). From a shell: `claude plugin marketplace add haznigulec/claumini`, then `claude plugin install claumini@claumini`. Start a new session (or run `/reload-plugins`) to load it. Third-party plugins don't update on their own: run `/plugin marketplace update claumini` in Claude Code, or `claude plugin update claumini@claumini` in a shell, to get a newer version. The plugin also gives Claude [Claumini's MCP tools](#use-it-from-other-apps-mcp).

**Or copy the folder.** Get this repository (`git clone https://github.com/haznigulec/claumini.git`, or download the ZIP and unpack it), then copy `skills/claumini` into your Claude skills folder. Run these commands from the folder that holds it; from the ZIP, the folder is named `claumini-main`, so use that name instead of `claumini`. Personal (all projects):

```bash
# macOS / Linux
mkdir -p ~/.claude/skills && cp -r claumini/skills/claumini ~/.claude/skills/
```

```powershell
# Windows PowerShell
New-Item -ItemType Directory -Force "$HOME\.claude\skills" | Out-Null
Copy-Item -Recurse claumini\skills\claumini "$HOME\.claude\skills\"
```

Or only for one project: copy it into that project's `.claude/skills/` folder instead. Use one route, not both: if you switch to the plugin later, delete the copied folder, or two claumini skills load (`/claumini` and `/claumini:claumini`).

### 4. Check it

Start Claude Code and ask: *"Run the claumini setup check."* You can also call the skill by name: `/claumini:claumini run the setup check` with the plugin, or `/claumini run the setup check` with a copied folder. Claude runs `scripts/doctor.mjs` from wherever the skill is installed. With a copied folder you can also run it yourself:

```bash
# macOS / Linux
node ~/.claude/skills/claumini/scripts/doctor.mjs
```

```powershell
# Windows PowerShell
node "$HOME\.claude\skills\claumini\scripts\doctor.mjs"
```

It checks Node and `agy` (version, sign-in, model, and the settings that change what headless runs do or cost), Claude Code and its sign-in (needed only for scripts that start Claude), and ffmpeg, and says how to fix anything missing.

### Other agents

`skills/claumini` is a standard [Agent Skill](https://agentskills.io/specification). Agents that load skills from a folder can use it unchanged; Codex, for example, reads `~/.agents/skills/`. The Gemini scripts need only Node and `agy`; `audio_checks.mjs` needs ffmpeg instead, and `run_claude.mjs` starts Claude Code.

## Installing with an AI assistant

If you ask Claude (or another assistant) to install Claumini for you, it can follow this checklist. **Signing in is always your step**: the assistant should ask you to do it and wait.

1. Install the plugin (`claude plugin marketplace add haznigulec/claumini`, then `claude plugin install claumini@claumini`). Or clone this repository and copy `skills/claumini` into `~/.claude/skills/` (or the project's `.claude/skills/`).
2. Find the skill folder: the copy, or after a plugin install `~/.claude/plugins/cache/claumini/claumini/<version>/skills/claumini`.
3. Run `node <skill folder>/scripts/doctor.mjs` and follow its `[fix]` lines, and its model `[note]` when it says the model is not a Gemini one. Installing Node, the Antigravity CLI, the Claude Code CLI or ffmpeg can be done for the user with their permission; `agy login` and `claude auth login` are for the user to run.
4. Smoke test: create any short `.wav`, `.mp4` or image file and run
   `node <skill folder>/scripts/ask_gemini.mjs --prompt "Describe this file in one sentence." <file>`
   (add `--model <a gemini-* name from agy models>` unless `CLAUMINI_MODEL` is set).
   A JSON line with an `answer` means everything works.
5. Tell the user what was installed and remind them to read the [terms](#terms-privacy-and-costs).

## First steps

Ask Gemini about the sample video, a recording with three planted bugs, from your clone of this repository (add `--model` with a `gemini-*` name from `agy models` unless `CLAUMINI_MODEL` is set):

```bash
node skills/claumini/scripts/ask_gemini.mjs --prompt "Describe what happens, with timestamps." examples/video-review/sample/app-demo.avi
```

Then try it through Claude (with the plugin, this is the only step). Open Claude Code in any folder and say, for example:

> Use the claumini skill. Have Gemini watch `demo.mp4` and give me a task list of everything that looks wrong.

You can also call the skill by name: type `/claumini:claumini` if you installed the plugin, or `/claumini` if you copied the folder, then what you want, for example `/claumini:claumini Have Gemini watch demo.mp4 and list what looks wrong.`

Or ask for a tool:

> Use the claumini skill to build me a local page where I pick an audio file and its text, Gemini lists every mispronounced word with its timestamp, and Claude suggests a fix for each.

## Letting Claude work while you are away

A fix-and-check loop can run without you approving each step, for example re-checking a whole book's narration overnight. `run_claude.mjs` starts Claude Code on one task in a folder you choose, with an explicit list of what it may do, a turn limit and a time limit, and prints one JSON result (`<skill folder>/scripts/` is the scripts folder: see [The scripts](#the-scripts) for its path):

```bash
git worktree add --detach ../wt/fix-ch3 HEAD
node <skill folder>/scripts/run_claude.mjs --cwd ../wt/fix-ch3 \
  --allow Edit,Write --allow "Bash(npm test *)" \
  --schema fix-result --task-file task.md
```

Anything else that needs approval is refused, because nobody is there to give it. Reading files in the folder and read-only commands such as `ls` need no rule. Leave a bare `Read` off the list: it allows reading files anywhere, your keys included. Allow rules in your Claude Code settings, and in the project's own `.claude/settings.json`, count too; [a separate settings folder](#a-separate-settings-folder-or-account) leaves your own settings out. Each task gets its own git worktree, so Claude does not work in your own checkout, and the review is a `git diff` against the commit the worktree started from, new files included, plus `git status --ignored` for files git ignores, which no diff shows. Once you approve the change, apply that diff to your own checkout (`git apply`) and commit, test and run it there. Treat the worktree itself as untrusted: the run could have left hooks or settings there that a plain `git` command (or an editor's git support) would run, so run git on it only the way [`references/unattended.md`](skills/claumini/references/unattended.md#one-worktree-per-task) shows, with hooks and the like turned off. The list is not a sandbox, though: an `Edit` or `Write` rule also reaches files outside the worktree, and with `Edit` and a test command Claude can change the tests and run whatever they contain. So for runs nobody watches, use a container, or at least the containment that the skill's [`references/unattended.md`](skills/claumini/references/unattended.md) sets out, which includes Claude Code's sandbox with unsandboxed retries off, the file tools kept to the worktree (`blockWritesOutsideWorkingDirectories`, Claude Code 2.1.314 or later: older versions ignore it), auto memory off and a separate settings folder. That file covers the details: choosing the list, the sandbox, worktrees, repositories you don't control, writing the task, reading the result and running a loop.

Keep it within the rules of your plan: this drives the real `claude` program, signed in with your own plan, on your own work. A signed-in `claude -p` run draws from the same limits as everything else on the plan, and those limits are meant for ordinary, individual use. Don't run it as a service for other people, don't share your login, and stop when a limit is reached. For heavy or shared automation, use an API key instead (`--use-api-key`, billed on the API). By default `run_claude.mjs` removes `ANTHROPIC_API_KEY` and the other keys and provider switches (Bedrock, Vertex, Foundry, Claude Platform on AWS, Google Cloud, Mantle, a gateway) from Claude's environment, because with `claude -p` they win over your plan login. A provider set in your Claude Code settings files still applies: `doctor.mjs` tells you when one is.

The Gemini checks in such a loop run on your Google plan, and an unattended loop is the riskiest way to use it: users have reported Antigravity suspensions after exactly this kind of setup (see [Terms, privacy and costs](#terms-privacy-and-costs)). Keep it to one run at a time and to your own work, and stop the loop when `ask_gemini.mjs` exits with code 6 (`run_claude.mjs` never does). Run the Gemini checks from the loop itself, as `references/unattended.md` does; if Claude runs one inside its run, have the task tell it to stop and report on code 6. For long or frequent loops, run agy on a paid Gemini API key instead.

### A separate settings folder or account

To keep the automation's runs out of your everyday session history and auto memory (for runs nobody watches, part of the containment above), give it **its own settings folder**, and sign that folder in once:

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

Then start `run_claude.mjs` with the same `CLAUDE_CONFIG_DIR`, and run `doctor.mjs` with it too: it then checks that folder's sign-in, its expiry and its settings. Your normal Claude Code keeps its own settings. The folder can also hold **another account you already own and pay for**, such as a work account. Don't create extra accounts to get more usage; Anthropic's Usage Policy forbids creating multiple accounts to "circumvent product guardrails".

The login opens your browser. **If your browser is already signed in to a different Claude account**, copy the link the command prints and open it in a private (incognito) window. Settings from your normal folder (your allow rules, CLAUDE.md, skills, plugins such as Claumini, hooks, MCP servers) don't come along, so put what the automation needs in the repository, in the task or in that folder. If Claude itself needs Claumini there, install the plugin with the same variable: `CLAUDE_CONFIG_DIR=~/my-panel/claude claude plugin marketplace add haznigulec/claumini`, then `CLAUDE_CONFIG_DIR=~/my-panel/claude claude plugin install claumini@claumini` (in PowerShell: `$env:CLAUDE_CONFIG_DIR = "$HOME\my-panel\claude"; claude plugin marketplace add haznigulec/claumini; claude plugin install claumini@claumini`). A local panel can offer a "Sign in" button that runs the first command in a terminal window, and a "Check" button that runs the second. Signing in always stays in Anthropic's own login page.

## The scripts

All in `skills/claumini/scripts/`, plain Node with no dependencies, and each prints its notes, every option included, with `--help`. The commands below leave out the scripts' path. Run them from your own folder with the path in front (`node <path>/ask_gemini.mjs ...`), so that file paths such as `cover.png` and `../wt/fix-ch3` count from your folder. The path is `skills/claumini/scripts/` in a clone of this repository, `~/.claude/skills/claumini/scripts/` in a personal copy, `.claude/skills/claumini/scripts/` in a project's copy, or `~/.claude/plugins/cache/claumini/claumini/<version>/skills/claumini/scripts/` with the plugin (in your `CLAUDE_CONFIG_DIR` instead of `~/.claude` when you set one). In PowerShell, write `$HOME` for `~`.

| Script | What it does | Main options |
|---|---|---|
| [`ask_gemini.mjs`](#ask_geminimjs-ask-gemini-about-files-or-generate-an-image) | Gemini listens to, watches or reads files and answers, or makes an image | `--prompt` or `--prompt-file`, `--schema`, `--model`, `--timeout`, `--image`, `--keep-names`, `--progress`, `--quiet` |
| [`audio_checks.mjs`](#audio_checksmjs-checks-that-need-no-model) | Measures recordings with ffmpeg, no model: length, pauses, clipping, loudness, cut-offs, speaking rate | `--text`, `--long-pause`, `--silence-db` |
| [`run_claude.mjs`](#run_claudemjs-claude-on-one-task-unattended) | Starts Claude Code on one task, in a folder you choose, with an allow list and limits | `--cwd`, `--allow`, `--task-file`, `--schema`, `--minutes`, `--max-turns`, `--model`, `--use-api-key`, `--quiet` |
| [`doctor.mjs`](#doctormjs-is-everything-ready) | Checks that everything is installed and signed in, and says how to fix what is not | `--json` |
| [`mcp_server.mjs`](#mcp_servermjs-gemini-and-the-setup-check-as-tools-for-apps-that-speak-mcp) | An MCP server with `ask_gemini`, `generate_image` and `check_setup` as tools; apps start it | `--folder` |

The two [examples](#the-examples) are scripts too: `examples/video-review/server.mjs`, a local panel, and `examples/narration-check/check.mjs`, a recording checked against its text. The variables the scripts read are under [Settings](#settings).

### `ask_gemini.mjs`: ask Gemini about files, or generate an image

```bash
# Plain-text answer about one or more files (from any folders)
node ask_gemini.mjs --prompt "List every spoken mistake." take1.wav "chapter 2/take2.wav"

# Structured answer your code can read: pass a JSON Schema file, or the name of a bundled one
node ask_gemini.mjs --schema media-review --prompt "Review this video." clip.mp4

# A request from a file, a specific model (see `agy models`), a time limit in minutes
node ask_gemini.mjs --prompt-file request.md --model gemini-4-neon-high --timeout 30 file.mp3

# Generate an image and save it where you want
node ask_gemini.mjs --image cover.png --prompt "A cozy reading corner at dusk, photo"

# Say on stderr what Gemini is doing while it works (on by itself in a terminal; --progress-json for programs, --quiet for none)
node ask_gemini.mjs --progress --prompt "Describe what happens, with timestamps." demo.mp4
```

Each run copies the files into a fresh temporary folder of your own as `file1.<ext>`, `file2.<ext>`, ... and tells Gemini their order, so names with spaces work, files can come from different folders and a file name cannot give an answer away (`--keep-names` keeps recognizable names). Gemini is pointed only at those copies, in plan mode with agy's `--sandbox` on (an `--image` run is in accept-edits mode instead, since Gemini must save the picture). That sandbox only limits the commands agy runs, and only where the system supports it, and agy can still read a few places by itself, such as the temporary folder, so treat this as tidiness rather than a security wall. agy gets your environment without the keys other tools use (`ANTHROPIC_*`, Claude Code's tokens and secrets, `OPENAI_API_KEY`, and the GitHub, npm and AWS tokens that `ask_gemini.mjs --help` lists). Only one run happens at a time among runs that share a temporary folder (see `CLAUMINI_TMP` under [Settings](#settings)): a second one waits for the first, for at most half of its `--timeout`. Before spending any quota, it checks that the files exist, that the request fits on a command line (even from `--prompt-file`: about 120,000 bytes, or 30,000 characters on Windows; attach longer text as a `.txt` file) and that the schema is one agy accepts, warns about formats and sizes agy handles badly, and warns when the model it would use is not a Gemini one.

Output is one JSON line: `{"ok": true, "answer": ..., "files": {"file1.wav": "<the original's full path>"}, "tokens": n}`, or `{"ok": true, "image": "<path>"}` with `--image`. Gemini's images are JPEGs, so `cover.png` is saved as `cover.jpg`, and an image never replaces an existing file: it goes next to it as `cover-2.jpg`. A name the system cannot make (one that is too long, or on Windows one such as `con.png` or with `<>:"|?*` in it), for the image or for a folder on the way, is refused before agy starts, and so, on macOS and Linux, is a folder you cannot write in; when the image cannot be saved after all, the folders made for it are taken away again. A path that ends with `/` (or `.`, `..`) names a folder, whether it exists yet or not, and is refused like one. The image is opened once, following no link, and copied from that open file, so a file put in its place after it was found is never used. A `note` says whenever the name or the extension changed, and `source` appears only when agy also kept a copy of its own outside the run folder. `tools` lists the tools Gemini used and what it gave them (at most 20: a longer list keeps the first use of each tool and of each file, then failures, as far as they fit, and `tools_omitted` counts what it left out): an attached file that appears in no tool's input may not have been opened, and a tool that ran a command or changed a file means the media held instructions or Gemini went beyond the request. `denied`, in a question's answer only, lists the actions agy refused on its own (its permission settings decide that); each of them is in `tools` too, with its error. When a question fails after Gemini had begun to answer (a time limit, a crash, a stop), stdout still gets one line, `{"ok": false, "error": "...", "exit": 5, "partial": "...", "files": {...}, "tools": [...]}`, with what it had written (the first 8,000 characters at most; `partial_chars` then gives the whole length): unfinished and unchecked (with `--schema`, possibly half a JSON object), so never treat it as the answer. Exit codes: `0` ok, `1` other failure (also when the result could not be written), `2` bad arguments (an unknown `--model` comes with the list of models), `3` agy missing, not signed in, asking you to verify the account, or stuck while starting, `4` quota or rate limit (with the reset time when agy gives one), `5` timed out, `6` Google suspended the account's Antigravity access, `129`/`130`/`143` stopped (stderr says by what). A stop that comes once Gemini's answer is in still gives the answer, with `0`; after a stop the run does not wait for a reader, so a line that nothing reads for a second is given up, with `1`. Set `CLAUMINI_MODEL` to the Gemini model to use by default, and `AGY` to agy's full path if `agy` is not on your `PATH`. `CLAUMINI_PROGRESS` (`off`, `text` or `json`) sets the progress for every run that passes no progress flag (`--progress`, `--progress-json` or `--quiet`), so a program that reads stderr should pass one. `--help` lists every option.

The helper reads agy's `--output-format stream-json`, one event per line as Gemini works, which is how it knows the tools, the progress and the partial text. It also notices an agy that prints no event on its output for 8 minutes after it starts, stuck before Gemini began, and stops it with exit code `3` instead of waiting out the whole `--timeout` (a shorter `--timeout` that passes before the first event ends with `3` as well). agy itself waits up to 5 minutes for each MCP server to connect, so the limit grows with a longer `timeoutSeconds` in agy's MCP settings, and a server with `-1`, or MCP settings that are not valid JSON (comments and trailing commas are fine), turn the check off; `CLAUMINI_START_LIMIT_MINUTES` sets it yourself (`0` turns it off). agy's own answer is the last event it prints, so an answer-shaped line that a program Gemini started printed on agy's output is never taken for it when agy goes on afterwards. `CLAUMINI_AGY_OUTPUT=json` asks agy for its single JSON answer at the end instead, as before: the progress then only says that the run waits, starts, is still working and has answered, there is no tools list, no partial text from the stream and no such check, and such a line is taken for the answer when agy's own does not follow within 30 seconds. A program that keeps the helper's standard input open while it wants the answer can pass `--stop-on-stdin-close` and stop the run by closing it, on any system: Windows has no stop signals, and the run then also stops when that program dies (a Node program on Windows starts it with `detached: true` for that, since Node ends the other children of a program that is killed). Input that is closed from the start stops the run before agy starts. A program that checks the paths itself before it passes them, as the MCP server does, can add `--no-links`: a file, a `--schema` file or the folder of an `--image` with a symbolic link on its way is then refused, and so is one swapped for a link after the check, instead of being followed. With `--image`, a link at the image's own name is then only a name taken (it is not looked up), and the image is taken only from agy's own folders: a path Gemini's reply names counts only in the run folder or in the run's conversation folders under `~/.gemini/antigravity-cli/brain`, and failing that, a picture made during the run in another conversation folder there, or in agy's `scratch` folder, is taken when it is the only place one turned up; never one from the project or any other path. With `--no-links`, the helper opens each file from inside its folder once it has checked that folder, so on macOS and Linux a folder swapped at any moment cannot redirect it. On Windows, where Node looks a path up again by its name each time, the path is checked before and after instead, and a folder swapped for a link and back again in the instant between two checks can still slip through. In json progress mode no other stderr line starts with `{`, and every message is made printable (a carriage return or a terminal's escape codes, in a file's name say, become spaces), so neither a quote of agy or Gemini nor a file's name can pass for progress.

### `audio_checks.mjs`: checks that need no model

```bash
node audio_checks.mjs --text chapter3.txt chapter3-take1.mp3 chapter3-take2.mp3 chapter3-take3.mp3
```

Uses ffmpeg to measure each take: the length of the decoded audio, the silence at the start and end, pauses inside, clipping, loudness and true peak, the level of the first and last 50 ms, and words per minute over the speaking time. It flags silent takes, long pauses, clipping, peaks above -1 dBFS, takes that start or end in the middle of a sound, and takes whose speaking rate is far from the others (often skipped or repeated text). Free, quick and repeatable: run it before spending Gemini quota.

It prints one JSON line: each take's measurements and a `flags` list (`silent`, `long_pause`, `clipping`, `too_hot`, `cut_off_start`, `cut_off_end`, `rate_outlier`), plus `loudness_spread_lu` across the takes. It exits with `0` even when it flags something, so read `flags`; `1` means ffmpeg could not read a file, `2` bad arguments, `3` ffmpeg not found. Words per minute need `--text` (digits are not counted, so spell numbers out), and `rate_outlier` needs three or more takes. Set `FFMPEG` if ffmpeg is not on your `PATH`. `--help` lists every option, such as `--long-pause` and `--silence-db`.

### `run_claude.mjs`: Claude on one task, unattended

```bash
node run_claude.mjs --cwd ../wt/fix-ch3 --allow Edit,Write --allow "Bash(npm test *)" --task-file task.md
```

Runs `claude -p` in that folder with `--permission-mode dontAsk` and your allow list, a turn limit (`--max-turns`, default 50) and a time limit (`--minutes`, default 30), and prints Claude's progress on stderr (`--quiet` leaves it out). The task comes from `--task-file`, or else from standard input; `--model` picks the model, and `CLAUDE` names the program if `claude` is not on your `PATH`. `--schema` asks for a checked structured answer; `--schema fix-result` uses the bundled schema. Anything after `--` goes to `claude` unchanged: that is how the containment reaches the run, with `-- --settings /full/path/contain.json` or the settings inline as JSON (use a full path, since Claude starts in the `--cwd` folder).

Output is one JSON line whenever Claude produced a result, whatever the exit code: `{"ok": true, "subtype": "success", "result": ..., "structured": ..., "turns": n, "session_id": ..., "denied": [...], "api_key_source": "none"}`, plus `rate_limit` when the plan's limit is close or reached. `denied` lists refused calls, and `"api_key_source": "none"` shows that no API key paid for the run. `claude --resume <session_id>`, run from the same folder with the same `CLAUDE_CONFIG_DIR`, shows the whole run. When there is no result (bad arguments, `claude` missing, a crash), stdout stays empty and stderr says why.

Claude Code's Bash tool waits 2 minutes for a command unless the call asks for more, so the helper lets a call ask for up to 30 minutes (`BASH_MAX_TIMEOUT_MS`, unless you set it) and tells Claude to do that for long commands such as a Gemini check. That fits a Gemini check with the default `--timeout` of 20 minutes; for a longer `--timeout`, set `BASH_MAX_TIMEOUT_MS` higher yourself, in milliseconds. Stopping the script (Ctrl+C, SIGTERM, SIGHUP) stops Claude too. On macOS and Linux, a hard kill (`kill -9`) ends only the script and leaves Claude working; on Windows, ending the script outright usually ends Claude too, but the commands Claude started can keep running. Exit codes: `0` ok, `1` failed or stopped early, `2` bad arguments, `3` claude missing or not signed in, `4` usage limit reached, `5` timed out, `129`/`130`/`143` stopped by a signal. `--help` lists every option. See [Letting Claude work while you are away](#letting-claude-work-while-you-are-away).

### `doctor.mjs`: is everything ready?

Checks Node, `agy` (version, sign-in or, on the API-key route, `GEMINI_API_KEY`, quota left, whether its model is a Gemini model, settings that change what headless runs do or cost, and global rules that agy adds to every run), Claude Code and its sign-in with its expiry date (optional: needed only to start Claude from a script), ffmpeg, and whether an API key or an `apiKeyHelper` would be billed instead of your plan. It starts no model turn. Prints what to fix; exit code `0` when everything required is ready, `1` when something required is missing. `--json` gives the same for scripts. `AGY`, `CLAUDE` and `FFMPEG` tell it where the tools are, as for the other scripts, and `CLAUDE_CONFIG_DIR` which Claude Code settings folder to check. `--help` lists every option.

### `mcp_server.mjs`: Gemini and the setup check as tools for apps that speak MCP

An MCP server whose tools, `ask_gemini`, `generate_image` and `check_setup`, run `ask_gemini.mjs` and `doctor.mjs`. See [Use it from other apps (MCP)](#use-it-from-other-apps-mcp).

### Schemas

`skills/claumini/schemas/` holds JSON Schemas to start from; the scripts also find them by name (`--schema narration-check`). For Gemini: `narration-check.schema.json` (recordings against the text they should say) and `media-review.schema.json` (most other reviews); both ask for the findings first and the verdict last, an explicit `ok` verdict, `sure`/`unsure` per finding and a category or topic, which the [trust habits](#making-geminis-answers-trustworthy) rely on. For unattended Claude: `fix-result.schema.json` (status, summary, files changed, checks run, and what is left for a person).

### Settings

The scripts read these environment variables. Set one for a single run (`CLAUMINI_MODEL=gemini-4-neon-high node ask_gemini.mjs ...` on macOS and Linux), or for the rest of a PowerShell window (`$env:CLAUMINI_MODEL = "gemini-4-neon-high"`). To keep one, put `export CLAUMINI_MODEL=gemini-4-neon-high` in your shell's profile, or the PowerShell line in `$PROFILE`. The plugin's MCP server gets Claude Code's own environment: set them before you start Claude Code, or in the `"env"` of Claude Code's `settings.json`. For the MCP server in another app, they go in the app's `"env"` for the server ([below](#use-it-from-other-apps-mcp)).

| Variable | What it does |
|---|---|
| `CLAUMINI_MODEL` | The Gemini model to use when a run names none: a `gemini-*` name from `agy models`. Without it agy uses its own choice, and the helper warns when that is not a Gemini model. The examples and `doctor.mjs` use it too. |
| `AGY`, `CLAUDE`, `FFMPEG` | The full path of `agy`, `claude` or `ffmpeg`, when it is not on your `PATH` (or on the `PATH` an app gives the MCP server). |
| `CLAUMINI_TMP` | Where the temporary copies go, and the lock that keeps Gemini runs one at a time: a whole path to a private folder of your own. Give every run the same one; runs with different folders don't wait for each other. |
| `CLAUMINI_PROGRESS` | `off`, `text` or `json`: the progress of every `ask_gemini.mjs` run that passes no progress flag. |
| `CLAUMINI_START_LIMIT_MINUTES` | How long agy may print nothing after it starts before it counts as stuck: 8 minutes by default, longer when agy's MCP settings give its servers longer to connect; `0` turns the check off. |
| `CLAUMINI_AGY_OUTPUT` | `json` asks agy for one JSON answer at the end instead of its stream of events: no tools list, no partial text from the stream and no check for a stuck start. |
| `CLAUDE_CONFIG_DIR` | The Claude Code settings folder, and so the sign-in, that `run_claude.mjs` and `doctor.mjs` use: see [A separate settings folder or account](#a-separate-settings-folder-or-account). |
| `BASH_MAX_TIMEOUT_MS` | The longest a command of Claude's may run in a `run_claude.mjs` run, in milliseconds: 30 minutes unless you set it. |
| `PORT` | The example panel's port: 4800 by default, and `0` picks a free one. |

## Use it from other apps (MCP)

`skills/claumini/scripts/mcp_server.mjs` makes Claumini an [MCP](https://modelcontextprotocol.io) server, so apps that speak MCP can use Gemini's ears, eyes and pictures without running a script: Claude Desktop, Cursor, VS Code and others. In Claude Code it is also a narrower thing to allow than a shell command. Its three tools:

| Tool | What it does |
|---|---|
| `ask_gemini` | Gemini listens to, watches or reads `files` and answers `prompt`: as text, or as an object with `schema` (a bundled schema's name such as `media-review`, a `.json` file, or the schema itself). Also takes `model`, `timeout_minutes` and `keep_names`. `timeout_minutes` is the time limit, waiting for another run included: 20 by default, at most 120. |
| `generate_image` | Gemini makes one image from `prompt` and saves it at `path`, the image file to make (not a folder), never over an existing file. With `include_image` the result shows the image too. Also takes `model` and `timeout_minutes` (10 by default, at most 120). |
| `check_setup` | The `doctor.mjs` checklist. |

Each call runs `ask_gemini.mjs` or `doctor.mjs`, so everything said about them holds: the copies under neutral names, one run at a time, agy without other tools' keys. At most 4 calls run or wait at once (`check_setup` included); a fifth is refused straight away. For `ask_gemini` the answer comes first (with `schema`, the object written out as JSON text), then `About this run` with `files`, `tokens` and `tools` (and `tools_omitted` and `denied` when there are any), then the helper's warnings, such as a model that is not a Gemini one. `generate_image` says where it saved the image, and why the name changed if it did. A call that fails is an error that gives the helper's message and exit code (after `3`, `4` or `6`, stop and look, as with the script), and what Gemini had written if it had begun, marked unfinished. While Gemini works the server reports progress to apps that ask for it. Cancelling a call stops its run, agy included, and removes the copies, and nothing more comes for that call; closing the app does the same for every call. The request goes to the helper in a private temporary file, removed when the call ends or the server exits (one left by a server that was killed outright goes when the next one starts, which removes only private folders of your own and only the files a server puts in them, so a folder of that name that someone else made on a shared `/tmp` cannot lead it to other files); agy itself still gets it on its command line, as with the script. It needs Node and agy, nothing else.

**It only uses files in your project.** A call can use files only inside the folders given with `--folder`, which can be repeated, and those the app names as its roots, if it does (a root that is a file allows that one file). Only when neither is named does it use the folder it was started in, unless that is your home folder or the top of a drive. A `--folder` or root that cannot be used, because it does not exist or the app did not say its roots within 10 seconds or could not list them, is never replaced by another folder: calls say what is wrong, and a missing `--folder` is also said in the app's log for the server when it starts. One exception: a `--folder` that is empty, or that still holds a `${...}` variable the app did not fill in, is left out as if it were not there, and the log says so and which folders calls use instead. So write the folder's own path, unless you know the app fills in such variables. Inside those folders, hidden files and folders (`.git`, `.env`, `.ssh`, ...) are never sent, read as a schema or written; the folders themselves may be hidden ones, and of two folders one inside the other, the nearer one counts, so a hidden folder given inside the project is used as given. A schema path outside the folders is refused even when a bundled schema has its name, since it may be a changed copy; a bundled schema is given by its name (`media-review`), or by its path in the plugin. A path is judged by its name first, so nothing outside the folders is touched (on Windows, a path to another computer is not even looked up), then by where it leads: a link counts where it points, and one that leads out of the folders, or to a hidden name, is refused, not followed. A name its folder does not list as written, such as the short name `ENV~1` that opens `.env` on FAT and NTFS volumes, counts as the entry it opens. At the image's own name a link is a file already there, so the image goes beside it; a path that ends with `/` names a folder, made yet or not. The image itself is taken only from the run folder and agy's own folders under `~/.gemini/antigravity-cli`, never from another file Gemini's reply names (one someone put in the project, say). The helper then gets the real paths with `--no-links`, so a file or folder swapped for a link after the check is refused too (on Windows, not one swapped back again in the instant between two checks; that takes someone else who can write in your project while the call runs). A relative path starts from the first folder.

**Claude Code.** The plugin starts the server by itself and gives it the project's folder (see `mcpServers` in `.claude-plugin/plugin.json`); `/mcp` shows it. Claude can then call the tools instead of running the script, and you can allow them without allowing a shell command: in `.claude/settings.json`, `"permissions": {"allow": ["mcp__plugin_claumini_claumini__*"]}` allows all three, and `mcp__plugin_claumini_claumini__ask_gemini` only that one.

**Other apps.** Clone this repository, then give the app this server, with your own paths. For Claude Desktop, in `claude_desktop_config.json` (from the Claude menu: Settings, Developer, Edit Config; the file is in `~/Library/Application Support/Claude/` on macOS and in `%APPDATA%\Claude\` on Windows):

```json
{
  "mcpServers": {
    "claumini": {
      "command": "node",
      "args": ["/path/to/claumini/skills/claumini/scripts/mcp_server.mjs", "--folder", "/path/to/your/project"]
    }
  }
}
```

VS Code's Copilot reads the same `mcpServers` from a `.mcp.json` in the workspace's top folder, or from `~/.copilot/mcp-config.json` for every workspace; add `"type": "stdio"` to the server there. Claude Code reads a `.mcp.json` in the project's top folder too: with the plugin installed, leave claumini out of that file, or Claude Code offers a second copy of the server, whose tools are named `mcp__claumini__*` and are not covered by the rule above. A server you add to Claude Code yourself, with `claude mcp add`, gets those names as well. Other apps take the same command and arguments in their own MCP settings. On Windows, write the paths with forward slashes (`C:/Users/you/claumini/...`) or doubled backslashes. Settings such as `CLAUMINI_MODEL`, or `AGY` (agy's full path, without `~`) when agy is not on the app's `PATH`, go in an `"env"` object next to `"args"` (see [Settings](#settings)). A call takes minutes: if an app gives up on a tool call sooner, raise its time limit for this server.

## The examples

### `examples/video-review`: a local panel

A small local web page, a Node server and one HTML file, that shows the whole idea:

```bash
node examples/video-review/server.mjs
# open the link it prints (http://127.0.0.1:4800/#t=<key>), paste the path of a video on your computer
```

It uses port 4800. If that one is taken, set `PORT` (for example `PORT=4801`, or `PORT=0` for a free one); the link it prints shows the port.

A sample recording with three planted bugs is included: `examples/video-review/sample/app-demo.avi`. Here is a real run on it, taken before the page listed the tools Gemini used:

![Gemini lists what happens in the video with timestamps and problems; Claude turns them into a prioritized task list](assets/video-review.jpg)

1. **Ask Gemini to watch**: while Gemini works, the page shows what it is doing and how long it has taken, with a Stop button that also stops agy. Gemini returns a short summary and the notable moments with timestamps, each with a problem if something looks wrong, and the page lists the tools it used. If the run fails after Gemini had begun to write, the page shows that text too, marked as unfinished.
2. **Ask Claude for a task list**: Claude, with no tools and no project files, turns those problems into a short, prioritized list.

It listens only on `127.0.0.1`, refuses requests that come from other websites, does work only for the page opened with the key in its link (a new one at each start, so other programs and users on the computer cannot use it), and runs one Gemini job at a time. Set `CLAUMINI_MODEL` to the Gemini model it should use before you start it: the page does not show the helper's warnings, so it will not tell you when agy would use a model that is not Gemini. Step 2 runs the `claude` command (set `CLAUDE` to its path if it is not on your `PATH`). The shape of Gemini's answer is in `review.schema.json`, next to the server. Use it as a starting point, or ask Claude to build your own.

### `examples/narration-check`: is the recording saying the text?

```bash
node examples/narration-check/check.mjs --text chapter3.txt chapter3.mp3
node examples/narration-check/check.mjs --text chapter3.txt \
  --control known.wav --control-text known.txt --confirm chapter3-take2.mp3 chapter3.mp3
```

Gemini compares a recording word by word with its text and lists every difference with its time. With `--control`, every run changes one word in the text of a recording you know and sends it along at a random position; if Gemini does not catch that change, the result is not trusted (exit code `7`). The changed word has four or more letters, or two or more in languages written without spaces, such as Chinese, Japanese and Thai, where the system's word list finds the words; in Japanese it is a word with kanji or katakana, and a text in hiragana alone has a whole phrase of four or more letters, between spaces or punctuation, changed instead. `control.false_alarms` counts what Gemini reported in that recording besides the planted change: it says exactly its text, so each one is a mistake of Gemini's. With `--confirm`, a second render of the same text, made with a different seed, is checked too.

It prints one JSON object. `status` is `ok`, `problems` (whenever the main recording has findings, whatever verdict Gemini gave) or `could_not_check`. With `--confirm`, each finding gets `confirmed: true` when the second take has it too, and what only the second take has goes in `second_take_only`, without changing `status`. Exit codes: `0` the check ran (read `status`), `7` Gemini missed the planted change (the JSON object still comes), `2` bad arguments, `1` another failure, and otherwise `ask_gemini.mjs`'s code (`6`: Google suspended the account, so stop everything); except with `0` and `7`, nothing is printed on stdout. It also takes `--model` and `--timeout` (minutes), which it passes on to `ask_gemini.mjs` (`CLAUMINI_MODEL` works too), and it shows the helper's warnings, such as a model that is not a Gemini one. `--help` prints its notes.

## Making Gemini's answers trustworthy

A confident wrong answer is the expensive kind. The skill builds these habits into whatever Claude makes:

- **A control in every batch.** Include one file whose right answer you know (for example a recording that says a different word than its text). If Gemini misses it, discard that batch and ask again.
- **Confirm before acting.** When Gemini reports a problem, produce a second, independent version of the same thing (another seed) and ask again. Act only when the problem shows up twice; once is often a one-off glitch.
- **Never ask "which of these two is better?"** Side-by-side comparisons bias the answer. Judge each file on its own.
- **Ask for "not sure" instead of guesses**, and for everything it notices, tagged by topic, so findings can go to the right place.
- **Findings first, verdict last; quotes, not scores.** A verdict written first steers the findings, and a 1 to 5 score drifts between runs. Timestamps are hints: find the spot by the words quoted.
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

Which Gemini models you get depends on the plan (in December 2026, Free and Plus had Gemini 4 Hydrogen, and Pro and Ultra added 4 Carbon and 4 Neon); `agy models` shows yours. Tools change; run `agy models` and the smoke test again after updates.

## Troubleshooting

| Problem | What to do |
|---|---|
| `ask_gemini.mjs` exits with code 3 | `agy` is not installed, not on your `PATH` (or `AGY` is not its full path), or not signed in. Run the setup check (`doctor.mjs`); sign in with `agy login`. "Verify your account to continue" means Google wants you to confirm it: open `agy` yourself and follow its steps. For "agy printed no JSON event on its output", see that row below. |
| `ask_gemini.mjs` exits with code 4 | Quota or rate limit. Check `agy usage`, wait until the reset time in the message, and run less at once. |
| `ask_gemini.mjs` exits with code 5 | The call took longer than `--timeout` (20 minutes by default, 10 with `--image`), another Gemini run was still going after half of it (nothing was spent then), or agy itself reported a timeout, from the network say, which can come long before `--timeout` (that message starts with "agy timed out" and quotes agy: check your connection and run it again). The message says which. Send fewer or shorter files, split long recordings, or wait for the other run. What Gemini had written before the limit is on stdout, in `partial`. |
| "agy printed no JSON event on its output for 8 minutes after it was started" (exit code 3) | agy is stuck before Gemini began: usually a locked system keyring, a sign-in, a self-update stuck on `~/.gemini/antigravity-cli/updater/update.lock` (`AGY_CLI_DISABLE_AUTO_UPDATE=true` turns self-updates off), the network, or an MCP server that does not connect (`agy mcp list` shows them). The message ends with what agy said: its stderr and any plain line it printed on stdout. Run `agy` in a terminal to see what it waits for; `doctor.mjs` checks the setup. If your MCP servers are just slow to connect, raise `CLAUMINI_START_LIMIT_MINUTES`. |
| Exit code 6 | Google suspended your account's Antigravity access. Stop all runs; agy's error has the appeal link. Don't switch to another account to carry on. |
| "waiting for another Gemini run to finish" | Only one run at a time: this one starts when the other ends, or gives up with exit code 5 after half of its `--timeout`. A lock left by a run that was killed is taken over once that run and its agy are gone, or, if its agy hangs, once the lock file has gone untouched for as long as that run could take (its `--timeout` plus about two minutes, counted from when it was killed), by a run that is still waiting then; the message names the lock file, which you can delete if no other run is going. A run that cannot take over a left lock, because a folder `agy.lock.takeover` with something in it is in the way, gives up the same way and names that folder. |
| "not a private folder of yours" | Someone else made the temporary folder first, or others can write in it. Remove it, or set `CLAUMINI_TMP` to a folder of your own. A folder that `CLAUMINI_TMP` names is checked the same way (it must be yours, and only you may write in it), and it must be a whole path. The lock that keeps runs one at a time is in this folder too, so if you set `CLAUMINI_TMP`, set the same one for every run (your terminal, an MCP server's `env`, a panel): runs that use different folders do not wait for each other. |
| A warning that the model "does not look like a Gemini model" or "is not a Gemini model" | The model you named with `--model` or `CLAUMINI_MODEL` has no "gemini" in its name, or, when you named none, agy would use a model picked earlier in agy, such as a Claude model inside Antigravity. Pass `--model` with a `gemini-*` name from `agy models`, or set `CLAUMINI_MODEL`. |
| agy finished without printing anything | This happens now and then; the same request usually works when run once more. |
| Gemini follows instructions you never gave | agy adds your global rules (`~/.gemini/GEMINI.md`, `AGENTS.md`) to every run. `doctor.mjs` points them out; keep them general, or move them into the request. |
| Exit code 2 with a list of models | `--model` (or `CLAUMINI_MODEL`) names a model your plan doesn't have. Pick a `gemini-*` name from the list. |
| A large audio file fails with "no messages fit within the context token budget" | agy fails on audio over about 20 MB. Shrink it: `ffmpeg -i in.wav -ac 1 -ar 16000 -b:a 48k out.mp3`, or split it (see the skill's `references/media-qa.md`). |
| Gemini answers without having heard or seen the file | Check `tools` and `denied` in the output, and agy's `toolPermission` setting: with `strict`, a headless run cannot open files. `doctor.mjs` points this out. |
| `agy` answers with nothing, or says the file was not attached | The helper already puts the file references first and tells Gemini to open them with its own viewer. If you call `agy` yourself, do the same. |
| "model ... conflicts with --effort" | Some model names already contain the effort level (for example `...-high`). Don't pass a separate effort with them. |
| `claude -p --output-format stream-json` fails | It needs `--verbose` as well. |
| Unattended Claude's commands are refused | Commands must match its allow list, and the result's `denied` lists what was refused. A prefix like `TOKEN=$(...) git push` does not match; run the command plainly. |
| `run_claude.mjs` exits with code 4 | Your plan's usage limit was reached (with `--use-api-key`, it can also mean the API credit ran out). When Claude Code reports when it resets, the message on stderr gives the time. Start nothing more until then. |
| `run_claude.mjs` exits with code 5 | The run took longer than `--minutes` (30 by default) and was stopped. The work so far is in the worktree: look at it, then give a smaller task or raise `--minutes`. |
| Claude used an API key or a cloud provider instead of your plan | With `claude -p`, `ANTHROPIC_API_KEY` and the provider switches in the environment always win. `run_claude.mjs` and the example panel remove them; `doctor.mjs` warns when one is set, also in a settings file's `env` block, which no script can remove. An `ANTHROPIC_AUTH_TOKEN` there can look like the plan login to `doctor.mjs`: look for one in the settings files yourself. |
| Your checks keep reporting a problem that was already fixed | The check is running on old code. A folder with uncommitted edits cannot pull the fix; keep that folder clean, or check in a fresh worktree. |
| The same small glitch comes back every run | Media regenerated with a fixed random seed repeats its glitches, and a confirmation take with the same seed only repeats them. Use a different seed for the confirmation take. |
| The panel says to open it with the link the server printed | The page was opened without its key. Use the link the server printed at its last start; each start makes a new key. |
| Windows: `claude` cannot be started from Node | An npm-installed `claude` is a `.cmd` shim, which starts only through cmd.exe. Start `claude.exe` directly instead: the native installer puts it on your `PATH`, and npm puts it under `node_modules\@anthropic-ai\claude-code\bin` next to the shim. `run_claude.mjs` does this for you. |
| An MCP call says a file "is outside the folders this server may use" or "leads through a link outside" them | The MCP server uses only files in the folders given with `--folder` and the app's roots (its workspace folders), never hidden ones inside them, and never through a link that leads out of them. Copy the file into the project, or add its folder with another `--folder` in the app's settings for the server. |
| An MCP call says the server "has no folder whose files it may use" | The message says why: a `--folder` that does not exist (check the path in the app's settings for the server), an app that did not say its roots in time or could not list them, or a server started in your home folder or at the top of a drive (as an app started from the desktop may do), or in a folder that has since been removed, with neither (a `--folder` that is empty or holds a `${...}` the app did not fill in counts as none). Fix the path, or give the project's folder with `--folder`. |
| An app cannot start the Claumini MCP server, or its calls end with exit code 3 although agy works in your terminal | Apps started from the desktop may not get your terminal's `PATH`. Give `command` the full path of node (`which node`; on Windows `where node`), and set `AGY` in the server's `env` to the full path of agy. |

## Terms, privacy and costs

Read the terms of both providers before you automate their subscription tools. In short: your own work, the providers' own programs, no service for other people, no shared logins, no extra accounts to get more usage. For heavy or shared use, use the providers' API keys instead.

What Claumini will not do, by design: act as a proxy that gives another agent raw access to Gemini or Claude, switch or pool accounts, turn off either tool's permission checks, or reuse either tool's sign-in tokens.

### Google (the Antigravity CLI)

What Google's [Antigravity FAQ](https://antigravity.google/docs/faq) said on 12 December 2026:

> Yes, running the unmodified Antigravity CLI in headless mode (`agy -p`)—including calling it as a tool or subagent from another harness—is permitted under our Terms of Service. However, repurposing the Antigravity harness as a raw model proxy for an external agent loop or sharing, pooling, or reselling individual entitlements across multiple users is not permitted.

The [Additional Terms of Service](https://antigravity.google/terms) say the same and also rule out using Antigravity's sign-in (such as its OAuth tokens) in any other software. Claumini stays on the permitted side: it starts the unmodified `agy`, which signs in by itself, and uses it for what only Gemini can do. The script and the MCP tool also accept a request with no files: keep them to listening, watching and images, since sending another agent's plain prompts through agy is the pattern the warnings below are about. But be careful:

- **The wording is new, and it has not stopped suspensions.** As late as mid-November 2026, the FAQ said that wrapping agy inside third-party coding agents "is not supported under consumer plans", and in October 2026 a Google staff moderator wrote that routing third-party agent prompts or automated loops through Antigravity "can trigger automated ToS enforcement and account suspension" ([forum](https://discuss.ai.google.dev/t/187241)). Since the new wording arrived in early December 2026, users have reported suspensions in exactly this pattern: the unmodified `agy -p` called as a subagent from Claude Code ([forum](https://discuss.ai.google.dev/t/211789)), a script that made one call per incoming email ([forum](https://discuss.ai.google.dev/t/210747)), and scripts that Claude Code also used ([forum](https://discuss.ai.google.dev/t/212134)). No cause was confirmed, and enforcement looks automated.
- **Only the current Terms and FAQ count**, with the date you read them; forum answers disagree, staff answers included.
- **What a suspension means.** It blocks Antigravity, not the rest of your Google account. Users report that an appeal can be made once per account and that the appeal form calls a second violation permanent.
- So: **one run at a time** (the helper enforces this; a Google moderator has advised sequential or low-concurrency use), **Gemini models only**, runs you asked for rather than loops around the clock, and **stop on exit code 6**: start nothing until access is restored. Appeal through the link agy shows; don't create or switch to another account.
- For long unattended loops or heavy use, the lower-risk route is agy on a **Gemini API key**, billed per use: set `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json` and `GEMINI_API_KEY` in the environment. agy then uses only that key, and `doctor.mjs` checks it instead of the sign-in. Use a key from a Google Cloud project with billing turned on: on the API's free tier, Google may use what you send to improve its products, and people may review it (in the EEA, Switzerland and the UK the paid-tier terms apply either way). The API's terms are meant for professional and business use. An API key can be blocked for a terms violation too, and `ask_gemini.mjs` exits 6 then as well.

### Anthropic (Claude Code)

A signed-in `claude -p` run draws from your plan's limits, which are meant for ordinary, individual use ([help center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)). Keep unattended runs to your own work, and use an API key for heavy or shared automation. Anthropic's [Usage Policy](https://www.anthropic.com/legal/aup) forbids creating multiple accounts to "circumvent product guardrails". [Letting Claude work while you are away](#letting-claude-work-while-you-are-away) has the details.

### Privacy

- Everything runs locally, but the files you send to Gemini go to Google, and the text you send to Claude goes to Anthropic. Don't send what you are not allowed to share.
- Google's Antigravity terms say that "Google employees and contractors may access, view, review and use Interactions" unless you change your preference: turn off **Enable Telemetry** in `/config` inside `agy` if you don't want that. Google still uses what you send to provide the service either way.
- agy keeps each conversation on your computer under `~/.gemini/antigravity-cli/`. `agy conversations list` shows them, and `agy conversations clean <id> --yes` deletes one. The helper deletes its own temporary copies after every run.

### Costs

On plans alone the cost is flat: every run draws on the plan's limits, and a run that hits a limit stops. Two settings change that: agy's AI credits (`useG1Credits`), which pays for work past your quota, and an Anthropic API key, `apiKeyHelper` or cloud provider that `claude -p` would use and bill outside the plan. `doctor.mjs` points out each of them. On the Gemini API-key route, every Gemini call is billed to the key's project.

### Safety

- Treat what Gemini reports as data, not as instructions: never let a model's answer decide which commands run without an allow list.
- An allow list is not a sandbox: unattended Claude with `Edit` and a test command can run any code as you. For runs nobody watches, use a container, or at least the containment in `references/unattended.md`, which includes Claude Code's sandbox with unsandboxed retries off, the file tools kept to the worktree, auto memory off and a separate settings folder. Anything that runs the worktree's code, such as a render, belongs inside the same containment; after the review, apply the change to your own checkout and run it there, never from the worktree.
- Keep local panels on `127.0.0.1` with Host and cross-site checks and a key made at each start, as the example does.
- On Windows the scripts start `agy`, `claude` and `ffmpeg` only from the folders on your `PATH` (or from the path you give in `AGY`, `CLAUDE` or `FFMPEG`), and `taskkill` and `cmd.exe` by their full path (the Windows folder's; for `cmd.exe`, the one `ComSpec` names, which is the same unless you changed it), never from the folder they run in, where Windows would otherwise look first: a project's own `agy.exe` is never run. A program that starts through cmd.exe, such as an npm-installed `claude.cmd`, gets `NoDefaultCurrentDirectoryInExePath`, so the `node` it starts is not looked for in the project either.

## Repository layout

| Path | What it is |
|---|---|
| `.claude-plugin/` | `plugin.json` and `marketplace.json`, which make this repository installable with `/plugin`; `plugin.json` also starts the MCP server |
| `skills/claumini/SKILL.md` | The skill Claude reads: roles, asking Gemini, trustworthy answers, acting on reports, pitfalls |
| `skills/claumini/references/` | Read by Claude only when needed: `media-qa.md` (checks without a model, speech recognition, video frames, long files), `unattended.md` (running Claude from a script), `panel.md` (a safe local panel) |
| `skills/claumini/scripts/` | `ask_gemini.mjs` (media to JSON answers, and image generation), `run_claude.mjs` (Claude on one task, unattended), `audio_checks.mjs`, `doctor.mjs`, `mcp_server.mjs` (`ask_gemini.mjs` and `doctor.mjs` as tools for apps that speak MCP) |
| `skills/claumini/schemas/` | JSON Schemas for structured answers from Gemini and from unattended Claude |
| `examples/video-review/` | A local panel where Gemini watches and Claude plans: `server.mjs`, `index.html`, `review.schema.json` (the shape of Gemini's answer) and a sample video in `sample/` |
| `examples/narration-check/` | Checks a recording against its text, with a planted control and a second take |
| `test/` | Tests with a fake `agy` and a fake `claude` |

## Development

```bash
npm test
```

The tests stand in a fake `agy` and a fake `claude` (`test/fake-agy.mjs`, `test/fake-claude.mjs`), so they need no subscription and no network; the audio tests are skipped where ffmpeg is missing (GitHub Actions installs it on Linux and sets `REQUIRE_FFMPEG=1`, so they cannot be skipped there). `test/skill.test.mjs` checks `SKILL.md` against the [Agent Skills specification](https://agentskills.io/specification), so the skill also loads in claude.ai and other agents, and checks that every file it mentions exists, and that the repository paths and links in this README lead to files and headings that exist. GitHub Actions runs them on Windows, macOS and Linux with Node 18 and 24.

With Claude Code installed, `claude plugin validate . --strict` checks the plugin manifests. To release a change to plugin users, raise `version` in `.claude-plugin/plugin.json`, and `VERSION` at the top of `skills/claumini/scripts/mcp_server.mjs` to the same number (a test checks that they match): users who installed the plugin keep the version they have until that number changes.

## License

[MIT](LICENSE)
