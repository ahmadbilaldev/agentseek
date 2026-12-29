// Builds a throwaway home folder holding one small session per agent, in each agent's own format.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';

const BIN = new URL('../bin/agentseek.mjs', import.meta.url).pathname;
export const uuid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const T = '2026-01-02T10:00:00.000Z';
export const AGENTS = ['claude', 'codex', 'opencode', 'commandcode', 'deepseek', 'gemini', 'copilot', 'cursor', 'pi', 'droid'];

export function makeHome() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentseek-test-')));
  const write = (rel, data) => {
    const p = path.join(home, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, Array.isArray(data) ? data.map((l) => JSON.stringify(l)).join('\n') + '\n' : data);
    return p;
  };
  const run = (args, { env = {}, cwd = home } = {}) => {
    const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { HOME: home, PATH: path.join(home, 'bin'), NO_COLOR: '1', ...env } });
    return { ...r, json: () => JSON.parse(r.stdout) };
  };
  return { home, write, run, remove: () => fs.rmSync(home, { recursive: true, force: true }) };
}

export const claudeSession = (id, cwd, messages, title) => [
  ...(title ? [{ type: 'custom-title', customTitle: title, sessionId: id }] : []),
  ...messages.map(([role, content], i) => ({ type: role, cwd, sessionId: id, timestamp: new Date(Date.parse(T) + i * 60000).toISOString(), message: { role, content } })),
];

export const codexSession = (id, cwd, messages, meta = {}) => [
  { type: 'session_meta', timestamp: T, payload: { id, cwd, source: 'cli', ...meta } },
  ...messages.map(([role, text]) => ({ type: 'response_item', timestamp: T, payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })),
];

/** Every session says "zebra", asked by the user in /work/<agent>, with id uuid(position in AGENTS + 1). */
export function oneOfEach({ home, write }) {
  const id = (a) => uuid(AGENTS.indexOf(a) + 1), cwd = (a) => `/work/${a}`;
  const say = (a) => `zebra question for ${a}`;

  write(`.claude/projects/-work-claude/${id('claude')}.jsonl`, claudeSession(id('claude'), cwd('claude'), [
    ['user', say('claude')],
    ['assistant', [{ type: 'text', text: 'done' }, { type: 'tool_use', name: 'Edit', input: { file_path: '/work/claude/src/a.ts', old_string: 'x', new_string: 'y' } }]],
    ['user', [{ type: 'tool_result', content: 'The file has been updated' }]],
  ]));

  const rollout = codexSession(id('codex'), cwd('codex'), [['user', say('codex')], ['assistant', 'done']]);
  rollout.push({ type: 'response_item', timestamp: T, payload: { type: 'custom_tool_call', name: 'exec', input: 'await tools.apply_patch("*** Begin Patch\\n*** Update File: src/a.ts\\n@@\\n-x\\n+y\\n*** End Patch")' } });
  write(`.codex/sessions/2026/01/02/rollout-2026-01-02T10-00-00-${id('codex')}.jsonl.zst`, zlib.zstdCompressSync(Buffer.from(rollout.map((l) => JSON.stringify(l)).join('\n'))));

  write('.local/share/opencode/x', '');
  const oc = new DatabaseSync(path.join(home, '.local/share/opencode/opencode.db'));
  oc.exec(`CREATE TABLE session_v2 (id, directory, title, time_updated, parent_id);
    CREATE TABLE session_message (id, session_id, type, data, time_created, seq);
    CREATE TABLE session_part (message_id, session_id, data, ordinal);`);
  oc.prepare('INSERT INTO session_v2 VALUES (?,?,?,?,NULL)').run(id('opencode'), cwd('opencode'), 'OpenCode title', Date.parse(T));
  const msg = oc.prepare('INSERT INTO session_message VALUES (?,?,?,?,?,?)'), part = oc.prepare('INSERT INTO session_part VALUES (?,?,?,?)');
  msg.run('m1', id('opencode'), 'user', JSON.stringify({ text: say('opencode') }), Date.parse(T), 1);
  msg.run('m2', id('opencode'), 'assistant', '{}', Date.parse(T), 2);
  part.run('m2', id('opencode'), JSON.stringify({ type: 'tool', name: 'write', state: { input: { path: '/work/opencode/src/a.ts', content: 'y' } } }), 0);
  oc.close();

  write(`.commandcode/projects/work-commandcode/${id('commandcode')}.jsonl`, [
    { type: 'session', id: id('commandcode'), cwd: cwd('commandcode') },
    { type: 'message', timestamp: T, message: { role: 'user', content: say('commandcode') } },
    { type: 'message', timestamp: T, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'edit_file', input: { file_path: '/work/commandcode/src/a.ts' } }] } },
  ]);
  write(`.dsh/sessions/s1/session.v2.jsonl.zst`, zlib.zstdCompressSync(Buffer.from([
    { type: 'session', id: id('deepseek'), cwd: cwd('deepseek') },
    { type: 'user/message', time: T, data: { source: { kind: 'user' }, content: say('deepseek') } },
  ].map((l) => JSON.stringify(l)).join('\n'))));
  write('.gemini/tmp/p1/.project_root', cwd('gemini'));
  write('.gemini/tmp/p1/chats/session-1.jsonl', [{ sessionId: id('gemini') }, { id: 'a', type: 'user', content: say('gemini'), timestamp: T }]);
  write(`.copilot/session-state/${id('copilot')}/events.jsonl`, [
    { type: 'session.start', data: { sessionId: id('copilot'), context: { cwd: cwd('copilot') } } },
    { type: 'user.message', timestamp: T, data: { content: say('copilot') } },
  ]);
  write(`.cursor/chats/w/${id('cursor')}/meta.json`, JSON.stringify({ cwd: cwd('cursor') }));
  const cu = new DatabaseSync(path.join(home, `.cursor/chats/w/${id('cursor')}/store.db`));
  cu.exec('CREATE TABLE blobs (id, data BLOB); CREATE TABLE meta (key, value)');
  cu.prepare('INSERT INTO blobs VALUES (?,?)').run('b1', Buffer.from(JSON.stringify({ role: 'user', content: `<user_query>${say('cursor')}</user_query>` })));
  cu.close();
  write('.pi/agent/sessions/p/1.jsonl', [{ type: 'session', id: id('pi'), cwd: cwd('pi') }, { type: 'message', timestamp: T, message: { role: 'user', content: say('pi') } }]);
  write(`.factory/sessions/p/${id('droid')}.jsonl`, [{ type: 'session_start', id: id('droid'), cwd: cwd('droid') }, { type: 'message', timestamp: T, message: { role: 'user', content: say('droid') } }]);
}

/** Put fake agent commands on the PATH that only record how they were called. */
export function fakeAgents({ home, write }, names) {
  for (const n of names) {
    const p = write(`bin/${n}`, `#!/bin/sh\n{ pwd; for a in "$@"; do printf '%s\\n' "$a"; done; } > "${home}/called"\n`);
    fs.chmodSync(p, 0o755);
  }
  return () => { const [cwd, ...args] = fs.readFileSync(path.join(home, 'called'), 'utf8').trimEnd().split('\n'); return { cwd, args }; };
}
