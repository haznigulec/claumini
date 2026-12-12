---
name: claumini
description: Pair Claude (the engineer) with Gemini (its eyes and ears) using the two consumer subscriptions and their command-line tools, with no API keys. Use when a task needs something Claude cannot do on its own (listening to audio, watching a whole video, generating an image), or to build a local tool where Gemini checks the result and Claude fixes the cause.
---

# Claumini: Claude + Gemini, an engineer with eyes and ears

Claude is a strong engineer: it reads and writes code, runs tests, opens pull requests. It can look at images and screenshots too. What it cannot do is **hear audio**, **watch a whole video** (it can only look at frames you pull out of a video and reason from those), or **generate images**.

Gemini can do exactly those things. Through Google's Antigravity CLI (`agy`) it listens to audio, watches video and generates images, from a script, on a normal Gemini subscription.

So the split is simple:

- **Gemini senses**: it listens, watches, looks and generates, then reports back in a structured answer.
- **Claude acts**: it turns that report into code changes, task lists, edited files, and verifies its work by asking Gemini again.

Typical loops this enables:

- **Check and fix**: Claude changes how an app speaks, captions or renders something; Gemini listens or watches and says whether it is right now; Claude fixes what is still wrong.
- **Review a long recording**: Gemini watches a meeting, a demo or a user-session video and lists what happens and when; Claude turns that into issues, notes or code.
- **Generate and use**: Gemini generates images; Claude places them in a page, an app or a document and checks the result.

## What was verified (Antigravity CLI, December 2026)

| Capability | Through `agy` | Notes |
|---|---|---|
| Listen to audio | yes | wav, mp3 |
| Watch a video | yes | it samples about one frame per second and says so; fast details between frames can be missed |
| Look at images | yes | |
| Generate an image | yes | runs as an agent step; the file lands in the CLI's own folder, so copy it out (the helper does) |
| Generate a video | **no** | the CLI has no video tool; do not promise it |

Check again when you start: tools change. `agy models` lists the models on your account, `agy usage` shows your remaining quota.

## Setup

1. Claude Code, signed in with a Claude subscription (`claude`).
2. Antigravity CLI, signed in with a Gemini subscription: install it, then `agy login`.
3. Node 18 or newer for the helper script.

Read both providers' terms before you automate a subscription tool, and keep the automation for your own work.

## Using a separate Claude account for the automation

If Claude will run on its own (fixing things while you are away), give it its own settings folder so it never shares your everyday session, and sign that folder in with whichever account you want it to spend:

1. Pick a folder, for example `~/my-panel/claude`.
2. Sign in once with that folder: `CLAUDE_CONFIG_DIR=~/my-panel/claude claude auth login` (on Windows PowerShell: `$env:CLAUDE_CONFIG_DIR="$HOME\my-panel\claude"; claude auth login`).
3. The login opens your browser. If your browser is already signed in to another Claude account, copy the link the command prints and open it in a **private window** instead, then sign in with the account you want.
4. Check it: `CLAUDE_CONFIG_DIR=... claude auth status` should show that account.
5. Start every unattended run with the same `CLAUDE_CONFIG_DIR`. Your normal Claude Code keeps using your normal account.

A local panel can offer this as a "Sign in" button that runs step 2 in a terminal window and a "Check" button that runs step 4.

## Asking Gemini

Use `scripts/ask_gemini.mjs`:

```bash
# a question about media, answered as plain text
node scripts/ask_gemini.mjs --prompt "Describe what happens, with timestamps." demo.mp4

# a structured answer you can act on in code
node scripts/ask_gemini.mjs --prompt "List every spoken mistake." --schema answer.schema.json take1.wav take2.wav

# an image to use somewhere
node scripts/ask_gemini.mjs --image hero.jpg --prompt "A cozy reading corner at dusk, photo"
```

Always ask for a **JSON schema** answer when code will read it: it removes guessing about the format. Keep each request to a handful of files.

## Making the answers trustworthy

Gemini is good, not perfect, and a confident wrong answer is the expensive kind. These habits made the difference:

- **Put a control in every batch.** Add one file whose correct answer you know, built to differ from its description on purpose (a recording that says "pear" next to the text "apple"). If Gemini misses it, throw that batch away and ask again.
- **Confirm before acting.** When Gemini reports a problem, make a second version of the same thing (another recording, another render) and ask again. Act only when the problem shows up twice; a problem heard once is often a one-off glitch, not a bug.
- **Never ask "which of these two is better?"** Side-by-side comparisons bias it: given two identical files it confidently preferred one. Judge each file on its own and compare the reports.
- **Tell it to say "not sure".** Ask it to flag uncertainty instead of guessing, and to report everything it notices, even outside the current question, so nothing is silently dropped.
- **Tag findings by topic.** If Gemini labels each finding with a category, you can route it to the right owner instead of letting one noisy category block everything else.

## Letting Claude work unattended

When a loop runs while you are away, start Claude from your script:

- `claude -p` with the task on standard input and `--output-format stream-json` to follow progress.
- A **separate settings folder** (`CLAUDE_CONFIG_DIR`) so this Claude signs in with the account you choose and never touches your everyday setup.
- `--permission-mode dontAsk` plus an **explicit allow list** (`--allowedTools`) of the few commands it needs. Anything else is refused, so tell it to write commands plainly: a prefix such as `TOKEN=$(...) git push` no longer matches the allow list and is denied.
- Its own **git worktree** per task, so it never edits the folder you are using.
- Ask it to end with one machine-readable line (for example `RESULT: {"status": "...", "pr": "..."}`) and read only that.

## Building your own local panel

Most people end up wanting a small page to start runs and watch results. Keep it local and boring:

- Serve on `127.0.0.1` only, check the `Host` header, and require a custom header on every request so other websites cannot drive it.
- Keep a queue. One media job at a time is plenty: rendering and listening compete for the same machine and the same quota. Claude jobs that touch different files can run side by side; jobs that touch the same file must wait for each other.
- Show the successes too, not only the failures, and for every failure show the file so a person can listen or look in one click.
- After a restart, put interrupted work back in the queue instead of leaving it half done.

## Pitfalls we hit

- **Testing old code.** If the loop fixes code and then checks it, make sure the check runs on the fixed version. A folder with uncommitted edits cannot pull the fix, and every check after that judges the old code.
- **Reproducible inputs repeat their glitches.** If you regenerate media with a fixed random seed, a one-off glitch in that take comes back in every run. Vary the seed, or keep the confirmation step above.
- **Model names can include the effort level** (for example `...-high`). Passing a separate effort setting with such a model is rejected.
- **Put the file reference first** in the request, and tell Gemini to open files with its own viewer instead of running commands; otherwise it sometimes ends its turn without reading them.
- **Quotas are shared.** Everything you run draws on the same subscription limits; check `agy usage` before long runs and pause when it is low.
