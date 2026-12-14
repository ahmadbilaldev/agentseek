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

export function pickAdapters(names) {
  if (!names?.length) return adapters;
  const want = names.flatMap((n) => n.split(',')).map((n) => n.trim().toLowerCase()).filter(Boolean);
  const picked = adapters.filter((a) => want.some((w) => a.id.startsWith(w) || a.name.toLowerCase().replace(/\s/g, '').startsWith(w)));
  if (!picked.length) throw new Error(`No agent matches "${names}". Known: ${adapters.map((a) => a.id).join(', ')}`);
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
 * Yields nothing until done; returns [{ session, hits: [{role, ts, text}], count }], newest first.
 */
const listed = new Map(); // ref lists and parsed sessions are kept so the picker's live search stays fast
const parsed = new Map();
const absent = new Map(); // path -> terms known not to be in that file, so longer queries skip it unread

export async function search(query, { agents, cutoff, project, limit = 30, all = false, onProgress, signal } = {}) {
  const q = terms(query);
  const key = JSON.stringify([agents, cutoff]);
  if (!listed.has(key)) listed.set(key, await refs({ agents, cutoff }));
  const list = listed.get(key);
  const proj = project?.toLowerCase();
  // Raw-text prefilter only works when the term survives JSON escaping unchanged.
  const raw = q.filter((t) => !/["\\\n]/.test(t));
  const results = [];
  let scanned = 0, more = false;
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
        const low = text.toLowerCase() + '\n' + (ref.hint ?? '').toLowerCase();
        const miss = raw.find((t) => !low.includes(t));
        if (miss) { if (!gone) absent.set(ref.path, [miss]); else if (gone.length < 8) gone.push(miss); continue; }
      }
      s = await load(ref, text);
      parsed.set(ref.path, s);
    }
    if (!s) continue;
    if (proj && !(s.cwd ?? '').toLowerCase().includes(proj)) continue;
    const found = new Set();
    const hits = [];
    for (const m of s.messages) {
      if (m.role === 'tool' && !all) continue;
      const low = (m.low ??= m.text.toLowerCase());
      let first = -1, len = 0, n = 0;
      for (const t of q) {
        const i = low.indexOf(t);
        if (i === -1) continue;
        found.add(t); n++;
        if (first === -1 || i < first) { first = i; len = t.length; }
      }
      if (n) hits.push({ role: m.role, ts: m.ts, n, text: snippet(m.text, first, len) });
    }
    const inTitle = q.filter((t) => s.title.toLowerCase().includes(t));
    inTitle.forEach((t) => found.add(t));
    if (q.length && found.size < q.length) continue;
    hits.sort((a, b) => b.n - a.n);
    if (results.length >= limit) { more = true; break; } // one past the limit: there are more
    results.push({ session: s, hits, count: hits.length });
  }
  results.sort((a, b) => b.session.updated - a.session.updated);
  results.more = more;
  return results;
}

/** Find one session by id (or unique id prefix). */
export async function find(id, opts = {}) {
  const needle = id.toLowerCase();
  const matches = [];
  for (const ref of await refs(opts)) {
    let text;
    try { text = ref.read(); } catch { continue; }
    if (text != null && !ref.path.toLowerCase().includes(needle) && !text.toLowerCase().includes(needle)) continue;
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
