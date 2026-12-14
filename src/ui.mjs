import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tilde } from './util.mjs';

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
  const argv = s.agent.resume?.(s);
  if (!argv) return null;
  const cmd = argv.map(quote).join(' ');
  if (!s.cwd) return cmd;
  const short = tilde(s.cwd);
  return `cd ${quote(short) === short ? short : quote(s.cwd)} && ${cmd}`;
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
  return [ago(s.updated), tilde(s.cwd) || 'unknown folder', r.count ? `${r.count} matching message${r.count > 1 ? 's' : ''}` : `${s.messages.length} messages`];
};

export function printResults(results, terms) {
  const mark = highlighter(terms);
  const width = Math.min(process.stdout.columns || 100, 140);
  for (const r of results) {
    const s = r.session;
    console.log(`${badge(s.agent)} ${bold(mark(cut(oneLine(s.title), width - s.agent.name.length - 4)))}`);
    console.log(`  ${dim(meta(r).join(' · '))}`);
    for (const l of previewLines(r, mark, 3, width - 2)) console.log(`  ${l}`);
    const cmd = resumeCommand(s);
    console.log(`  ${dim('$ ' + (cmd ?? `agentseek show ${s.id}`))}\n`);
  }
}

export function transcript(s, { all = false, terms = [] } = {}) {
  const mark = highlighter(terms);
  const out = [`${badge(s.agent)} ${bold(oneLine(s.title))}`, dim(`${tilde(s.cwd) || 'unknown folder'} · ${stamp(s.started)} → ${stamp(s.updated)} · ${s.id}`)];
  const cmd = resumeCommand(s);
  if (cmd) out.push(dim(`$ ${cmd}`));
  for (const m of s.messages) {
    if (m.role === 'tool' && !all) continue;
    const head = `${roleTag(m.role, s).trimEnd()}${m.ts ? dim(' · ' + stamp(m.ts)) : ''}`;
    const body = m.role === 'tool' ? dim(cut(m.text, 600)) : mark(m.text);
    out.push('', `${fg(m.role === 'user' ? 114 : m.role === 'tool' ? 245 : s.agent.color)('▌')} ${head}`, body);
  }
  return out.join('\n') + '\n';
}

/** Print through `less` when interactive, straight to stdout otherwise. */
export function page(text) {
  if (!process.stdout.isTTY) return void process.stdout.write(text);
  const r = spawnSync('less', ['-R', '-F', '-X'], { input: text, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.error) process.stdout.write(text);
}

export function runResume(s) {
  const argv = s.agent.resume?.(s);
  if (!argv) return false;
  const cwd = s.cwd && fs.existsSync(s.cwd) ? s.cwd : undefined;
  if (s.cwd && !cwd) console.error(dim(`${tilde(s.cwd)} no longer exists; resuming from the current folder.`));
  console.error(dim(`$ ${cwd || !s.cwd ? resumeCommand(s) : argv.map(quote).join(' ')}`));
  const r = spawnSync(argv[0], argv.slice(1), { cwd, stdio: 'inherit' });
  if (r.error?.code === 'ENOENT') { console.error(`Can't resume: \`${argv[0]}\` isn't on your PATH.`); return false; }
  process.exitCode = r.status ?? 0;
  return true;
}

/**
 * Full-screen picker with live search. `run(query, signal, agent, cap)` returns results (or null if aborted).
 * Resolves when the user quits or resumes a session.
 */
export function picker(run, { query = '', all = false, toTerms, agents = [], page = 100 } = {}) {
  const out = process.stdout, inp = process.stdin;
  let results = [], terms = [], shown = null, sel = 0, top = 0, note = '', busy = false, ctl = null, timer = null;
  let only = -1; // index into `agents`, or -1 for all of them
  let cap = page; // how many sessions to load; grows when you scroll past the end
  const nameW = Math.max(0, ...agents.map((a) => a.name.length));
  const enter = () => { out.write('\x1b[?1049h\x1b[?25l'); inp.setRawMode(true); inp.resume(); };
  const leave = () => { inp.setRawMode(false); inp.pause(); out.write('\x1b[?25h\x1b[?1049l'); };

  const draw = () => {
    const W = out.columns || 100, H = out.rows || 30;
    const mark = highlighter(terms);
    const previewH = H < 12 ? Math.max(0, H - 6) : Math.min(9, Math.max(4, Math.floor(H / 3)));
    const listH = Math.max(1, H - previewH - 4);
    sel = Math.min(Math.max(0, results.length - 1), Math.max(0, sel));
    if (sel < top) top = sel;
    if (sel >= top + listH) top = sel - listH + 1;
    const status = busy ? 'searching…' : `${results.length}${results.more ? '+' : ''} session${results.length === 1 ? '' : 's'}`;
    const room = Math.max(8, W - 40);
    const q = wid(query) > room ? '…' + [...query].slice(-room + 1).join('') : query;
    const scope = only < 0 ? '' : `${badge(agents[only])} `;
    const lines = [`${bold(fg(221)(' agentseek ❯'))} ${q}${inverse(' ')} ${query ? '' : dim('type to search  ')}${scope}${dim('· ' + status)}`, ''];
    for (let i = top; i < Math.min(results.length, top + listH); i++) {
      const s = results[i].session;
      const where = s.cwd ? cut(tilde(s.cwd).split('/').slice(-2).join('/'), 28) : '';
      const right = W < 56 ? '' : W < 76 || !where ? ago(s.updated) : `${ago(s.updated)} · ${where}`;
      const title = cut(oneLine(s.title), W - nameW - wid(right) - 9);
      const pad = ' '.repeat(Math.max(1, W - nameW - wid(title) - wid(right) - 8));
      const name = fg(s.agent.color)(s.agent.name.padEnd(nameW));
      lines.push(i === sel ? `${fg(221)('❯')} ${name}  ${bold(mark(title))}${pad}${right} ` : `  ${name}  ${mark(title)}${pad}${dim(right)} `);
    }
    if (!results.length && !busy) lines.push(dim(`  No ${only < 0 ? '' : agents[only].name + ' '}sessions${shown ? ` match “${cut(shown, W - 30)}”` : ''}.`));
    while (lines.length < listH + 2) lines.push('');
    lines.push(dim('─'.repeat(W)));
    const r = results[sel];
    if (r && previewH > 0) {
      lines.push(` ${dim(cut(meta(r).join(' · ') + ' · ' + r.session.id, W - 2))}`);
      for (const l of previewLines(r, mark, previewH - 2, W - 2)) lines.push(` ${l}`);
    }
    lines.length = Math.min(lines.length, H - 1);
    while (lines.length < H - 1) lines.push('');
    const keys = W < 80
      ? `⏎ resume  tab view  ${agents.length > 1 ? '^a agent  ' : ''}esc quit`
      : `type to search   ↑↓ move   ⏎ resume   tab view   ${agents.length > 1 ? '^a agent   ' : ''}^y copy   esc quit`;
    lines.push(note ? fg(221)(' ' + note) : dim(' ' + keys));
    out.write('\x1b[H' + lines.slice(0, H).map((l) => clip(l, W) + '\x1b[K').join('\n') + '\x1b[J');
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
    try { res = await run(q, mine.signal, only < 0 ? null : agents[only], cap); } catch (e) { if (!mine.signal.aborted) note = e.message; }
    if (mine.signal.aborted) return;
    busy = false;
    if (res) { results = res; terms = toTerms(q); shown = q; if (!keep) sel = top = 0; }
    draw();
  })());
  const edit = (next) => { query = next; cap = page; clearTimeout(timer); timer = setTimeout(refresh, 120); };
  // Acting on a row waits for the search that matches what is typed, so ⏎ never hits a stale list.
  const settled = async () => { if (timer) await refresh(); else if (busy) await running; return results[sel]?.session; };

  // One read can carry several keys (key repeat, slow links) or a paste.
  const KEY = /\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Za-z]|[\x00-\x1f\x7f]/g;
  const NAV = {
    '\x1b[A': -1, '\x1bOA': -1, '\x10': -1, '\x1b[B': 1, '\x1bOB': 1, '\x0e': 1,
    '\x1b[H': -Infinity, '\x1b[1~': -Infinity, '\x1b[7~': -Infinity, '\x1bOH': -Infinity,
    '\x1b[F': Infinity, '\x1b[4~': Infinity, '\x1b[8~': Infinity, '\x1bOF': Infinity,
  };

  return new Promise((resolve) => {
    let over = false;
    const done = (fn) => { if (over) return; over = true; ctl?.abort(); clearTimeout(timer); inp.off('data', onData); out.off('resize', draw); leave(); fn?.(); resolve(); };
    const fail = (e) => done(() => { console.error(e?.stack ?? e); process.exitCode = 1; });
    const move = (d) => {
      const pageRows = Math.max(1, (out.rows || 30) - 14);
      const step = d === 'up' ? -pageRows : d === 'down' ? pageRows : d;
      const wanted = sel + step;
      sel = Math.min(Math.max(0, results.length - 1), Math.max(0, wanted));
      if (wanted >= results.length && results.more && !busy) { cap += page; sel = results.length; refresh(true); }
    };
    const key = async (k) => {
      if (k === '\x1b' || k === '\x03') return done();
      if (k in NAV) move(NAV[k]);
      else if (k === '\x1b[5~') move('up');
      else if (k === '\x1b[6~') move('down');
      else if (k === '\r') {
        const s = await settled();
        if (s?.agent.resume?.(s)) return done(() => { if (!runResume(s)) process.exitCode ||= 1; });
        if (s) note = `${s.agent.name} has no resume command; press tab to read it.`;
      } else if (k === '\t') {
        const s = await settled();
        if (s && !over) {
          leave();
          spawnSync('less', ['-R'], { input: transcript(s, { all, terms }), stdio: ['pipe', 'inherit', 'inherit'] });
          enter();
        }
      } else if (k === '\x19') {
        const s = await settled();
        if (s) {
          const cmd = resumeCommand(s) ?? `agentseek show ${s.id}`;
          const r = spawnSync('pbcopy', { input: cmd });
          note = r.error || r.status ? cmd : `Copied: ${cmd}`;
        }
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
