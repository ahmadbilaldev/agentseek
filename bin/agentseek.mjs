#!/usr/bin/env node
import { parseArgs } from 'node:util';

// Node 22 prints an ExperimentalWarning the first time node:sqlite loads; it would land in the middle of the picker.
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...rest) => (String(w?.message ?? w).includes('SQLite') ? undefined : emitWarning.call(process, w, ...rest));

import { adapters } from '../src/adapters.mjs';
import { search, find, inventory, since, terms, pickAdapters } from '../src/search.mjs';
import { printResults, picker, transcript, page, resumeCommand, runResume, badge, bold, dim, fg, ago } from '../src/ui.mjs';
import { tilde } from '../src/util.mjs';

const HELP = `${bold('agentseek')}  search every coding-agent session on this machine

${bold('Usage')}
  agentseek [query...]       search sessions (no query: most recent sessions)
  agentseek show <id>        print a session transcript (id or unique prefix)
  agentseek resume <id>      reopen a session in its agent, in its folder
  agentseek agents           which agents were found, and how many sessions

${bold('Query')}
  Words are AND-ed and case-insensitive. Use "double quotes" for an exact phrase.

${bold('Options')}
  -a, --agent <name>         only these agents (repeatable or comma-separated)
  -p, --project <text>       only sessions whose folder contains this text
  -s, --since <when>         only sessions touched since 12h, 7d, 2w, 3m or a date
  -n, --limit <n>            max sessions (default 30; the picker loads more as you scroll)
      --all                  also search tool calls and tool output
      --plain                print results instead of opening the picker
      --json                 machine-readable output
  -h, --help

${bold('Agents')}  ${adapters.map((a) => a.id).join(', ')}
`;

async function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      agent: { type: 'string', short: 'a', multiple: true },
      project: { type: 'string', short: 'p' },
      since: { type: 'string', short: 's' },
      limit: { type: 'string', short: 'n' },
      all: { type: 'boolean' },
      plain: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (o.help) return void process.stdout.write(HELP);
  const [cmd, ...rest] = positionals;

  if (cmd === 'agents' && !rest.length) {
    const rows = await inventory();
    if (o.json) return void console.log(JSON.stringify(rows.map((r) => ({ agent: r.agent.id, name: r.agent.name, sessions: r.count, latest: r.latest || null })), null, 2));
    for (const r of rows.sort((a, b) => b.count - a.count)) {
      const name = fg(r.agent.color)(r.agent.name.padEnd(17));
      console.log(r.count ? `${fg(114)('●')} ${name} ${String(r.count).padStart(5)} session${r.count === 1 ? ' ' : 's'}   ${dim('last ' + ago(r.latest))}` : dim(`○ ${r.agent.name.padEnd(17)}     – not found`));
    }
    return;
  }

  if ((cmd === 'show' || cmd === 'resume') && !rest.length) throw new Error(`Usage: agentseek ${cmd} <id>`);
  if ((cmd === 'show' || cmd === 'resume') && rest.length === 1) {
    const found = await find(rest[0], { agents: o.agent });
    if (!found.length) throw new Error(`No session with id "${rest[0]}".`);
    if (found.length > 1) throw new Error(`"${rest[0]}" matches ${found.length} sessions:\n` + found.map((s) => `  ${s.agent.id}  ${s.id}  ${s.title.slice(0, 60)}`).join('\n'));
    if (cmd === 'resume') { if (!runResume(found[0])) process.exitCode ||= 1; return; }
    if (o.json) return void console.log(JSON.stringify(toJson({ session: found[0], hits: [], count: 0 }, true), null, 2));
    return page(transcript(found[0], { all: o.all }));
  }

  const query = (cmd === 'search' ? rest : positionals).join(' ');
  if (o.limit != null && !(parseInt(o.limit, 10) > 0)) throw new Error(`--limit needs a positive number, got "${o.limit}".`);
  const limit = o.limit != null ? parseInt(o.limit, 10) : null;
  const opts = { agents: o.agent, project: o.project, cutoff: since(o.since), limit: limit ?? 30, all: o.all };
  if (!o.json && !o.plain && process.stdout.isTTY && process.stdin.isTTY) {
    // The picker scrolls, so it loads more by default; ctrl-a narrows to one of the agents that have sessions.
    const found = (await inventory()).filter((r) => r.count && pickAdapters(o.agent).includes(r.agent)).map((r) => r.agent);
    return picker((q, signal, agent, cap) => search(q, { ...opts, limit: cap, agents: agent ? [agent.id] : o.agent, signal }), { query, all: o.all, toTerms: terms, agents: found, page: limit ?? 100 });
  }

  const tty = process.stderr.isTTY && !o.json;
  let last = 0;
  const results = await search(query, {
    ...opts,
    onProgress: tty ? (n, total) => { if (Date.now() - last > 80) { last = Date.now(); process.stderr.write(`\r${dim(`searching ${n}/${total} sessions…`)}\x1b[K`); } } : undefined,
  });
  if (tty) process.stderr.write('\r\x1b[K');

  if (o.json) return void console.log(JSON.stringify(results.map((r) => toJson(r)), null, 2));
  if (!results.length) { console.error(query ? `No sessions match “${query}”.` : 'No sessions found. Run `agentseek agents` to see what was detected.'); process.exitCode = 1; return; }
  printResults(results, terms(query));
}

function toJson(r, withMessages = false) {
  const s = r.session;
  return {
    agent: s.agent.id, id: s.id, title: s.title, cwd: s.cwd ?? null, path: s.path ?? null,
    started: new Date(s.started).toISOString(), updated: new Date(s.updated).toISOString(),
    resume: resumeCommand(s), matches: r.hits.map(({ role, ts, text }) => ({ role, ts: ts ?? null, text })),
    ...(withMessages ? { messages: s.messages } : {}),
  };
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
