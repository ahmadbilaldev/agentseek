# agentgrep

Search every coding-agent session on your machine from one command.

```
agentgrep stripe webhook           # sessions mentioning both words, newest first
agentgrep "rate limit" -a codex    # exact phrase, one agent
agentgrep -p shop-api -s 7d        # recent sessions in a project
agentgrep                          # just browse the latest sessions
```

In a terminal you get a picker with live search: type to change the query,
`↑↓` to move, `⏎` to resume the session in its agent (in the folder it ran in),
`tab` to read the transcript, `ctrl-y` to copy the resume command, `esc` to quit. Piped or with `--plain` it prints results;
`--json` is for scripts.

## Install

Needs Node 22.15+. No dependencies.

```
npx agentgrep flaky test      # run without installing
npm i -g agentgrep            # or install it
```

## Commands

| | |
|---|---|
| `agentgrep [query...]` | search (no query: most recent sessions) |
| `agentgrep show <id>` | print a transcript (id or unique prefix) |
| `agentgrep resume <id>` | reopen a session in its agent |
| `agentgrep agents` | which agents were found, and how many sessions |

Options: `-a/--agent`, `-p/--project`, `-s/--since` (`12h`, `7d`, `2w`, `3m`, or a date),
`-n/--limit`, `--all` (also search tool calls and output), `--plain`, `--json`.

## Supported agents

| Agent | Where sessions are read from |
|---|---|
| Claude Code | `~/.claude/projects/*/*.jsonl` |
| Codex | `~/.codex/sessions`, `~/.codex/archived_sessions` (`.jsonl`, `.jsonl.zst`) |
| OpenCode | `~/.local/share/opencode/opencode.db` (v1 and v2 tables) |
| Command Code | `~/.commandcode/projects/*/*.jsonl` |
| DeepSeek Harness | `~/.dsh/sessions/*/*/session.vN.jsonl[.zstd]` |
| Gemini CLI | `~/.gemini/tmp/*/chats/session-*.jsonl` |
| Copilot CLI | `~/.copilot/session-state/*/events.jsonl` |
| Cursor Agent | `~/.cursor/chats/*/*/store.db` |
| Pi | `~/.pi/agent/sessions/*/*.jsonl` |
| Droid | `~/.factory/sessions/*/*.jsonl` |

Everything is read-only and stays on your machine. There is no index: each
search reads the session files directly.

Adding an agent is one object in `src/adapters.mjs` with `list()`, `parse()` and `resume()`.

## License

MIT
