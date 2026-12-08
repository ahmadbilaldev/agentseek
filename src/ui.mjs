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
const cut = (s, n) => (n <= 0 ? '' : s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s);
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
    console.log(`  ${dim('$ ' + (cmd ?? `agentgrep show ${s.id}`))}\n`);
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
  console.error(dim(`$ ${resumeCommand(s)}`));
  const r = spawnSync(argv[0], argv.slice(1), { cwd, stdio: 'inherit' });
  if (r.error?.code === 'ENOENT') { console.error(`Can't resume: \`${argv[0]}\` isn't on your PATH.`); return false; }
  process.exitCode = r.status ?? 0;
  return true;
}

/**
 * Full-screen picker with live search. `run(query, signal)` returns results (or null if aborted).
 * Resolves when the user quits or resumes a session.
 */
export function picker(run, { query = '', all = false, toTerms } = {}) {
  const out = process.stdout, inp = process.stdin;
  let results = [], terms = [], shown = null, sel = 0, top = 0, note = '', busy = false, ctl = null, timer = null;
  const enter = () => { out.write('\x1b[?1049h\x1b[?25l'); inp.setRawMode(true); inp.resume(); };
  const leave = () => { inp.setRawMode(false); inp.pause(); out.write('\x1b[?25h\x1b[?1049l'); };

  const draw = () => {
    const W = out.columns || 100, H = out.rows || 30;
    const mark = highlighter(terms);
    const previewH = Math.min(9, Math.max(4, Math.floor(H / 3)));
    const listH = Math.max(1, H - previewH - 4);
    if (sel < top) top = sel;
    if (sel >= top + listH) top = sel - listH + 1;
    const nameW = Math.max(0, ...results.map((r) => r.session.agent.name.length));
    const status = busy ? 'searching…' : `${results.length} session${results.length === 1 ? '' : 's'}`;
    const lines = [`${bold(fg(221)(' agentgrep ❯'))} ${query}${inverse(' ')} ${dim((query ? '' : 'type to search  ') + '· ' + status)}`, ''];
    for (let i = top; i < Math.min(results.length, top + listH); i++) {
      const s = results[i].session;
      const right = `${ago(s.updated)} · ${cut(tilde(s.cwd).split('/').slice(-2).join('/'), 28)}`;
      const title = cut(oneLine(s.title), W - nameW - right.length - 9);
      const pad = ' '.repeat(Math.max(1, W - nameW - title.length - right.length - 8));
      const name = fg(s.agent.color)(s.agent.name.padEnd(nameW));
      lines.push(i === sel ? `${fg(221)('❯')} ${name}  ${bold(title)}${pad}${right} ` : `  ${name}  ${title}${pad}${dim(right)} `);
    }
    if (!results.length && !busy) lines.push(dim(`  No sessions match “${shown}”.`));
    while (lines.length < listH + 2) lines.push('');
    lines.push(dim('─'.repeat(W)));
    const r = results[sel];
    if (r) {
      lines.push(` ${dim(cut(meta(r).join(' · ') + ' · ' + r.session.id, W - 2))}`);
      for (const l of previewLines(r, mark, previewH - 2, W - 2)) lines.push(` ${l}`);
    }
    while (lines.length < H - 1) lines.push('');
    const keys = 'type to search   ↑↓ move   ⏎ resume   tab view   ^y copy resume command   esc quit';
    lines.push(note ? fg(221)(' ' + cut(note, W - 2)) : dim(' ' + cut(keys, W - 2)));
    out.write('\x1b[H' + lines.slice(0, H).map((l) => l + '\x1b[K').join('\n') + '\x1b[J');
    note = '';
  };

  const refresh = async () => {
    ctl?.abort();
    const mine = (ctl = new AbortController()), q = query;
    busy = true;
    draw();
    let res = null;
    try { res = await run(q, mine.signal); } catch (e) { if (!mine.signal.aborted) note = e.message; }
    if (mine.signal.aborted) return;
    busy = false;
    if (res) { results = res; terms = toTerms(q); shown = q; sel = top = 0; }
    draw();
  };
  const edit = (next) => { query = next; clearTimeout(timer); timer = setTimeout(refresh, 120); };

  return new Promise((resolve) => {
    const done = (fn) => { ctl?.abort(); clearTimeout(timer); inp.off('data', onKey); out.off('resize', draw); leave(); fn?.(); resolve(); };
    const move = (d) => { sel = Math.min(results.length - 1, Math.max(0, sel + d)); };
    const onKey = (buf) => {
      const k = buf.toString();
      const s = results[sel]?.session;
      if (k === '\x1b' || k === '\x03') return done();
      if (k === '\r') {
        if (s?.agent.resume?.(s)) return done(() => runResume(s));
        if (s) note = `${s.agent.name} has no resume command; press tab to read it.`;
      } else if (k === '\t') {
        if (s) {
          leave();
          spawnSync('less', ['-R'], { input: transcript(s, { all, terms }), stdio: ['pipe', 'inherit', 'inherit'] });
          enter();
        }
      } else if (k === '\x19') {
        if (s) {
          const cmd = resumeCommand(s) ?? `agentgrep show ${s.id}`;
          const r = spawnSync('pbcopy', { input: cmd });
          note = r.error || r.status ? cmd : `Copied: ${cmd}`;
        }
      } else if (k === '\x1b[A' || k === '\x10') move(-1);
      else if (k === '\x1b[B' || k === '\x0e') move(1);
      else if (k === '\x1b[5~') move(-10);
      else if (k === '\x1b[6~') move(10);
      else if (k === '\x1b[H') sel = 0;
      else if (k === '\x1b[F') sel = Math.max(0, results.length - 1);
      else if (k === '\x7f' || k === '\b') edit(query.slice(0, -1));
      else if (k === '\x15') edit('');
      else if (k === '\x17') edit(query.replace(/\S*\s*$/, ''));
      else if (k[0] !== '\x1b' && k >= ' ') edit(query + k.replace(/[\x00-\x1f\x7f]/g, ''));
      draw();
    };
    enter();
    inp.on('data', onKey);
    out.on('resize', draw);
    refresh();
  });
}
