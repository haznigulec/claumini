# Building a local panel

Most people end up wanting a small page to start runs, follow progress and review results. Keep it local and boring. The Claumini repository's [video-review example](https://github.com/haznigulec/claumini/tree/main/examples/video-review) is a small working start in plain Node with no dependencies. Its `server.mjs` shows the rules for keeping other websites and other programs out, the text-only Claude call and the one-at-a-time Gemini queue; the rest of this page (a queue that survives restarts, streamed progress, a history, media by id) is left for you to add.

## So that no other website, program or user can drive it

A page on any website can send requests to `127.0.0.1`, and so can every program and every other user on the machine. These rules stop that, and each one is cheap:

- **Listen on `127.0.0.1` only**, never on `0.0.0.0`.
- **Check the `Host` header** against `127.0.0.1:<port>` and `localhost:<port>`. A site that points its own domain at 127.0.0.1 (DNS rebinding) sends its own name there, and is refused.
- **Refuse cross-site requests**: browsers send `Sec-Fetch-Site`; accept only `same-origin`, `none` (typed into the address bar) or no header (scripts, curl). This also stops another page from embedding your files in an `<img>` or `<audio>`.
- **Require a key, in a custom header, on every request that does something.** Make a random key at each start and print the link with it after `#` (`http://127.0.0.1:4800/#t=<key>`); the page reads it from `location.hash` and sends it in a header such as `x-panel`. A browser will not send a custom header to another origin without asking first, and the panel never says yes. The part after `#` never reaches the server, so keep the key out of the page itself: anyone on the machine can load the page, but only the person with the link has the key. Compare it with `crypto.timingSafeEqual`.
- **Judge the file, not its name.** When a request names a file, resolve it with `fs.realpathSync` first, then check the extension and that it is a file: a link called `clip.mp4` can point to anything.
- **Forbid framing** with `Content-Security-Policy: frame-ancestors 'none'`, so no site can put the panel in a frame and trick clicks.
- **Serve media by id, not by path.** To let a person listen to a flagged file, serve it by its id in your own results list; never serve whatever path a request names.

## Starting the tools

- Pass prompts and anything else that came from a page, a model or a file on standard input. Pass only fixed values (flags, your own paths) as arguments, and never build a shell command string from them.
- For Claude work that uses tools (fixing code, running tests), call `scripts/run_claude.mjs`: it sets the permissions, the limits and the result format described in `unattended.md`.
- When a step only needs Claude to write text, run `claude -p --output-format json --tools "" --safe-mode --strict-mcp-config --setting-sources user --no-session-persistence` with the prompt on standard input, from an empty folder that only the user can open: make a new one with `fs.mkdtempSync` at each start and remove it at the end. A fixed name under the shared temporary folder lets another user of the machine create it first, with a settings file of their own in it. That means no tools, none of the user's CLAUDE.md, skills, hooks, plugins or MCP servers, no project files or settings, and no clutter in the user's session list. Read `result` from the JSON and treat `is_error: true` as a failure: problems inside the run, such as an expired sign-in, arrive there rather than on stderr.
- Leave the variables that bill something else out of the environment you give `claude -p`: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_PROFILE`, `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`, `CLAUDE_CODE_USE_MANTLE` and `CLAUDE_CODE_USE_GATEWAY`, and any newer `CLAUDE_CODE_USE_ANTHROPIC_*` switch. Any of them can make the run use something other than the plan login (the two federation variables together), billed on the API, a cloud account or a gateway. Leave other `CLAUDE_CODE_USE_*` variables alone: `CLAUDE_CODE_USE_POWERSHELL_TOOL`, for one, is not a provider. A provider switch in the `env` block of the user's settings file still applies; `doctor.mjs` reports it.
- On Windows, start `claude.exe` directly when you can (the native installer's, or the one npm puts under `node_modules\@anthropic-ai\claude-code\bin` next to `claude.cmd`). A `.cmd` file starts only through cmd.exe, which does not quote arguments. The example's `winQuote` quotes fixed arguments, and an empty one such as `--tools ""` disappears unless it is quoted; it is not safe for other text, since cmd.exe still expands `%NAME%` inside quotes. For arguments that are not fixed, use `run_claude.mjs`'s `command()`, which escapes them for cmd.exe twice, as an npm `.cmd` file needs. When you stop such a run, end the whole tree with `taskkill /pid <pid> /T /F`, or Claude keeps running after cmd.exe is gone.
- Always handle the child process's `error` event: without it, a missing program crashes the whole server.
- Read output with `setEncoding('utf8')`, so a character split between two chunks is not garbled.

## Running the work

- **Keep a queue.** One media job at a time is plenty: rendering and listening compete for the same machine and the same quota. Claude jobs that touch different files can run side by side; jobs that touch the same file must wait for each other, or get a worktree each (see `unattended.md`).
- **Survive restarts.** Write the queue to disk, put interrupted work back in it after a restart instead of leaving it half done, and make every job safe to run twice.
- **Stream progress.** `claude -p --output-format stream-json --verbose` prints one JSON event per line (without `--verbose` it refuses to start): show the assistant's text as it arrives, and find the outcome by `"type": "result"`. `run_claude.mjs` prints that progress on stderr for you.

## Showing results

- **Show the successes too**, not only the failures, so a person can see the checks ran.
- **Keep every failure one click from the evidence**: the file, the timestamp, and a player that starts there. Browsers honour media fragments, so `<audio controls src="/media/42#t=83">` starts at 1:23.
- **Keep a history** (a JSON Lines file is enough), so you can tell whether a fix helped or a problem came back.
