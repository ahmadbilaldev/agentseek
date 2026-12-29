// One adapter per coding agent. Each exposes:
//   list()            -> [{ path, mtime, read() }]   cheap: no parsing
//   parse(ref, text)  -> session ({ id, cwd, title, messages }) or null
//   resume(session, dir) -> argv that reopens the session, or null (dir: where its folder is now)
//   start(prompt)     -> argv that opens a new interactive session with a first prompt (optional)
//   skills()          -> global folder the agent loads skills from (optional)
// parse() may set session.automated to a short reason when no person started the session.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { home, walk, fileRefs, jsonl, readJson, newSession, openDb } from './util.mjs';

const env = (name, fallback) => process.env[name] || fallback;
// The personal skills folder that every agent here reads, except Claude Code. One copy there instead of one
// per agent, because an agent that reads both its own folder and this one would list the skill twice.
const sharedSkills = () => home('.agents', 'skills');
// Prompt wrappers the harness injects as "user" messages; never something the user typed.
const INJECTED = /^\s*(<(local-command|command-|system-reminder|task-notification|environment_context|user_instructions|external_)|# AGENTS\.md instructions)/;

const claude = {
  id: 'claude', name: 'Claude Code', color: 173,
  root: () => path.join(env('CLAUDE_CONFIG_DIR', home('.claude')), 'projects'),
  list() { return fileRefs(walk(this.root(), (n) => n.endsWith('.jsonl'), 1)); },
  parse(ref, text) {
    const s = newSession({ id: path.basename(ref.path, '.jsonl') });
    const keep = (l) => l.includes('"type":"user"') || l.includes('"type":"assistant"') || l.includes('-title"');
    for (const o of jsonl(text, keep)) {
      if (o.type === 'custom-title') s.title = o.customTitle;
      else if (o.type === 'ai-title') s.title ??= o.aiTitle;
      if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain || o.isMeta || !o.message) continue;
      s.cwd ??= o.cwd;
      const c = o.message.content;
      if (typeof c === 'string' && INJECTED.test(c)) continue;
      s.add(o.type, c, o.timestamp);
    }
    return s;
  },
  resume: (s) => ['claude', '--resume', s.id],
  start: (p) => ['claude', p],
  skills: () => path.join(env('CLAUDE_CONFIG_DIR', home('.claude')), 'skills'),
};

const codex = {
  id: 'codex', name: 'Codex', color: 79,
  root: () => env('CODEX_HOME', home('.codex')),
  list() {
    const files = ['sessions', 'archived_sessions'].flatMap((d) =>
      walk(path.join(this.root(), d), (n) => /^rollout-.*\.jsonl(\.zst)?$/.test(n), 4));
    const refs = fileRefs(files, (p) => {
      const buf = fs.readFileSync(p);
      return (p.endsWith('.zst') ? zlib.zstdDecompressSync(buf) : buf).toString('utf8');
    });
    for (const r of refs) r.hint = this.titles().get(r.path.match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl/)?.[1]);
    return refs;
  },
  titles() {
    if (!this._titles) {
      this._titles = new Map();
      try {
        for (const o of jsonl(fs.readFileSync(path.join(this.root(), 'session_index.jsonl'), 'utf8')))
          if (o.id && o.thread_name) this._titles.set(o.id, o.thread_name);
      } catch {}
    }
    return this._titles;
  },
  parse(ref, text) {
    const s = newSession();
    for (const o of jsonl(text)) {
      const p = o.payload ?? o; // very old rollouts have no envelope
      if (o.type === 'session_meta' || (!o.type && p.id && !s.id)) {
        // Reviews and helpers Codex starts by itself are stored next to the user's own sessions.
        if (!s.id && p.source?.subagent) s.automated = p.source.subagent.other === 'guardian' ? 'automatic review' : 'subagent';
        s.id ??= p.id; s.cwd ??= p.cwd; continue;
      }
      if (o.type && o.type !== 'response_item') continue;
      if (p.type === 'message') {
        if (p.role !== 'user' && p.role !== 'assistant') continue;
        const kinds = p.internal_chat_message_metadata_passthrough?.content_item_kinds;
        const first = p.content?.[0]?.text ?? '';
        if (p.role === 'user' && (kinds ? !kinds.includes('user.text') : INJECTED.test(first))) continue;
        s.add(p.role, p.content, o.timestamp);
      } else if (/call/.test(p.type || '')) {
        const body = p.input ?? p.arguments ?? p.output ?? p.action ?? '';
        s.add('tool', [{ type: /output/.test(p.type) ? 'tool-result' : 'tool', name: p.name, content: body }], o.timestamp);
      }
    }
    s.id ??= ref.path.match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl/)?.[1];
    s.title = this.titles().get(s.id);
    return s;
  },
  resume: (s, dir) => ['codex', 'resume', ...(dir && dir !== s.cwd ? ['-C', dir] : []), s.id],
  start: (p) => ['codex', p],
  skills: sharedSkills,
};

const commandcode = {
  id: 'commandcode', name: 'Command Code', color: 141,
  root: () => home('.commandcode', 'projects'),
  list() { return fileRefs(walk(this.root(), (n) => n.endsWith('.jsonl') && !n.endsWith('.checkpoints.jsonl'), 1)); },
  parse(ref, text) {
    const s = newSession({ id: path.basename(ref.path, '.jsonl') });
    for (const o of jsonl(text)) {
      if (o.type === 'session') { s.id = o.id ?? s.id; s.cwd = o.cwd; s.title = o.name ?? o.title; }
      else if (o.type === 'message' && o.message) s.add(o.message.role, o.message.content, o.timestamp);
    }
    return s;
  },
  resume: (s) => ['cmd', '--resume', s.id],
  start: (p) => ['cmd', p],
  skills: sharedSkills,
};

// ---- Agents below follow their published source / community-documented formats. ----

const opencode = {
  id: 'opencode', name: 'OpenCode', color: 215,
  file: () => env('OPENCODE_DB', path.join(env('XDG_DATA_HOME', home('.local', 'share')), 'opencode', 'opencode.db')),
  async list() {
    const db = (this.db ??= await openDb(this.file()));
    if (!db) return [];
    const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
    const refs = [], seen = new Set();
    // v2 tables are current; v1 rows stay behind after migration and are still written by older builds.
    for (const [v, table] of [[2, 'session_v2'], [1, 'session']]) {
      if (!has(table)) continue;
      for (const r of db.prepare(`SELECT id, directory, title, time_updated FROM ${table} WHERE parent_id IS NULL`).all()) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        refs.push({ path: `${this.file()}#${r.id}`, mtime: Number(r.time_updated), read: () => null, row: r, v });
      }
    }
    return refs;
  },
  parse(ref) {
    const { db } = this, { row } = ref;
    const s = newSession({ id: row.id, cwd: row.directory || undefined, title: row.title || undefined });
    const json = (t) => { try { return JSON.parse(t); } catch { return {}; } };
    const byMsg = new Map();
    const partSql = ref.v === 2
      ? 'SELECT message_id, data FROM session_part WHERE session_id = ? ORDER BY message_id, ordinal'
      : 'SELECT message_id, data FROM part WHERE session_id = ? ORDER BY id';
    for (const p of db.prepare(partSql).all(row.id)) (byMsg.get(p.message_id) ?? byMsg.set(p.message_id, []).get(p.message_id)).push(json(p.data));
    const msgSql = ref.v === 2
      ? 'SELECT id, type, data, time_created FROM session_message WHERE session_id = ? ORDER BY seq'
      : 'SELECT id, NULL AS type, data, time_created FROM message WHERE session_id = ? ORDER BY time_created, id';
    for (const m of db.prepare(msgSql).all(row.id)) {
      const d = json(m.data), role = m.type ?? d.role;
      if (role !== 'user' && role !== 'assistant') continue;
      const ts = Number(m.time_created);
      if (typeof d.text === 'string') s.add(role, d.text, ts);
      s.add(role, byMsg.get(m.id) ?? [], ts);
      if (Array.isArray(d.content)) s.add(role, d.content, ts);
    }
    return s;
  },
  resume: (s) => ['opencode', '--session', s.id],
  start: (p) => ['opencode', '--prompt', p],
  skills: sharedSkills,
};

const ZSTD_MAGIC = 0xfd2fb528;
const deepseek = {
  id: 'deepseek', name: 'DeepSeek Harness', color: 69,
  root: () => path.join(env('DSH_HOME', home('.dsh')), 'sessions'),
  list() {
    // One folder per session; it can hold several format generations. Keep the newest.
    const best = new Map();
    for (const p of walk(this.root(), (n) => /^session(\.v\d+)?\.jsonl(\.zstd?)?$/.test(n), 2)) {
      const v = +(/\.v(\d+)\./.exec(path.basename(p))?.[1] ?? 0), dir = path.dirname(p);
      if (!best.has(dir) || best.get(dir).v < v) best.set(dir, { v, p });
    }
    return fileRefs([...best.values()].map((b) => b.p), (p) => {
      const buf = fs.readFileSync(p);
      return (buf.length > 4 && buf.readUInt32LE(0) === ZSTD_MAGIC ? zlib.zstdDecompressSync(buf) : buf).toString('utf8');
    });
  },
  parse(ref, text) {
    const s = newSession();
    for (const o of jsonl(text)) {
      const d = o.data ?? {};
      if (o.type === 'session') { if (o.origin === 'subagent') return null; s.id = o.id; s.cwd = o.cwd; }
      else if (o.type === 'session/title') s.title = d.title ?? s.title;
      else if (o.type === 'user/message') { if (d.source?.kind === 'user') s.add('user', d.content, o.time); }
      else if (o.type === 'assistant/message') s.add('assistant', d.message?.content, o.time);
    }
    return s.id ? s : null;
  },
  resume: (s) => ['dsh', 'tui', '--resume', s.id],
  skills: sharedSkills,
};

const gemini = {
  id: 'gemini', name: 'Gemini CLI', color: 111,
  root: () => path.join(process.env.GEMINI_CLI_HOME || home(), '.gemini', 'tmp'),
  list() { return fileRefs(walk(this.root(), (n, p) => /^session-.*\.jsonl?$/.test(n) && path.basename(path.dirname(p)) === 'chats', 2)); },
  parse(ref, text) {
    const s = newSession();
    const msgs = new Map(); // the .jsonl is an append-only log: a repeated id replaces, $rewindTo truncates
    const meta = (o) => { s.id = o.sessionId ?? s.id; s.title = o.summary ?? s.title; };
    if (ref.path.endsWith('.json')) {
      const o = JSON.parse(text);
      meta(o);
      for (const m of o.messages ?? []) msgs.set(m.id ?? msgs.size, m);
    } else {
      for (const o of jsonl(text)) {
        if (o.$set) meta(o.$set);
        else if (o.$rewindTo) { let drop = false; for (const id of [...msgs.keys()]) { drop ||= id === o.$rewindTo; if (drop) msgs.delete(id); } }
        else if (o.sessionId && !o.type) meta(o);
        else if (o.id && o.type) msgs.set(o.id, o);
      }
    }
    for (const m of msgs.values()) if (m.type === 'user' || m.type === 'gemini') s.add(m.type === 'user' ? 'user' : 'assistant', m.content, m.timestamp);
    try { s.cwd = fs.readFileSync(path.join(path.dirname(path.dirname(ref.path)), '.project_root'), 'utf8').trim() || undefined; } catch {}
    return s.id ? s : null;
  },
  resume: (s) => ['gemini', '--resume', s.id],
  start: (p) => ['gemini', '-i', p],
  skills: sharedSkills,
};

const copilot = {
  id: 'copilot', name: 'Copilot CLI', color: 177,
  root: () => home('.copilot', 'session-state'),
  title(dir) { try { return /^name:\s*(?![|>])["']?(.+?)["']?\s*$/m.exec(fs.readFileSync(path.join(dir, 'workspace.yaml'), 'utf8'))?.[1]; } catch {} },
  list() {
    const refs = fileRefs(walk(this.root(), (n, p) => n === 'events.jsonl' || (n.endsWith('.jsonl') && path.dirname(p) === this.root()), 1));
    for (const r of refs) r.hint = this.title(path.dirname(r.path));
    return refs;
  },
  parse(ref, text) {
    const dir = path.dirname(ref.path);
    const s = newSession({ id: path.basename(ref.path) === 'events.jsonl' ? path.basename(dir) : path.basename(ref.path, '.jsonl') });
    for (const o of jsonl(text)) {
      const d = o.data ?? {};
      if (o.type === 'session.start') { s.id = d.sessionId ?? s.id; s.cwd = d.context?.cwd; }
      else if (o.type === 'user.message') s.add('user', d.content, o.timestamp);
      else if (o.type === 'assistant.message') {
        s.add('assistant', d.content, o.timestamp);
        for (const t of d.toolRequests ?? []) s.add('tool', [{ type: 'tool', name: t.name, content: t.arguments }], o.timestamp);
      }
    }
    s.title = ref.hint;
    return s;
  },
  resume: (s) => ['copilot', `--resume=${s.id}`],
  start: (p) => ['copilot', '-i', p],
  skills: sharedSkills,
};

const cursor = {
  id: 'cursor', name: 'Cursor Agent', color: 250,
  root: () => path.join(process.env.CURSOR_CONFIG_DIR || home('.cursor'), 'chats'),
  list() {
    return walk(this.root(), (n) => n === 'store.db', 2).map((p) => {
      const mtime = Math.max(...[p, p + '-wal'].map((f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }));
      return { path: p, mtime, read: () => null };
    });
  },
  async parse(ref) {
    const db = await openDb(ref.path);
    if (!db) return null;
    try {
      const dir = path.dirname(ref.path);
      const s = newSession({ id: path.basename(dir), cwd: readJson(path.join(dir, 'meta.json'))?.cwd });
      const blobs = new Map(db.prepare('SELECT id, data FROM blobs').all().map((b) => [b.id, Buffer.from(b.data)]));
      let meta = {};
      try { meta = JSON.parse(Buffer.from(db.prepare("SELECT value FROM meta WHERE key = '0'").get().value, 'hex').toString('utf8')); } catch {}
      s.title = meta.name || undefined;
      // The root blob is protobuf; field 1 (tag 0x0A, 32-byte payload) lists message blob ids in order.
      const root = blobs.get(meta.latestRootBlobId), order = [];
      for (let i = 0; root && i + 34 <= root.length && root[i] === 0x0a && root[i + 1] === 0x20; i += 34) order.push(root.subarray(i + 2, i + 34).toString('hex'));
      const ordered = order.map((id) => blobs.get(id)).filter(Boolean);
      for (const b of ordered.length ? ordered : blobs.values()) {
        if (b[0] !== 0x7b) continue;
        let m; try { m = JSON.parse(b.toString('utf8')); } catch { continue; }
        if (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'tool') continue;
        let c = m.content;
        if (m.role === 'user') {
          const q = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/.exec(typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join('\n'));
          if (q) c = q[1];
        }
        s.add(m.role, c, undefined);
      }
      return s;
    } finally { db.close(); }
  },
  resume: (s) => ['cursor-agent', '--resume', s.id],
  start: (p) => ['cursor-agent', p],
  skills: sharedSkills,
};

const pi = {
  id: 'pi', name: 'Pi', color: 204,
  root: () => env('PI_CODING_AGENT_SESSION_DIR', path.join(env('PI_CODING_AGENT_DIR', home('.pi', 'agent')), 'sessions')),
  list() { return fileRefs(walk(this.root(), (n) => n.endsWith('.jsonl'), 1)); },
  parse(ref, text) {
    const s = newSession();
    for (const o of jsonl(text)) {
      if (o.type === 'session') { s.id = o.id; s.cwd = o.cwd; }
      else if (o.type === 'session_info') s.title = o.name ?? s.title;
      else if (o.type === 'message' && o.message) {
        const r = o.message.role;
        if (r === 'user' || r === 'assistant') s.add(r, o.message.content, o.timestamp);
        else if (r === 'toolResult') s.add('tool', [{ type: 'tool-result', name: o.message.toolName, content: o.message.content }], o.timestamp);
      }
    }
    return s.id ? s : null;
  },
  resume: (s) => ['pi', '--session', s.id],
  start: (p) => ['pi', p],
  skills: sharedSkills,
};

const droid = {
  id: 'droid', name: 'Droid', color: 180,
  root: () => home('.factory', 'sessions'),
  list() { return fileRefs(walk(this.root(), (n) => n.endsWith('.jsonl'), 1)); },
  parse(ref, text) {
    const s = newSession({ id: path.basename(ref.path, '.jsonl') });
    for (const o of jsonl(text)) {
      if (o.type === 'session_start') { s.id = o.id ?? s.id; s.cwd = o.cwd; s.title = o.sessionTitle || o.title; }
      else if (o.type === 'message' && o.message) s.add(o.message.role, o.message.content, o.timestamp);
    }
    return s;
  },
  resume: (s) => ['droid', '--resume', s.id],
  start: (p) => ['droid', p],
  skills: sharedSkills,
};

export const adapters = [claude, codex, opencode, commandcode, deepseek, gemini, copilot, cursor, pi, droid];
