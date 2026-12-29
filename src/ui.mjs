import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { adapters } from './adapters.mjs';
import { around, brief } from './brief.mjs';
import { findMoved, remember, whereIs } from './moved.mjs';
import { onPath, tilde } from './util.mjs';

const color = !process.env.NO_COLOR && (process.stdout.isTTY || !!process.env.FORCE_COLOR);
const wrap = (open, close) => (s) => (color ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));
export const bold = wrap(1, 22);
export const dim = wrap(2, 22);
export const inverse = wrap(7, 27);
export const fg = (n) => wrap(`38;5;${n}`, 39);
const hl = wrap('1;38;5;221', '22;39');
export const badge = (a) => (color ? `\x1b[48;5;${a.color};38;5;16m ${a.name} \x1b[0m` : `[${a.name}]`);

export function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toISOString().slice(0, 10);
}

const stamp = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
// Terminal cells, not code units: CJK and emoji take two.
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
const cw = (ch) => (WIDE.test(ch) ? 2 : /[̀-ͯ​-‍️]/.test(ch) ? 0 : 1);
export const wid = (s) => { let n = 0; for (const ch of s) n += cw(ch); return n; };
const cut = (s, n) => {
  if (n <= 0) return '';
  if (wid(s) <= n) return s;
  let out = '', w = 0;
  for (const ch of s) { if (w + cw(ch) > n - 1) break; out += ch; w += cw(ch); }
  return out + '…';
};
/** Clip a line that may contain colour codes to `n` cells, so nothing ever wraps. */
function clip(line, n) {
  let out = '', w = 0, i = 0;
  while (i < line.length) {
    const m = line[i] === '\x1b' && /^\x1b\[[0-9;]*m/.exec(line.slice(i, i + 20));
    if (m) { out += m[0]; i += m[0].length; continue; }
    const ch = String.fromCodePoint(line.codePointAt(i));
    if (w + cw(ch) > n) return out + '\x1b[0m';
    out += ch; w += cw(ch); i += ch.length;
  }
  return out;
}
const oneLine = (s) => s.replace(/\s+/g, ' ').trim();

export function highlighter(terms) {
  if (!terms.length) return (s) => s;
  const re = new RegExp(terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  return (s) => s.replace(re, (m) => hl(m));
}

const quote = (a) => (/^[\w@%+=:,./~-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
export function resumeCommand(s) {
  const dir = whereIs(s.cwd) ?? s.cwd;
  const argv = s.agent.resume?.(s, dir);
  return argv ? inFolder(dir, argv) : null;
}
function inFolder(dir, argv) {
  const cmd = argv.map(quote).join(' ');
  if (!dir) return cmd;
  const short = tilde(dir);
  return `cd ${quote(short) === short ? short : quote(dir)} && ${cmd}`;
}

const who = (role) => (role === 'user' ? 'you' : role === 'tool' ? 'tool' : 'ai');
const roleTag = (role, s) => (role === 'user' ? fg(114) : role === 'tool' ? fg(245) : fg(s.agent.color))(who(role).padEnd(4));

/** The lines shown under a result: matching snippets, or the opening prompts when there's no query. */
function previewLines(r, mark, max, width) {
  const hits = r.hits.length
    ? r.hits
    : r.session.messages.filter((m) => m.role === 'user').slice(0, max).map((m) => ({ role: m.role, text: oneLine(m.text) }));
  const lines = hits.slice(0, max).map((h) => `${roleTag(h.role, r.session)} ${mark(cut(h.text, width - 6))}`);
  if (r.hits.length > max) lines.push(dim(`     +${r.hits.length - max} more matching messages`));
  return lines;
}

const meta = (r) => {
  const s = r.session;
  return [
    ago(s.updated), tilde(s.cwd) || 'unknown folder',
    ...(r.file ? [r.file === 'edited' ? 'edited this file' : 'mentions this file'] : []),
    ...(s.automated ? [s.automated] : []),
    r.count ? `${r.count} matching message${r.count > 1 ? 's' : ''}` : `${s.messages.length} messages`,
  ];
};
const times = (r) => (r.same ? ` ×${r.same.length + 1}` : '');

export function printResults(results, terms) {
  const mark = highlighter(terms);
  const width = Math.min(process.stdout.columns || 100, 140);
  for (const r of results) {
    const s = r.session;
    console.log(`${badge(s.agent)} ${bold(mark(cut(oneLine(s.title), width - s.agent.name.length - 4 - times(r).length)))}${dim(times(r))}`);
    console.log(`  ${dim(meta(r).join(' · '))}`);
    for (const l of previewLines(r, mark, 3, width - 2)) console.log(`  ${l}`);
    const cmd = resumeCommand(s);
    console.log(`  ${dim('$ ' + (cmd ?? `agentseek show ${s.id}`))}\n`);
  }
}

/** Was there a message in the last few minutes? Then it may be the conversation that is asking. */
export const activeNow = (s) => Date.now() - s.updated < 5 * 60_000;

/** Search results for an agent to read: short, no colour, full ids. */
export function compact(results) {
  return results.map((r) => {
    const s = r.session, about = [s.agent.name, new Date(s.updated).toISOString().slice(0, 10), tilde(s.cwd) || 'unknown folder'];
    if (r.file) about.push(r.file);
    if (activeNow(s)) about.push('active now, may be this conversation');
    if (r.same) about.push(`${r.same.length} more like it`);
    const lines = [s.id, `  ${cut(oneLine(s.title), 120)}`, `  ${about.join(' · ')}`];
    for (const h of r.hits.slice(0, 2)) lines.push(`  ${who(h.role)}: ${h.text}`);
    return lines.join('\n');
  }).join('\n\n') + '\n';
}

/** Only the messages near a match, each cut down to the part around it. */
export function excerpt(s, terms, { all = false } = {}) {
  const near = around(s, terms, { all });
  if (!near.length) return null;
  const mark = highlighter(terms);
  const out = [`${badge(s.agent)} ${bold(oneLine(s.title))}`, dim(`${tilde(s.cwd) || 'unknown folder'} · ${s.id}`)];
  let last = -1;
  for (const { i, hit } of near) {
    const m = s.messages[i], size = hit ? 1500 : 400;
    const low = m.text.toLowerCase(), at = Math.min(...terms.map((t) => low.indexOf(t)).filter((x) => x !== -1), m.text.length);
    const from = hit && at < m.text.length ? Math.max(0, at - 500) : 0;
    const body = `${from ? '… ' : ''}${m.text.slice(from, from + size)}${from + size < m.text.length ? ' …' : ''}`;
    if (s.messages.slice(last + 1, i).some((x) => all || x.role !== 'tool')) out.push('', dim('[…]'));
    out.push('', `${roleTag(m.role, s).trimEnd()}${m.ts ? dim(' · ' + stamp(m.ts)) : ''}`, mark(body));
    last = i;
  }
  return out.join('\n') + '\n';
}

export const transcript = (s, opts) => transcriptAt(s, opts).text;

/** The transcript, and the line where message number `at` first mentions a term. */
function transcriptAt(s, { all = false, terms = [], at } = {}) {
  let line = 1;
  const mark = highlighter(terms);
  const out = [`${badge(s.agent)} ${bold(oneLine(s.title))}`, dim(`${tilde(s.cwd) || 'unknown folder'} · ${stamp(s.started)} → ${stamp(s.updated)} · ${s.id}`)];
  const cmd = resumeCommand(s);
  if (cmd) out.push(dim(`$ ${cmd}`));
  for (const [i, m] of s.messages.entries()) {
    if (m.role === 'tool' && !all) continue;
    const head = `${roleTag(m.role, s).trimEnd()}${m.ts ? dim(' · ' + stamp(m.ts)) : ''}`;
    const body = m.role === 'tool' ? dim(cut(m.text, 600)) : mark(m.text);
    if (i === at) {
      const low = m.text.toLowerCase(), first = Math.min(...terms.map((t) => low.indexOf(t)).filter((x) => x !== -1), m.text.length);
      const into = m.role === 'tool' || first === m.text.length ? 0 : m.text.slice(0, first).split('\n').length - 1;
      line = out.join('\n').split('\n').length + 2 + (into > 3 ? into - 1 : 0); // the heading, or just above a match further down
    }
    out.push('', `${fg(m.role === 'user' ? 114 : m.role === 'tool' ? 245 : s.agent.color)('▌')} ${head}`, body);
  }
  return { text: out.join('\n') + '\n', line };
}

/** Print through `less` when interactive, straight to stdout otherwise. */
export function page(text) {
  if (!process.stdout.isTTY) return void process.stdout.write(text);
  const r = spawnSync('less', ['-R', '-F', '-X'], { input: text, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.error) process.stdout.write(text);
}

/** Ask one line on the terminal; null when the user backs out with ctrl-c or ctrl-d. */
const ask = (question) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  let answer = null;
  rl.on('SIGINT', () => { process.stderr.write('\n'); rl.close(); });
  rl.on('close', () => resolve(answer));
  rl.question(question, (a) => { answer = a.trim(); rl.close(); });
});
const interactive = () => !!(process.stdin.isTTY && process.stderr.isTTY);

/** Let the user pick some of `items` ({ name, note }) by number. Null when they back out. */
export async function choose(question, items) {
  console.error(question);
  items.forEach((it, i) => console.error(`  ${fg(221)(i + 1)}  ${it.name}\n     ${dim(it.note)}`));
  for (;;) {
    const a = await ask(`${items.length > 1 ? 'Numbers like 1,2, or enter for all' : 'Enter to install'} ${dim('(ctrl-c cancels)')} `);
    if (a === null) return null;
    if (a === '' || /^all$/i.test(a)) return items;
    const picked = a.split(/[\s,]+/).filter(Boolean).map((n) => (/^\d+$/.test(n) ? items[n - 1] : undefined));
    if (picked.length && picked.every(Boolean)) return [...new Set(picked)];
    console.error(`"${a}" isn't one of the choices.`);
  }
}

/** The folder to open a session in: { dir } (undefined means the current one), or null if the user backed out. */
async function folderFor(s) {
  const now = whereIs(s.cwd);
  if (now || !s.cwd) return { dir: now };
  console.error(`${bold(tilde(s.cwd))} no longer exists.`);
  if (!interactive()) { console.error(dim('Using the current folder.')); return {}; }
  process.stderr.write(dim('Looking for where it went…'));
  const found = findMoved(s.cwd);
  process.stderr.write('\r\x1b[K');
  const here = tilde(process.cwd());
  console.error(found.length ? 'It may have moved. Open the session in:' : "Couldn't find where it went. Open the session in:");
  found.forEach((f, i) => console.error(`  ${fg(221)(i + 1)}  ${tilde(f.dir)}`));
  console.error(`  ${fg(221)(found.length + 1)}  ${here} ${dim('(current folder)')}`);
  for (;;) {
    const a = await ask(`Number or a path ${dim('[1]')} `);
    if (a === null) return null;
    const n = a === '' ? 1 : /^\d+$/.test(a) ? +a : 0;
    if (n >= 1 && n <= found.length) { remember(found[n - 1].from, found[n - 1].to); return { dir: found[n - 1].dir }; }
    if (n === found.length + 1) return {};
    const typed = n || /^\d+$/.test(a) ? '' : path.resolve(a.replace(/^~(?=\/|$)/, os.homedir()));
    if (typed && fs.existsSync(typed) && fs.statSync(typed).isDirectory()) { remember(s.cwd, typed); return { dir: typed }; }
    console.error(`No folder at "${a}".`);
  }
}

function launch(argv, dir, shown = argv) {
  console.error(dim(`$ ${inFolder(dir, shown)}`));
  const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, stdio: 'inherit' });
  if (r.error?.code === 'ENOENT') { console.error(`Can't open it: \`${argv[0]}\` isn't on your PATH.`); return false; }
  if (r.error) { console.error(`Can't open it: ${r.error.message}`); return false; }
  process.exitCode = r.status ?? 0;
  return true;
}

export async function runResume(s) {
  if (!s.agent.resume) return false;
  const at = await folderFor(s);
  if (!at) return false;
  return launch(s.agent.resume(s, at.dir), at.dir);
}

/** Agents that can take a session over: installed, and able to start with a prompt. The session's own agent goes last. */
export const successors = (s) => adapters
  .filter((a) => a.start && onPath(a.start('')[0]))
  .sort((a, b) => (a === s.agent) - (b === s.agent));

async function startIn(agent, s, text) {
  const at = await folderFor(s);
  if (!at) return false;
  const argv = agent.start(text);
  return launch(argv, at.dir, argv.map((a) => (a === text ? '<brief>' : a)));
}

/** Let the user change some text in their editor. Returns it unchanged if the editor fails. */
function editText(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentseek-'));
  const file = path.join(dir, 'brief.md');
  try {
    fs.writeFileSync(file, text, { mode: 0o600 });
    const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
    const r = spawnSync('/bin/sh', ['-c', `${editor} "$1"`, 'sh', file], { stdio: 'inherit' });
    return r.status === 0 ? fs.readFileSync(file, 'utf8') : text;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** `agentseek continue`: show the brief, confirm, then open the other agent with it. */
export async function runContinue(s, agent, { yes = false } = {}) {
  const options = successors(s);
  if (!agent) {
    if (!options.length) throw new Error('No installed agent can take this session over.');
    console.error(`Continue ${bold(cut(oneLine(s.title), 60))} ${dim(`(${s.agent.name})`)} in:`);
    options.forEach((a, i) => console.error(`  ${fg(221)(i + 1)}  ${a.name}${a === s.agent ? dim(' (new session)') : ''}`));
    const a = await ask(`Number ${dim('[1]')} `);
    if (a === null) return false;
    agent = options[a === '' ? 0 : +a - 1];
    if (!agent) throw new Error(`"${a}" isn't one of the choices.`);
  }
  let text = brief(s);
  while (!yes) {
    console.error(`\n${dim('─'.repeat(40))}\n${text}${dim('─'.repeat(40))}`);
    const a = await ask(`Send this to ${bold(agent.name)}? ${dim('[Y]es, [e]dit, [n]o')} `);
    if (a === null || /^n/i.test(a)) return false;
    if (a === '' || /^y/i.test(a)) break;
    if (/^e/i.test(a)) text = editText(text);
  }
  if (!text.trim()) throw new Error('The brief is empty, so nothing was started.');
  return startIn(agent, s, text);
}

/** Copy text: a clipboard tool when there is one, otherwise ask the terminal to (which also works over SSH). */
function copy(text) {
  const tools = [['pbcopy'], ['wl-copy'], ['xclip', '-selection', 'clipboard'], ['clip.exe']];
  if (!process.env.SSH_CONNECTION) {
    for (const [cmd, ...args] of tools) {
      const r = spawnSync(cmd, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'], timeout: 2000 });
      if (!r.error && r.status === 0) return;
    }
  }
  process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
}

/**
 * Full-screen picker with live search. `run(query, signal, agent, cap, automated)` returns results (or null if aborted).
 * Resolves when the user quits or resumes a session.
 */
export function picker(run, { query = '', all = false, automated = false, toTerms, agents = [], page = 100 } = {}) {
  const out = process.stdout, inp = process.stdin;
  let results = [], terms = [], shown = null, sel = 0, top = 0, note = '', busy = false, ctl = null, timer = null;
  let only = -1; // index into `agents`, or -1 for all of them
  let cap = page; // how many sessions to load; grows when you scroll past the end
  let rows = []; // what the list shows: results, plus the members of any opened group
  const open = new Set(); // keys of opened groups
  let menu = null; // the "continue in" screen: { s, options, at, text }
  const rebuild = () => { rows = results.flatMap((r) => (r.same && open.has(r.key) ? [r, ...r.same.map((c) => ({ ...c, parent: r }))] : [r])); };
  const nameW = Math.max(0, ...agents.map((a) => a.name.length));
  const enter = () => { out.write('\x1b[?1049h\x1b[?25l'); inp.setRawMode(true); inp.resume(); };
  const leave = () => { inp.setRawMode(false); inp.pause(); out.write('\x1b[?25h\x1b[?1049l'); };

  const put = (lines, W, H) => out.write('\x1b[H' + lines.slice(0, H).map((l) => clip(l, W) + '\x1b[K').join('\n') + '\x1b[J');
  const drawMenu = (W, H) => {
    const { s, options, at, text } = menu;
    const lines = [` Continue ${bold(cut(oneLine(s.title), Math.max(10, W - 40)))} ${dim(`(${s.agent.name})`)} in:`, ''];
    options.forEach((a, i) => lines.push(`${i === at ? fg(221)(' ❯ ') : '   '}${i === at ? bold(a.name) : a.name}${a === s.agent ? dim(' (new session)') : ''}`));
    lines.push('', dim(`── what it will be told · about ${Math.max(1, Math.round(text.length / 400)) / 10}k tokens `.padEnd(W, '─')));
    for (const l of text.trimEnd().split('\n')) lines.push(` ${l}`);
    if (lines.length > H - 1) { lines.length = Math.max(1, H - 2); lines.push(dim(' … press e to see all of it')); }
    while (lines.length < H - 1) lines.push('');
    lines.push(dim(' ↑↓ choose   ⏎ start   e read or edit   esc back'));
    put(lines, W, H);
  };

  const draw = () => {
    const W = out.columns || 100, H = out.rows || 30;
    if (menu) return drawMenu(W, H);
    const mark = highlighter(terms);
    const previewH = H < 12 ? Math.max(0, H - 6) : Math.min(9, Math.max(4, Math.floor(H / 3)));
    const listH = Math.max(1, H - previewH - 4);
    sel = Math.min(Math.max(0, rows.length - 1), Math.max(0, sel));
    if (sel < top) top = sel;
    if (sel >= top + listH) top = sel - listH + 1;
    const status = busy ? 'searching…' : `${results.length}${results.more ? '+' : ''} session${results.length === 1 ? '' : 's'}`
      + (automated ? ' · with automated' : results.hidden ? ` · ${results.hidden}${results.more ? '+' : ''} automated hidden` : '');
    const room = Math.max(8, W - 40);
    const q = wid(query) > room ? '…' + [...query].slice(-room + 1).join('') : query;
    const scope = only < 0 ? '' : `${badge(agents[only])} `;
    const lines = [`${bold(fg(221)(' agentseek ❯'))} ${q}${inverse(' ')} ${query ? '' : dim('type to search  ')}${scope}${dim('· ' + status)}`, ''];
    for (let i = top; i < Math.min(rows.length, top + listH); i++) {
      const r = rows[i], s = r.session, tree = r.parent ? '└ ' : '';
      const fold = r.same ? `${times(r)} ${open.has(r.key) ? '▾' : '▸'}` : '';
      const where = s.cwd ? cut(tilde(s.cwd).split('/').slice(-2).join('/'), 28) : '';
      const right = W < 56 ? '' : W < 76 || !where ? ago(s.updated) : `${ago(s.updated)} · ${where}`;
      const title = cut(oneLine(s.title), W - nameW - wid(right) - 9 - tree.length - wid(fold));
      const pad = ' '.repeat(Math.max(1, W - nameW - wid(title) - wid(right) - 8 - tree.length - wid(fold)));
      const name = fg(s.agent.color)(s.agent.name.padEnd(nameW));
      lines.push(i === sel ? `${fg(221)('❯')} ${name}  ${dim(tree)}${bold(mark(title))}${fg(221)(fold)}${pad}${right} ` : `  ${name}  ${dim(tree)}${mark(title)}${fg(221)(fold)}${pad}${dim(right)} `);
    }
    if (!results.length && !busy) lines.push(dim(`  No ${only < 0 ? '' : agents[only].name + ' '}sessions${shown ? ` match “${cut(shown, W - 30)}”` : ''}.`));
    if (!results.length && !busy && results.hidden) lines.push(dim(`  ${results.hidden} automated or temp-folder ${results.hidden === 1 ? 'session does' : 'sessions do'}. Press ctrl-t to show ${results.hidden === 1 ? 'it' : 'them'}.`));
    while (lines.length < listH + 2) lines.push('');
    lines.push(dim('─'.repeat(W)));
    const r = rows[sel];
    if (r && previewH > 0) {
      lines.push(` ${dim(cut(meta(r).join(' · ') + ' · ' + r.session.id, W - 2))}`);
      for (const l of previewLines(r, mark, previewH - 2, W - 2)) lines.push(` ${l}`);
    }
    lines.length = Math.min(lines.length, H - 1);
    while (lines.length < H - 1) lines.push('');
    const keys = W < 80
      ? '⏎ resume  tab view  ^o continue in…  esc quit'
      : `${W < 118 ? '' : 'type to search   ↑↓ move   '}⏎ resume   tab view   ^o continue in…   ${r?.same || r?.parent ? '→← group   ' : ''}${agents.length > 1 ? '^a agent   ' : ''}^t automated   ^y copy   esc quit`;
    lines.push(note ? fg(221)(' ' + note) : dim(' ' + keys));
    put(lines, W, H);
    note = '';
  };

  let running = Promise.resolve();
  const refresh = (keep = false) => (running = (async () => {
    clearTimeout(timer); timer = null;
    ctl?.abort();
    const mine = (ctl = new AbortController()), q = query;
    busy = true;
    draw();
    let res = null;
    try { res = await run(q, mine.signal, only < 0 ? null : agents[only], cap, automated); } catch (e) { if (!mine.signal.aborted) note = e.message; }
    if (mine.signal.aborted) return;
    busy = false;
    if (res) { results = res; rebuild(); terms = toTerms(q); shown = q; if (!keep) { sel = top = 0; } }
    draw();
  })());
  const edit = (next) => { query = next; cap = page; clearTimeout(timer); timer = setTimeout(refresh, 120); };
  // Acting on a row waits for the search that matches what is typed, so ⏎ never hits a stale list.
  const settled = async () => { if (timer) await refresh(); else if (busy) await running; return rows[sel]?.session; };

  // One read can carry several keys (key repeat, slow links) or a paste.
  const KEY = /\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Za-z]|[\x00-\x1f\x7f]/g;
  const NAV = {
    '\x1b[A': -1, '\x1bOA': -1, '\x10': -1, '\x1b[B': 1, '\x1bOB': 1, '\x0e': 1,
    '\x1b[H': -Infinity, '\x1b[1~': -Infinity, '\x1b[7~': -Infinity, '\x1bOH': -Infinity,
    '\x1b[F': Infinity, '\x1b[4~': Infinity, '\x1b[8~': Infinity, '\x1bOF': Infinity,
  };

  return new Promise((resolve) => {
    let over = false;
    const done = async (fn) => { if (over) return; over = true; ctl?.abort(); clearTimeout(timer); inp.off('data', onData); out.off('resize', draw); leave(); try { await fn?.(); } catch (e) { console.error(e?.message ?? e); process.exitCode = 1; } resolve(); };
    const fail = (e) => done(() => { console.error(e?.stack ?? e); process.exitCode = 1; });
    const move = (d) => {
      const pageRows = Math.max(1, (out.rows || 30) - 14);
      const step = d === 'up' ? -pageRows : d === 'down' ? pageRows : d;
      const wanted = sel + step;
      sel = Math.min(Math.max(0, rows.length - 1), Math.max(0, wanted));
      if (wanted >= rows.length && results.more && !busy) { cap += page; sel = rows.length; refresh(true); }
    };
    const menuKey = (k) => {
      const { s, options } = menu;
      if (k === '\x03') return done();
      if (k === '\x1b') menu = null;
      else if (k in NAV) menu.at = Math.min(options.length - 1, Math.max(0, menu.at + NAV[k]));
      else if (k === 'e') { leave(); try { menu.text = editText(menu.text); } finally { enter(); } }
      else if (k === '\r' && menu.text.trim()) {
        const { at, text } = menu;
        return done(async () => { if (!(await startIn(options[at], s, text))) process.exitCode ||= 1; });
      }
      draw();
    };
    const key = async (k) => {
      if (menu) return menuKey(k);
      if (k === '\x1b' || k === '\x03') return done();
      if (k in NAV) move(NAV[k]);
      else if (k === '\x1b[5~') move('up');
      else if (k === '\x1b[6~') move('down');
      else if (k === '\r') {
        const s = await settled();
        if (s?.agent.resume?.(s)) return done(async () => { if (!(await runResume(s))) process.exitCode ||= 1; });
        if (s) note = `${s.agent.name} has no resume command; press tab to read it.`;
      } else if (k === '\t') {
        const s = await settled();
        if (s && !over) {
          const { text, line } = transcriptAt(s, { all, terms, at: rows[sel].hits[0]?.i });
          leave();
          spawnSync('less', ['-R', ...(line > 1 ? [`+${line}g`] : [])], { input: text, stdio: ['pipe', 'inherit', 'inherit'] });
          enter();
        }
      } else if (k === '\x19') {
        const s = await settled();
        if (s) {
          const cmd = resumeCommand(s) ?? `agentseek show ${s.id}`;
          copy(cmd);
          note = `Copied: ${cmd}`;
        }
      } else if (k === '\x0f') {
        const s = await settled();
        if (s && !over) {
          const options = successors(s);
          if (options.length) menu = { s, options, at: 0, text: brief(s) };
          else note = 'No installed agent can take this session over.';
        }
      } else if (k === '\x14') { automated = !automated; cap = page; refresh(); return;
      } else if (k === '\x1b[C' || k === '\x1bOC') {
        const r = rows[sel];
        if (r?.same) { open.add(r.key); rebuild(); }
      } else if (k === '\x1b[D' || k === '\x1bOD') {
        const r = rows[sel], head = r?.parent ?? r;
        if (head?.same) { open.delete(head.key); rebuild(); sel = rows.indexOf(head); }
      } else if (k === '\x7f' || k === '\b') edit([...query].slice(0, -1).join(''));
      else if (k === '\x15') edit('');
      else if (k === '\x17') edit(query.replace(/\S*\s*$/, ''));
      else if (k === '\x01' && agents.length > 1) { only = only + 1 >= agents.length ? -1 : only + 1; cap = page; refresh(); return; }
      else if (k >= ' ' && k[0] !== '\x1b') edit(query + k);
      if (!over) draw();
    };
    let queue = Promise.resolve();
    const onData = (buf) => {
      const chunk = buf.toString();
      const text = chunk.replace(KEY, '');
      // Text arriving together with a newline is a paste, not typing followed by ⏎.
      const keys = text && /[\r\n]/.test(chunk) ? [text] : chunk.match(new RegExp(`${KEY.source}|[^\\x00-\\x1f\\x7f]+`, 'g')) ?? [];
      for (const k of keys) queue = queue.then(() => (over ? null : key(k))).catch(fail);
    };
    enter();
    inp.on('data', onData);
    out.on('resize', draw);
    refresh().catch(fail);
  });
}
