# Building a local panel

Most people end up wanting a small page to start runs, follow progress and review results. Keep it local and boring. The Claumini repository's [video-review example](https://github.com/haznigulec/claumini/tree/main/examples/video-review) is a working starting point in plain Node with no dependencies; its `server.mjs` shows every rule below in code.

## So that no other website can drive it

A page on any website can send requests to `127.0.0.1`. These rules stop that, and each one is cheap:

- **Listen on `127.0.0.1` only**, never on `0.0.0.0`.
- **Check the `Host` header** against `127.0.0.1:<port>` and `localhost:<port>`. A site that points its own domain at 127.0.0.1 (DNS rebinding) sends its own name there, and is refused.
- **Refuse cross-site requests**: browsers send `Sec-Fetch-Site`; accept only `same-origin`, `none` (typed into the address bar) or no header (scripts, curl). This also stops another page from embedding your files in an `<img>` or `<audio>`.
- **Require a custom header** (for example `x-panel: 1`) on every request that does something. A browser will not send a custom header to another origin without asking first, and the panel never says yes.
- **Forbid framing** with `Content-Security-Policy: frame-ancestors 'none'`, so no site can put the panel in a frame and trick clicks.
- **Serve media by id, not by path.** To let a person listen to a flagged file, serve it by its id in your own results list; never serve whatever path a request names.

## Starting the tools

- Pass prompts on standard input or as separate arguments, never inside a shell command string.
- For Claude work that uses tools (fixing code, running tests), call `scripts/run_claude.mjs`: it sets the permissions, the limits and the result format described in `unattended.md`.
- When a step only needs Claude to write text, run `claude -p --output-format json --tools "" --safe-mode --strict-mcp-config --no-session-persistence` from an empty folder, with the prompt on standard input. That means no tools, none of the user's CLAUDE.md, skills, hooks, plugins or MCP servers, no project files, and no clutter in the user's session list. Read `result` from the JSON and treat `is_error: true` as a failure: problems inside the run, such as an expired sign-in, arrive there rather than on stderr.
- Leave `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` out of the environment you give `claude -p`: a key there always wins over the plan login, and its use is billed on the API.
- On Windows, start `claude.exe` directly when you can (the native installer's, or the one npm puts under `node_modules\@anthropic-ai\claude-code\bin` next to `claude.cmd`). A `.cmd` file starts only through cmd.exe, which does not quote arguments: quote them yourself (the example's `winQuote`), and remember that an empty argument such as `--tools ""` disappears unless it is quoted. When you stop such a run, end the whole tree with `taskkill /pid <pid> /T /F`, or Claude keeps running after cmd.exe is gone.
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
