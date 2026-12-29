#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

// Node 22 prints an ExperimentalWarning the first time node:sqlite loads; it would land in the middle of the picker.
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...rest) => (String(w?.message ?? w).includes('SQLite') ? undefined : emitWarning.call(process, w, ...rest));

import { adapters } from '../src/adapters.mjs';
import { search, find, inventory, checkup, since, terms, pickAdapters } from '../src/search.mjs';
import { printResults, picker, transcript, excerpt, compact, activeNow, page, resumeCommand, runResume, runContinue, choose, bold, dim, fg, ago } from '../src/ui.mjs';
import { brief, self } from '../src/brief.mjs';
import { skillText, installSkill, uninstallSkill, skillAgents, skillPlaces } from '../src/skill.mjs';
import { home, tilde } from '../src/util.mjs';

const HELP = `${bold('agentseek')}  search every coding-agent session on your machine, resume it in any agent

${bold('Usage')}
  agentseek [query...]       search sessions (no query: most recent sessions)
  agentseek show <id>        print a session transcript (id or unique prefix)
  agentseek resume <id>      reopen a session in its agent, in its folder
  agentseek continue <id>    carry a session on in another agent
  agentseek agents           which agents were found, and how many sessions
  agentseek doctor           check that every session can be read
  agentseek skill install    teach your agents to search past sessions (also: uninstall)

${bold('Query')}
  Words are AND-ed and case-insensitive. Use "double quotes" for an exact phrase.

${bold('Options')}
  -a, --agent <name>         only these agents (repeatable or comma-separated)
  -p, --project <text>       only sessions whose folder contains this text
  -s, --since <when>         only sessions touched since 12h, 7d, 2w, 3m or a date
  -f, --file <path>          only sessions that edited or mention this file
  -n, --limit <n>            max sessions (default 30; the picker loads more as you scroll)
      --all                  also search tool calls and tool output
      --automated            include sessions you didn't start, and ones run in temp folders
      --around <text>        with show: only the messages near this text
      --in <agent>           with continue: the agent to continue in
      --print                with continue: print the brief instead of opening the agent
  -y, --yes                  with continue or skill install: don't ask first
      --plain                print results instead of opening the picker
      --brief                short plain results, for agents to read
      --json                 machine-readable output
  -v, --version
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
      file: { type: 'string', short: 'f' },
      automated: { type: 'boolean' },
      around: { type: 'string' },
      in: { type: 'string' },
      print: { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      brief: { type: 'boolean' },
      plain: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (o.help) return void process.stdout.write(HELP);
  if (o.version) return void console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  // --brief always searches, so an agent looking for "skill install" can't run it by accident.
  const [cmd, ...rest] = o.brief ? ['search', ...positionals] : positionals;

  if (cmd === 'agents' && !rest.length) {
    const rows = await inventory();
    if (o.json) return void console.log(JSON.stringify(rows.map((r) => ({ agent: r.agent.id, name: r.agent.name, sessions: r.count, latest: r.latest || null })), null, 2));
    for (const r of rows.sort((a, b) => b.count - a.count)) {
      const name = fg(r.agent.color)(r.agent.name.padEnd(17));
      console.log(r.count ? `${fg(114)('●')} ${name} ${String(r.count).padStart(5)} session${r.count === 1 ? ' ' : 's'}   ${dim('last ' + ago(r.latest))}` : dim(`○ ${r.agent.name.padEnd(17)}     – not found`));
    }
    return;
  }

  if (cmd === 'doctor' && !rest.length) {
    const rows = await checkup({ agents: o.agent });
    if (rows.some((r) => r.failed.length)) process.exitCode = 1;
    if (o.json) return void console.log(JSON.stringify(rows.map(({ agent, ...r }) => ({ agent: agent.id, ...r })), null, 2));
    for (const r of rows) {
      const bad = r.failed.length;
      console.log(`${fg(bad ? 203 : 114)('●')} ${fg(r.agent.color)(r.agent.name.padEnd(17))} ${String(r.ok).padStart(5)} readable${r.empty ? dim(`, ${r.empty} with no messages`) : ''}${bad ? `, ${bad} failed` : ''}`);
      for (const f of r.failed.slice(0, 5)) console.log(dim(`    ${tilde(f.path)}: ${f.error}`));
      if (bad > 5) console.log(dim(`    and ${bad - 5} more`));
    }
    if (!rows.length) console.log('No sessions found.');
    return;
  }

  if (cmd === 'skill' && !rest.length) return void process.stdout.write(skillText());
  if (cmd === 'skill' && rest.length === 1 && (rest[0] === 'install' || rest[0] === 'uninstall')) {
    const remove = rest[0] === 'uninstall';
    let agents = pickAdapters(o.agent, skillAgents);
    if (!o.agent && !remove) {
      const used = new Set((await inventory()).filter((r) => r.count).map((r) => r.agent));
      agents = agents.filter((a) => (a.installed ? a.installed() : used.has(a)));
    }
    let places = skillPlaces(agents);
    // This writes into other tools' folders, so the user says where: by picking, with --agent, or with --yes.
    if (!remove && places.length && !o.agent && !o.yes) {
      if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error(`Say which agents with --agent (found: ${agents.map((a) => a.id).join(', ')}), or use --yes for all of them.`);
      places = await choose('Install the agentseek skill for:', places.map((p) => ({ ...p, note: tilde(p.path) })));
      if (!places) { process.exitCode = 1; return; }
    }
    const done = (remove ? uninstallSkill : installSkill)(places);
    for (const d of done) console.log(remove ? `removed ${tilde(d.path)}` : `${d.name}: ${d.note} ${dim(tilde(d.path))}`);
    if (done.some((d) => d.agents.some((a) => a.skills() === home('.agents', 'skills')))) console.log(dim('~/.agents/skills is shared: every agent that reads it is affected, not only the ones named.'));
    if (!done.length) console.log(remove ? 'It was not installed.' : 'No agents found to install it for. Name one with --agent.');
    if (done.some((d) => /^(failed|skipped)/.test(d.note))) process.exitCode = 1;
    return;
  }

  const byId = cmd === 'show' || cmd === 'resume' || cmd === 'continue';
  if (byId && !rest.length) throw new Error(`Usage: agentseek ${cmd} <id>`);
  if (byId && rest.length === 1) {
    const found = await find(rest[0], { agents: o.agent });
    if (!found.length) throw new Error(`No session with id "${rest[0]}".`);
    if (found.length > 1) throw new Error(`"${rest[0]}" matches ${found.length} sessions:\n` + found.map((s) => `  ${s.agent.id}  ${s.id}  ${s.title.slice(0, 60)}`).join('\n'));
    if (cmd === 'resume') { if (!(await runResume(found[0]))) process.exitCode ||= 1; return; }
    if (cmd === 'continue') {
      if (o.print) return void process.stdout.write(brief(found[0]));
      const into = o.in ? pickAdapters([o.in]) : [];
      if (into.length > 1) throw new Error(`"${o.in}" matches ${into.map((a) => a.id).join(', ')}. Pick one.`);
      if (into[0] && !into[0].start) throw new Error(`${into[0].name} can't be started with a prompt.`);
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('continue opens an agent, so it needs a terminal. Use --print to get the brief.');
      if (!(await runContinue(found[0], into[0], { yes: o.yes }))) process.exitCode ||= 1;
      return;
    }
    if (o.around != null) {
      const text = excerpt(found[0], terms(o.around), { all: o.all });
      if (!text) throw new Error(`Nothing in that session matches "${o.around}".${o.all ? '' : ' Add --all to look in tool calls too.'}`);
      return page(text);
    }
    if (o.json) return void console.log(JSON.stringify(toJson({ session: found[0], hits: [], count: 0 }, true), null, 2));
    return page(transcript(found[0], { all: o.all }));
  }

  const query = (cmd === 'search' ? rest : positionals).join(' ');
  if (o.limit != null && !(parseInt(o.limit, 10) > 0)) throw new Error(`--limit needs a positive number, got "${o.limit}".`);
  const limit = o.limit != null ? parseInt(o.limit, 10) : null;
  const opts = { agents: o.agent, project: o.project, cutoff: since(o.since), limit: limit ?? 30, all: o.all, file: o.file, automated: o.automated, group: !o.json };
  if (o.brief) {
    // An agent asking about the past is itself in a session that contains the question. Sessions in
    // use right now go last, labelled, so they don't push out older ones; look a little further for those.
    const max = limit ?? 5;
    const results = await search(query, { ...opts, group: true, limit: max + 10 });
    results.sort((a, b) => activeNow(a.session) - activeNow(b.session));
    if (results.length > max) { results.length = max; results.more = true; }
    if (!results.length) { console.log(`No sessions match.${hiddenNote(results)}`); process.exitCode = 1; return; }
    process.stdout.write(compact(results));
    console.log(`\n${results.more ? 'There are more; add words or raise --limit. ' : ''}Read one: ${self()} show <id> --around "text"`);
    return;
  }
  if (!o.json && !o.plain && process.stdout.isTTY && process.stdin.isTTY) {
    // The picker scrolls, so it loads more by default; ctrl-a narrows to one of the agents that have sessions.
    const found = (await inventory()).filter((r) => r.count && pickAdapters(o.agent).includes(r.agent)).map((r) => r.agent);
    return picker((q, signal, agent, cap, automated) => search(q, { ...opts, automated, limit: cap, agents: agent ? [agent.id] : o.agent, signal }), { query, all: o.all, automated: o.automated, toTerms: terms, agents: found, page: limit ?? 100 });
  }

  const tty = process.stderr.isTTY && !o.json;
  let last = 0;
  const results = await search(query, {
    ...opts,
    onProgress: tty ? (n, total) => { if (Date.now() - last > 80) { last = Date.now(); process.stderr.write(`\r${dim(`searching ${n}/${total} sessions…`)}\x1b[K`); } } : undefined,
  });
  if (tty) process.stderr.write('\r\x1b[K');

  if (o.json) return void console.log(JSON.stringify(results.map((r) => toJson(r)), null, 2));
  if (!results.length) { console.error((query || o.file ? `No sessions match “${query || o.file}”.` : 'No sessions found. Run `agentseek agents` to see what was detected.') + hiddenNote(results)); process.exitCode = 1; return; }
  printResults(results, terms(query));
  if (results.hidden) console.error(dim(hiddenNote(results).trim()));
}

const hiddenNote = (r) => (r.hidden ? ` ${r.hidden}${r.more ? '+' : ''} automated or temp-folder session${r.hidden === 1 ? '' : 's'} hidden; add --automated to include them.` : '');

function toJson(r, withMessages = false) {
  const s = r.session;
  return {
    agent: s.agent.id, id: s.id, title: s.title, cwd: s.cwd ?? null, path: s.path ?? null,
    started: new Date(s.started).toISOString(), updated: new Date(s.updated).toISOString(),
    resume: resumeCommand(s), matches: r.hits.map(({ role, ts, text }) => ({ role, ts: ts ?? null, text })),
    files: s.files, ...(r.file ? { file: r.file } : {}), ...(s.automated ? { automated: s.automated } : {}),
    ...(withMessages ? { messages: s.messages } : {}),
  };
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
