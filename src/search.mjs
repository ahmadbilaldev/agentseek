import os from 'node:os';
import path from 'node:path';
import { adapters } from './adapters.mjs';
import { clean } from './util.mjs';

/** Split a query into lowercase terms; "quoted phrases" stay together. */
export function terms(query) {
  const out = [];
  // An unclosed quote is a phrase still being typed.
  for (const m of query.matchAll(/"([^"]+)"?|([^\s"]+)/g)) out.push((m[1] ?? m[2]).toLowerCase());
  return [...new Set(out)];
}

/** "7d", "12h", "2w", "3m" or a date -> epoch millis cutoff. */
export function since(v) {
  if (!v) return 0;
  const m = /^(\d+)\s*(h|d|w|m|y)$/i.exec(v);
  if (m) return Date.now() - +m[1] * { h: 36e5, d: 864e5, w: 6048e5, m: 2592e6, y: 31536e6 }[m[2].toLowerCase()];
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`Can't read --since "${v}". Try 7d, 12h, 2w or 2026-01-31.`);
  return t;
}

export function pickAdapters(names, from = adapters) {
  if (!names?.length) return from;
  const want = names.flatMap((n) => n.split(',')).map((n) => n.trim().toLowerCase()).filter(Boolean);
  const picked = from.filter((a) => want.some((w) => a.id.startsWith(w) || a.name.toLowerCase().replace(/\s/g, '').startsWith(w)));
  if (!picked.length) throw new Error(`No agent matches "${names}". Known: ${from.map((a) => a.id).join(', ')}`);
  return picked;
}

/** Every session ref on disk for the chosen agents, newest first. */
export async function refs({ agents, cutoff = 0 } = {}) {
  const all = [];
  for (const a of pickAdapters(agents)) {
    let list = [];
    try { list = await a.list(); } catch {}
    for (const r of list) if (r.mtime >= cutoff) all.push(Object.assign(r, { adapter: a }));
  }
  return all.sort((x, y) => y.mtime - x.mtime);
}

const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Case-insensitive "contains". Much faster on whole files than lowercasing a copy of each one. */
const containing = (t) => new RegExp(escape(t), 'i');

const TMP = os.tmpdir();
const inTemp = (dir) => !!dir && (/^(\/private)?\/(tmp|var\/folders)(\/|$)/.test(dir) || dir === TMP || dir.startsWith(TMP + path.sep));

/**
 * How a session relates to a file: 'edited', 'mentioned' or null. A relative path matches the end of
 * a recorded path, so it still works after the project folder has moved.
 */
function fileMatcher(file) {
  const abs = path.resolve(file);
  let rel = path.relative(process.cwd(), abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) rel = null;
  const want = abs.toLowerCase(), tail = rel && path.sep + rel.toLowerCase();
  const mention = new RegExp(`(^|[^\\w.-])${escape(rel ?? abs)}(?![\\w-])`, 'i');
  const match = (s) => {
    if (s.files.some((f) => { const p = f.toLowerCase(); return p === want || (tail && p.endsWith(tail)); })) return 'edited';
    return s.messages.some((m) => mention.test(m.text)) ? 'mentioned' : null;
  };
  return { match, name: path.basename(abs).toLowerCase() };
}

async function load(ref, text) {
  let s;
  try { s = await ref.adapter.parse(ref, text); } catch { return null; }
  if (!s || !s.messages.length) return null;
  s.agent = ref.adapter;
  s.path = ref.path;
  s.updated = s.messages.findLast((m) => m.ts)?.ts ?? ref.mtime;
  s.started = s.messages.find((m) => m.ts)?.ts ?? s.updated;
  s.title = clean(s.title).replace(/\s+/g, ' ').trim() || (s.messages.find((m) => m.role === 'user') ?? s.messages[0]).text.replace(/\s+/g, ' ').slice(0, 120);
  s.cwd = clean(s.cwd) || undefined;
  s.id = clean(s.id);
  s.files = [...new Set([...s.files].map((f) => (path.isAbsolute(f) || !s.cwd ? f : path.join(s.cwd, f))))];
  if (!s.automated && inTemp(s.cwd)) s.automated = 'temp folder';
  return s;
}

function snippet(text, at, len, width = 150) {
  let from = at < 40 ? 0 : at - 30;
  if (from > 0) { const sp = text.indexOf(' ', from); if (sp !== -1 && sp < at) from = sp + 1; } // start on a word
  const cut = text.slice(from, from + width).replace(/\s+/g, ' ').trim();
  return (from > 0 ? '…' : '') + cut + (from + width < text.length ? '…' : '');
}

/**
 * Search sessions. Every term must appear somewhere in the session (case-insensitive).
 * Yields nothing until done; returns [{ session, hits: [{role, ts, text, i}], count }], newest first.
 *   automated  include sessions no person started, and ones run in temp folders; otherwise results.hidden counts them
 *   group      fold sessions with the same agent, folder and title into the newest one's `same` list
 *   file       only sessions that edited or mention this file (edited first, in result.file)
 */
const listed = new Map(); // ref lists and parsed sessions are kept so the picker's live search stays fast
const parsed = new Map();
const absent = new Map(); // path -> terms known not to be in that file, so longer queries skip it unread

export async function search(query, { agents, cutoff, project, limit = 30, all = false, automated = false, group = false, file, onProgress, signal } = {}) {
  const q = terms(query);
  const key = JSON.stringify([agents, cutoff]);
  if (!listed.has(key)) listed.set(key, await refs({ agents, cutoff }));
  const list = listed.get(key);
  const proj = project?.toLowerCase();
  // Raw-text prefilter only works when the term survives JSON escaping unchanged.
  const raw = q.filter((t) => !/["\\\n]/.test(t));
  const target = file ? fileMatcher(file) : null;
  if (target && !/["\\\n]/.test(target.name)) raw.push(target.name);
  const tests = raw.map((t) => [t, containing(t)]);
  const results = [], groups = new Map();
  let scanned = 0, more = false, hidden = 0;
  for (const ref of list) {
    onProgress?.(++scanned, list.length);
    if (signal) { // interactive: stay responsive to keys and stop when the query changes
      if (scanned % 4 === 0) await new Promise((r) => setImmediate(r));
      if (signal.aborted) return null;
    }
    let s = parsed.get(ref.path);
    if (s === undefined) {
      // A title kept outside the session file (ref.hint) counts as part of the text.
      const gone = absent.get(ref.path);
      if (gone && raw.some((t) => gone.some((a) => t.includes(a)))) continue;
      let text;
      try { text = ref.read(); } catch { continue; }
      if (text != null && raw.length) {
        const miss = tests.find(([, re]) => !re.test(text) && !(ref.hint && re.test(ref.hint)))?.[0];
        if (miss) { if (!gone) absent.set(ref.path, [miss]); else if (gone.length < 8) gone.push(miss); continue; }
      }
      s = await load(ref, text);
      parsed.set(ref.path, s);
    }
    if (!s) continue;
    if (proj && !(s.cwd ?? '').toLowerCase().includes(proj)) continue;
    const found = new Set();
    const hits = [];
    for (const [i, m] of s.messages.entries()) {
      if (m.role === 'tool' && !all) continue;
      const low = (m.low ??= m.text.toLowerCase());
      let first = -1, len = 0, n = 0;
      for (const t of q) {
        const at = low.indexOf(t);
        if (at === -1) continue;
        found.add(t); n++;
        if (first === -1 || at < first) { first = at; len = t.length; }
      }
      if (n) hits.push({ role: m.role, ts: m.ts, n, i, text: snippet(m.text, first, len) });
    }
    const inTitle = q.filter((t) => s.title.toLowerCase().includes(t));
    inTitle.forEach((t) => found.add(t));
    if (q.length && found.size < q.length) continue;
    const how = target?.match(s);
    if (target && !how) continue;
    if (s.automated && !automated) { hidden++; continue; }
    hits.sort((a, b) => b.n - a.n);
    const r = { session: s, hits, count: hits.length, key: JSON.stringify([s.agent.id, s.cwd, s.title, how]), ...(how ? { file: how } : {}) };
    if (group && groups.has(r.key)) { groups.get(r.key).push(r); continue; }
    if (!target && results.length >= limit) { more = true; break; } // one past the limit: there are more
    results.push(r);
    groups.set(r.key, [r]);
  }
  const newest = (a, b) => b.session.updated - a.session.updated;
  let out = results;
  if (group) out = results.map((r) => { const [head, ...same] = groups.get(r.key).sort(newest); return same.length ? { ...head, same } : head; });
  out.sort((a, b) => (target ? (b.file === 'edited') - (a.file === 'edited') : 0) || newest(a, b));
  if (out.length > limit) { out.length = limit; more = true; } // file searches rank every match before cutting
  return Object.assign(out, { more, hidden });
}

/** Find one session by id (or unique id prefix). */
export async function find(id, opts = {}) {
  const needle = id.toLowerCase(), re = containing(id);
  const matches = [];
  for (const ref of await refs(opts)) {
    let text;
    try { text = ref.read(); } catch { continue; }
    if (text != null && !ref.path.toLowerCase().includes(needle) && !re.test(text)) continue;
    const s = await load(ref, text);
    if (s?.id?.toLowerCase().startsWith(needle)) matches.push(s);
  }
  return matches;
}

/** Per-agent counts for `agentseek agents`. */
export async function inventory() {
  const rows = [];
  for (const a of adapters) {
    let list = [];
    try { list = await a.list(); } catch {}
    rows.push({ agent: a, count: list.length, latest: Math.max(0, ...list.map((r) => r.mtime)) });
  }
  return rows;
}

/** Try to read every session, so a changed format shows up as a number instead of as missing results. */
export async function checkup({ agents } = {}) {
  const rows = [];
  for (const a of pickAdapters(agents)) {
    const row = { agent: a, ok: 0, empty: 0, failed: [] };
    let list = [];
    try { list = await a.list(); } catch (e) { row.failed.push({ path: a.name, error: e.message }); }
    for (const ref of list) {
      try { (await a.parse(ref, ref.read()))?.messages.length ? row.ok++ : row.empty++; } catch (e) { row.failed.push({ path: ref.path, error: e.message }); }
    }
    if (list.length || row.failed.length) rows.push(row);
  }
  return rows;
}
