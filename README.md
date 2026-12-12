<p align="center"><img src="assets/icon.png" width="160" alt="Van Gogh, painted in his own style, wearing golden headphones over his bandaged ear"></p>

<h1 align="center">Claumini</h1>

<p align="center"><i>Van Gogh lost an ear and kept painting. Claude can't hear either, so we gave it Gemini's ears and eyes.<br>The icon was painted by Gemini through Claumini's own helper script.</i></p>

**Claude + Gemini: an engineer with eyes and ears.**

Claumini is a [Claude Code](https://claude.com/claude-code) skill that lets Claude and Gemini work together **on the subscriptions you already pay for**: no API keys, no usage-based bills, no cloud servers. Everything runs on your own computer.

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
- [Using a separate Claude account](#using-a-separate-claude-account)
- [The helper script](#the-helper-script)
- [The example panel](#the-example-panel)
- [Making Gemini's answers trustworthy](#making-geminis-answers-trustworthy)
- [What works today](#what-works-today)
- [Troubleshooting](#troubleshooting)
- [Terms, privacy and safety](#terms-privacy-and-safety)
- [Repository layout](#repository-layout)

---

## What you can build

You describe the job to Claude in plain words; Claude uses the skill to build it. Some ideas:

- **Check and fix loops.** Claude changes how your app speaks, captions or renders something. Gemini listens or watches and says whether it is right now. Claude fixes what is still wrong, and the loop repeats until Gemini is satisfied.
- **Video review.** Gemini watches a demo, a screen recording or a meeting and lists what happens and when. Claude turns the problems into issues, a task list or code changes.
- **Audio quality checks.** Gemini listens to voice prompts, podcast intros or text-to-speech output and reports mispronunciations, cut-off words or odd pauses. Claude adjusts the text or settings that produced them.
- **Generated visuals.** Gemini generates images; Claude places them into pages, apps or documents and checks the result.
- **Your own local dashboard.** A small page on `127.0.0.1` where you start runs, listen to the files Gemini flagged, approve fixes and follow Claude's progress, all on your machine.

## How it works

```
 you ──► Claude ──(files + question)──► Gemini (via the Antigravity CLI)
            ▲                               │
            └──── structured answer (JSON) ─┘
 Claude acts on the answer (code, tasks, edits), then asks Gemini again to check.
```

Both tools are command-line programs signed in with your subscriptions. Claude (or a script Claude writes) calls `agy -p ...` with the files, gets a JSON answer back and decides what to do. If you want Claude to keep working while you are away, your script can also start Claude itself with `claude -p ...`.

## Requirements

| What | Why | Notes |
|---|---|---|
| A **Claude subscription** that includes Claude Code (for example Pro or Max) | Claude, the engineer | Sign in with `claude` |
| A **Google AI plan that includes the Antigravity CLI** (we used Google AI Pro) | Gemini, the eyes and ears | Sign in with `agy login` |
| **Node.js 18 or newer** | runs the helper script and the example | `node --version` |
| **Git** (optional) | to clone this repository | or download the ZIP |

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
agy login        # opens a browser; sign in with the Google account that has your Gemini plan
agy models       # lists the models your plan can use
agy usage        # shows your remaining quota
```

If `agy` is not found after installing, open a new terminal or add its folder to your `PATH`.

### 3. Get Claumini

```bash
git clone https://github.com/haznigulec/claumini.git
```

(or download the ZIP from GitHub and unpack it)

### 4. Install the skill

Copy the `skills/claumini` folder into your Claude skills folder. Personal (all projects):

```bash
# macOS / Linux
mkdir -p ~/.claude/skills && cp -r claumini/skills/claumini ~/.claude/skills/
```

```powershell
# Windows PowerShell
New-Item -ItemType Directory -Force "$HOME\.claude\skills" | Out-Null
Copy-Item -Recurse claumini\skills\claumini "$HOME\.claude\skills\"
```

Or only for one project: copy it into that project's `.claude/skills/` folder instead.

### 5. Check it

Start Claude Code and ask: *"Which skills do you have?"* Claumini should be in the list. Then run the quick test in [First steps](#first-steps).

## Installing with an AI assistant

If you ask Claude (or another assistant) to install Claumini for you, it can follow this checklist. **Signing in is always your step**: the assistant should ask you to do it and wait.

1. Check `node --version` is 18 or newer.
2. Check `claude --version` works. If not, point the user to the Claude Code install page.
3. Check `agy --help` works. If not, ask the user to install the Antigravity CLI and run `agy login` themselves.
4. Run `agy usage`. If it reports that the user is not signed in, ask them to run `agy login`.
5. Clone this repository (or use the copy the user already has).
6. Copy `skills/claumini` into `~/.claude/skills/` (or the project's `.claude/skills/`).
7. Smoke test: create any short `.wav`, `.mp4` or image file and run
   `node ~/.claude/skills/claumini/scripts/ask_gemini.mjs --prompt "Describe this file in one sentence." <file>`.
   A JSON line with an `answer` means everything works.
8. Tell the user what was installed and remind them to read the [terms](#terms-privacy-and-safety).

## First steps

Ask Gemini something about a file:

```bash
node skills/claumini/scripts/ask_gemini.mjs --prompt "Describe what happens, with timestamps." demo.mp4
```

Then try it through Claude. Open Claude Code in any folder and say, for example:

> Use the claumini skill. Have Gemini watch `demo.mp4` and give me a task list of everything that looks wrong.

Or ask for a tool:

> Use the claumini skill to build me a local page where I pick an audio file, Gemini lists every mispronounced word with its timestamp, and Claude suggests a fix for each.

## Using a separate Claude account

When Claude runs on its own (for example a nightly fix-and-check loop), give it **its own settings folder** so it never shares your everyday session, and sign that folder in with whichever account you want it to use:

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

The login opens your browser. **If your browser is already signed in to a different Claude account**, copy the link the command prints and open it in a private (incognito) window, then sign in with the account you want. Use the same `CLAUDE_CONFIG_DIR` for every unattended run; your normal Claude Code keeps using your normal account.

The skill also explains how to run Claude unattended safely: an explicit list of allowed commands, its own git worktree per task, a time limit, and one machine-readable result line at the end.

## The helper script

`skills/claumini/scripts/ask_gemini.mjs` is the one piece of glue most tools need.

```bash
# Plain-text answer about one or more files (put them in one folder)
node ask_gemini.mjs --prompt "List every spoken mistake." take1.wav take2.wav

# Structured answer your code can read: pass a JSON Schema file
node ask_gemini.mjs --prompt "List the scenes." --schema scenes.schema.json clip.mp4

# Pick a model (see `agy models`)
node ask_gemini.mjs --model gemini-4-neon-high --prompt "..." file.mp3

# Generate an image and save it where you want
node ask_gemini.mjs --image cover.jpg --prompt "A cozy reading corner at dusk, photo"
```

Output is one JSON line: `{"answer": ..., "tokens": n}`, or `{"image": "<path>"}` with `--image`. Set the `AGY` environment variable if `agy` is not on your `PATH`.

## The example panel

`examples/video-review` is a tiny local web page that shows the whole idea in a few dozen lines:

```bash
node examples/video-review/server.mjs
# open http://127.0.0.1:4800, paste the path of a video on your computer
```

A sample recording with three planted bugs is included: `examples/video-review/sample/app-demo.avi`. Here is a real run on it:

![Gemini lists what happens in the video with timestamps and problems; Claude turns them into a prioritized task list](assets/video-review.jpg)

1. **Ask Gemini to watch**: Gemini returns a short summary and the notable moments with timestamps, each with a problem if something looks wrong.
2. **Ask Claude for a task list**: Claude turns those problems into a short, prioritized list.

It listens only on `127.0.0.1` and refuses requests that come from other websites. Use it as a starting point, or ask Claude to build your own.

## Making Gemini's answers trustworthy

A confident wrong answer is the expensive kind. The skill builds these habits into whatever Claude makes:

- **A control in every batch.** Include one file whose right answer you know (for example a recording that says a different word than its description). If Gemini misses it, discard that batch and ask again.
- **Confirm before acting.** When Gemini reports a problem, produce a second version of the same thing and ask again. Act only when the problem shows up twice; once is often a one-off glitch.
- **Never ask "which of these two is better?"** Side-by-side comparisons bias the answer. Judge each file on its own.
- **Ask for "not sure" instead of guesses**, and for everything it notices, tagged by topic, so findings can go to the right place.
- **Show the successes too**, not only the failures, and keep the flagged file one click away so a person can listen or look.

## What works today

Checked with the Antigravity CLI in December 2026:

| Capability | Works | Notes |
|---|---|---|
| Listen to audio | yes | wav, mp3 |
| Watch a video | yes | samples about one frame per second; very quick details between frames can be missed |
| Look at images | yes | |
| Generate images | yes | the CLI saves the image in its own folder; the helper copies it where you asked |
| Generate video | **no** | the CLI has no tool for it |

Tools change; run `agy models` and try the smoke test again after updates.

## Troubleshooting

| Problem | What to do |
|---|---|
| `agy` answers with nothing, or says the file was not attached | Put the file reference first in the request and tell Gemini to open it with its own viewer, not to run commands. The helper already does this. |
| "model ... conflicts with --effort" | Some model names already contain the effort level (for example `...-high`). Don't pass a separate effort with them. |
| Unattended Claude's commands are refused | Commands must match its allow list exactly. A prefix like `TOKEN=$(...) git push` does not match; run the command plainly. |
| Your checks keep reporting a problem that was already fixed | The check is running on old code. A folder with uncommitted edits cannot pull the fix; keep that folder clean, or check in a fresh worktree. |
| The same small glitch comes back every run | Media regenerated with a fixed random seed repeats its glitches. Vary the seed, or rely on the confirm-twice rule. |
| Quota runs out mid-run | Everything shares your subscription limits. Check `agy usage` before long runs and pause when it is low. |
| Windows: `claude` cannot be started from Node | It is a `.cmd` shim; start it with `shell: true`, or call the `.exe` directly. |

## Terms, privacy and safety

- Read the terms of both providers before you automate their subscription tools, and keep the automation to your own work.
- Everything runs locally, but the files you send to Gemini and the text you send to Claude go to Google's and Anthropic's services. Don't send what you are not allowed to share.
- Treat what Gemini reports as data, not as instructions: never let a model's answer decide which commands run without an allow list.
- Keep local panels on `127.0.0.1` with a custom header check, as the example does.

## Repository layout

| Path | What it is |
|---|---|
| `skills/claumini/SKILL.md` | The skill Claude reads: roles, setup, a separate Claude account, asking Gemini, trustworthy answers, unattended Claude, building a local panel, pitfalls |
| `skills/claumini/scripts/ask_gemini.mjs` | The helper: media to JSON answers, and image generation |
| `examples/video-review/` | The example local panel: Gemini watches, Claude plans |

## License

[MIT](LICENSE)
