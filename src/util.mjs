import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = os.homedir();
export const home = (...p) => path.join(HOME, ...p);
export const tilde = (p) => (p && p.startsWith(HOME) ? '~' + p.slice(HOME.length) : p || '');

/** Recursively collect files under `dir` that pass `test`, descending at most `depth` levels. */
export function walk(dir, test, depth = 6, out = []) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0) walk(p, test, depth - 1, out); }
    else if (test(e.name, p)) out.push(p);
  }
  return out;
}

/** Turn file paths into session refs ({path, mtime, read}). */
export function fileRefs(paths, read = (p) => fs.readFileSync(p, 'utf8')) {
  const refs = [];
  for (const p of paths) {
    try { refs.push({ path: p, mtime: fs.statSync(p).mtimeMs, read: () => read(p) }); } catch {}
  }
  return refs;
}

/** Parse JSONL text, skipping broken lines. `keep` is a cheap pre-parse line filter. */
export function* jsonl(text, keep) {
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    if (end > start) {
      const line = text.slice(start, end);
      if (!keep || keep(line)) { try { yield JSON.parse(line); } catch {} }
    }
    start = end + 1;
  }
}

export const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

/** Epoch seconds, epoch millis or a date string -> epoch millis (or undefined). */
export function toMs(v) {
  if (v == null || v === '') return undefined;
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
  const n = Date.parse(v);
  return Number.isNaN(n) ? undefined : n;
}

/** Session text is untrusted: drop escape and control characters so it can't drive the terminal. */
export const clean = (s) => String(s ?? '').replace(/\x1b(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|.)?|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

// Tool calls that change a file, by the names agents give them.
const EDIT = /^(edit|write|create|replace|patch|multi_?edit|notebook_?edit|apply_?patch|(edit|write|create)_file|str_replace)$/i;
const PATCH = /\*\*\* (?:(?:Update|Add|Delete) File|Move to): ([^\n]+?)(?=\\+[rn]|[\r\n"'`]|$)/g;

/** The files a tool call writes to: a path argument on an edit tool, or the headers of a patch in any tool. */
export function editedFiles(name, input) {
  const out = [];
  let args = input;
  if (typeof args === 'string' && args.startsWith('{')) { try { args = JSON.parse(args); } catch {} }
  if (EDIT.test(name) && args && typeof args === 'object') {
    out.push(args.file_path ?? args.filePath ?? args.path ?? args.absolute_path ?? args.notebook_path);
  }
  const text = str(input);
  if (text.includes('*** ')) for (const m of text.matchAll(PATCH)) out.push(m[1].trim());
  return out.filter((p) => typeof p === 'string' && p && p.length < 1000 && !p.includes('\n'));
}

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));

/**
 * Flatten the message "content" shapes agents use (a string, or an array of
 * text / tool-call / tool-result parts) into [{kind: 'text'|'tool', text, files?}].
 */
export function parts(content) {
  if (typeof content === 'string') return content ? [{ kind: 'text', text: content }] : [];
  if (!Array.isArray(content)) return content && typeof content === 'object' ? parts([content]) : [];
  const out = [];
  for (const p of content) {
    if (typeof p === 'string') { out.push({ kind: 'text', text: p }); continue; }
    if (!p || typeof p !== 'object') continue;
    const t = p.type || '';
    if (/think|reason|image|step-|snapshot|patch/.test(t) || p.thought) continue;
    if (/tool|function/.test(t)) {
      const name = p.name || p.toolName || p.tool || '';
      const body = p.input ?? p.args ?? p.arguments ?? p.content ?? p.output ?? p.result ?? p.state ?? '';
      const text = Array.isArray(body) ? parts(body).map((x) => x.text).join('\n') : str(body);
      const files = /result|output/.test(t) ? [] : editedFiles(name, p.input ?? p.args ?? p.arguments ?? p.state?.input ?? p.content);
      out.push({ kind: 'tool', text: name ? `${name} ${text}` : text, files });
    } else if (typeof p.text === 'string') {
      if (p.text) out.push({ kind: 'text', text: p.text });
    } else if (typeof p.content === 'string') {
      out.push({ kind: 'text', text: p.content });
    }
  }
  return out;
}

/** A session accumulator shared by every adapter. */
export function newSession(init = {}) {
  const s = { id: undefined, cwd: undefined, title: undefined, messages: [], files: new Set(), ...init };
  s.add = (role, content, ts) => {
    const r = role === 'user' || role === 'human' ? 'user' : role === 'tool' ? 'tool' : 'assistant';
    for (const p of parts(content)) {
      p.files?.forEach((f) => s.files.add(clean(f)));
      const text = clean(p.text).trim();
      if (text) s.messages.push({ role: p.kind === 'tool' ? 'tool' : r, text, ts: toMs(ts) });
    }
  };
  return s;
}

/** Open a SQLite database read-only, or return null if unavailable. */
export async function openDb(file) {
  if (!fs.existsSync(file)) return null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    return new DatabaseSync(file, { readOnly: true });
  } catch { return null; }
}

/** Is a command installed? */
export const onPath = (bin) => (process.env.PATH ?? '').split(path.delimiter).some((d) => {
  try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return d !== ''; } catch { return false; }
});
