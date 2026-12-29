<h1 align="center">agentseek</h1>

<p align="center">
  <b>Search every coding-agent session on your machine. Resume it in any agent.</b><br>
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

You fixed it last week. Was that in Claude Code? Codex? OpenCode? Each agent keeps its history
in its own folder and its own format. `agentseek` searches all of them, and lets you pick the
work back up in whichever agent you want.

## Install

Requires Node 22.15 or newer.

```bash
npx agentseek            # run without installing
npm install -g agentseek # or keep it around
```

### For AI agents

Give this to your AI agent to install agentseek:

```text
Install agentseek, a CLI that searches my past coding-agent sessions:
1. Check that `node --version` is 22.15 or newer. If it isn't, stop and tell me.
2. Run `npm install -g agentseek`. If that fails on permissions, don't use sudo; tell me.
3. Run `agentseek skill install --yes`. It adds a skill to the global skills folders of the agents I use. Tell me which ones.
```

Then start a new session and ask something like "how did we fix the login bug last time?"

## Why agentseek

- **Continue in another agent.** Hit a limit in Codex? Press `ctrl-o` and carry on in Claude Code,
  with a brief of what was asked, which files changed and where it stopped.
  [More](#continue-in-another-agent)
- **Your agents can search too.** With the skill, an agent can look up how something was solved
  before, even if a different agent solved it. [More](#let-your-agents-search)
- **One search, ten agents.** Every session on disk in one list that narrows as you type.
- **Resume in place.** `⏎` reopens a session in its own agent, in the folder it ran in. If the
  folder has moved, `agentseek` looks for it, asks, and remembers.
- **Search by file.** `--file src/auth.ts` finds the sessions that edited it.
- **Read without resuming.** `tab` opens the transcript at the matching message.
- **No noise.** Repeated sessions fold into one row; automated ones stay out of the way.
- **Local and read-only.** No index, no daemon, no network, no dependencies.

## Usage

```bash
agentseek                           # browse your latest sessions
agentseek stripe webhook            # sessions mentioning both words
agentseek "rate limit" -a codex     # exact phrase, one agent
agentseek migration -p shop-api     # only sessions run in a matching folder
agentseek deploy -s 7d              # only the last 7 days
agentseek --file src/auth.ts        # sessions that edited or mention a file
agentseek agents                    # which agents were found, and how many sessions
```

### In the picker

| Key | Action |
|---|---|
| type, `backspace` | change the search |
| `↑` `↓` `PgUp` `PgDn` `Home` `End` | move (scrolling past the end loads more) |
| `⏎` | resume the session in its agent |
| `tab` | read the transcript, from the matching message |
| `ctrl-o` | continue the session in another agent |
| `→` `←` | open or close a group of repeated sessions (`×3`) |
| `ctrl-a` | show one agent at a time (press again for the next, then all) |
| `ctrl-t` | show or hide automated sessions |
| `ctrl-y` | copy the resume command |
| `esc` | quit |

### Commands

| Command | What it does |
|---|---|
| `agentseek [query...]` | search; with no query, the most recent sessions |
| `agentseek show <id>` | print a transcript (id or a unique prefix) |
| `agentseek resume <id>` | reopen a session in its agent |
| `agentseek continue <id>` | carry a session on in another agent (`--in claude`, `--print`, `--yes`) |
| `agentseek agents` | list detected agents and session counts |
| `agentseek doctor` | check that every session can be read |
| `agentseek skill install` | teach your agents to use `agentseek` (`skill uninstall` removes it) |

To search for one of these words on its own, use `agentseek search doctor`.

### Options

| Option | |
|---|---|
| `-a, --agent <name>` | only these agents (repeat or comma-separate) |
| `-p, --project <text>` | only sessions whose folder contains this text |
| `-f, --file <path>` | only sessions that edited or mention this file |
| `-s, --since <when>` | `12h`, `7d`, `2w`, `3m` or a date |
| `-n, --limit <n>` | max sessions (default 30; the picker loads 100 and more as you scroll) |
| `--all` | also search tool calls and tool output |
| `--automated` | include sessions you didn't start, and ones run in temp folders |
| `--around <text>` | with `show`: only the messages near this text |
| `--brief` | short plain results, for agents to read |
| `--plain` | print results instead of opening the picker |
| `--json` | machine-readable output |
| `-v, --version` | print the version |

Words are AND-ed and case-insensitive. Use `"double quotes"` for an exact phrase.

## Continue in another agent

Press `ctrl-o` on a session, or run `agentseek continue <id> --in claude`. You can continue in any
installed agent except DeepSeek Harness, though its sessions can be continued elsewhere. The new agent opens in
the same folder with a brief as its first prompt: the original request, later requests, the files
changed, how the session ended, and how to look up the rest. You see the brief first and can edit it.

The brief is put together from the transcript without calling a model. Things that look like
credentials are masked, but check it yourself: it goes to the new agent's provider.

## Let your agents search

```bash
agentseek skill install             # shows where it will go and asks; or use -a claude
```

With it, "how did we fix this last time?" works from inside any of them, whichever agent did the
work. It is installed for your whole account, never into a project:

| Agents | Folder |
|---|---|
| Claude Code | `~/.claude/skills/` |
| Codex, OpenCode, Command Code, DeepSeek Harness, Gemini CLI, Copilot CLI, Cursor, Pi, Droid | `~/.agents/skills/` |
| Hermes | `~/.hermes/skills/` |

The middle row is one shared copy, so installing it for one of those agents makes it available to
all of them. Hermes can use the skill, but its own sessions are not searched.

## Finding sessions by file

`--file` lists sessions that edited the file first, then ones that only mention it. Edits are
recognised in Claude Code, Codex, OpenCode and Command Code, and on a best-effort basis in the
others. A change made by a shell command such as `sed` counts as a mention.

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

If an agent's sessions look wrong or are missing, run `agentseek doctor` and
[open an issue](https://github.com/ahmadbilaldev/agentseek/issues).

## How it works

There is no index to build or keep fresh. Each search lists the session files for
every agent, skips the ones that can't contain your words, parses the rest and sorts
by recency. A few hundred sessions take about a second; the picker keeps what it has
already read in memory, so it gets faster as you type.

## Privacy

`agentseek` only reads files under your home folder. It never changes an agent's sessions,
makes no network requests and collects nothing. It writes in two places, both at your request:
moved folders you confirm go in `~/.config/agentseek/moved.json`, and `skill install` adds
`agentseek/SKILL.md` to the global skills folders listed above. Continuing a session sends its brief to the
agent you pick.

## Adding an agent

An agent is one object in [`src/adapters.mjs`](src/adapters.mjs) with these functions:

```js
{
  id: 'myagent', name: 'My Agent', color: 141,
  list()            // -> [{ path, mtime, read() }], cheap, no parsing
  parse(ref, text)  // -> { id, cwd, title, messages }
  resume(session)   // -> ['myagent', '--resume', session.id]
  start(prompt)     // -> ['myagent', prompt], optional: lets sessions continue in it
  skills()          // -> the global skills folder it reads, optional
}
```

`npm test` runs every adapter against a small fixture; add one in `test/fixtures.mjs`.

Pull requests for new agents and format fixes are welcome.

## License

[MIT](LICENSE)
