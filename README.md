<h1 align="center">agentseek</h1>

<p align="center">
  <b>Search every coding-agent session on your machine. Resume it where it ran.</b><br>
  Claude Code · Codex · OpenCode · Command Code · DeepSeek Harness · Gemini CLI · Copilot CLI · Cursor · Pi · Droid
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agentseek"><img src="https://img.shields.io/npm/v/agentseek?color=ffd75f&label=npm" alt="npm version"></a>
  <img src="https://img.shields.io/node/v/agentseek?color=5fd7af" alt="node version">
  <img src="https://img.shields.io/badge/dependencies-0-5fd7af" alt="zero dependencies">
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/agentseek?color=af87ff" alt="MIT license"></a>
</p>

<p align="center">
  <img src="assets/demo.gif" alt="agentseek picker: typing 'stripe webhook' narrows sessions from ten agents to four, then selects the Codex one" width="820">
</p>

```
npx agentseek flaky test
```

You fixed it last week. Was that in Claude Code? Codex? OpenCode? Each agent keeps its
history in its own folder and its own format. `agentseek` reads all of them, so you
type what you remember and get the session back, whichever agent it was in.

## Features

- **One search, ten agents.** Every session on disk, newest first, in one list.
- **Live picker.** Results narrow as you type. Matching lines are shown under the selection.
- **Resume in place.** `⏎` reopens the session in its own agent, in the folder it ran in.
- **Read without resuming.** `tab` opens the full transcript in your pager.
- **Filters.** By agent, by project folder, by how recent.
- **Scriptable.** `--plain` for pipes, `--json` for everything else.
- **Local and read-only.** No index, no daemon, no network, no dependencies.

## Install

Requires Node 22.15 or newer.

```bash
npx agentseek            # run without installing
npm install -g agentseek # or keep it around
```

## Usage

```bash
agentseek                           # browse your latest sessions
agentseek stripe webhook            # sessions mentioning both words
agentseek "rate limit" -a codex     # exact phrase, one agent
agentseek migration -p shop-api     # only sessions run in a matching folder
agentseek deploy -s 7d              # only the last 7 days
agentseek agents                    # which agents were found, and how many sessions
```

### In the picker

| Key | Action |
|---|---|
| type, `backspace` | change the search |
| `↑` `↓` `PgUp` `PgDn` `Home` `End` | move (scrolling past the end loads more) |
| `⏎` | resume the session in its agent |
| `tab` | read the transcript |
| `ctrl-a` | show one agent at a time (press again for the next, then all) |
| `ctrl-y` | copy the resume command |
| `esc` | quit |

### Commands

| Command | What it does |
|---|---|
| `agentseek [query...]` | search; with no query, the most recent sessions |
| `agentseek show <id>` | print a transcript (id or a unique prefix) |
| `agentseek resume <id>` | reopen a session in its agent |
| `agentseek agents` | list detected agents and session counts |

### Options

| Option | |
|---|---|
| `-a, --agent <name>` | only these agents (repeat or comma-separate) |
| `-p, --project <text>` | only sessions whose folder contains this text |
| `-s, --since <when>` | `12h`, `7d`, `2w`, `3m` or a date |
| `-n, --limit <n>` | max sessions (default 30; the picker loads 100 and more as you scroll) |
| `--all` | also search tool calls and tool output |
| `--plain` | print results instead of opening the picker |
| `--json` | machine-readable output |

Words are AND-ed and case-insensitive. Use `"double quotes"` for an exact phrase.

## Remote machines

Agents keep their sessions on the machine they ran on, so sessions from a dev box or a
server live there. Run `agentseek` on that machine over SSH; the picker works, and
resuming opens the agent there, in the right folder.

```bash
ssh -t devbox npx agentseek flaky test
```

Sessions that only exist in a vendor's cloud are not searched.

## Supported agents

| Agent | Sessions read from | Resumes with |
|---|---|---|
| Claude Code | `~/.claude/projects/` | `claude --resume` |
| Codex | `~/.codex/sessions/` | `codex resume` |
| Command Code | `~/.commandcode/projects/` | `cmd --resume` |
| OpenCode | `~/.local/share/opencode/opencode.db` | `opencode --session` |
| DeepSeek Harness | `~/.dsh/sessions/` | `dsh tui --resume` |
| Gemini CLI | `~/.gemini/tmp/` | `gemini --resume` |
| Copilot CLI | `~/.copilot/session-state/` | `copilot --resume` |
| Cursor Agent | `~/.cursor/chats/` | `cursor-agent --resume` |
| Pi | `~/.pi/agent/sessions/` | `pi --session` |
| Droid | `~/.factory/sessions/` | `droid --resume` |

Claude Code, Codex and Command Code are tested against real session data. The other
seven are written from each agent's source code or documented format and tested
against fixtures, so if one misreads your sessions, please
[open an issue](https://github.com/ahmadbilaldev/agentseek/issues).

## How it works

There is no index to build or keep fresh. Each search lists the session files for
every agent, skips the ones that can't contain your words, parses the rest and ranks
by recency. A few hundred sessions take about a second; the picker keeps what it has
already read in memory, so it gets faster as you type.

## Privacy

`agentseek` only reads files under your home folder. It never writes to an agent's
data, makes no network requests and collects nothing.

## Adding an agent

An agent is one object in [`src/adapters.mjs`](src/adapters.mjs) with three functions:

```js
{
  id: 'myagent', name: 'My Agent', color: 141,
  list()            // -> [{ path, mtime, read() }], cheap, no parsing
  parse(ref, text)  // -> { id, cwd, title, messages }
  resume(session)   // -> ['myagent', '--resume', session.id]
}
```

Pull requests for new agents and format fixes are welcome.

## License

[MIT](LICENSE)
