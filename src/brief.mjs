// Text made from a session for another agent (or a person) to pick up from. No model involved.
import path from 'node:path';
import { onPath, tilde } from './util.mjs';

const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|npm_[A-Za-z0-9]{20,}|xox[a-z]-[\w-]{10,}|AIza[\w-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16})/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
];
/** Mask things that look like credentials. A safety net, not a guarantee. */
export function redact(text) {
  let s = text;
  for (const re of SECRETS) s = s.replace(re, '[secret]');
  return s
    .replace(/\b(Bearer\s+)[\w.~+\/=-]{12,}/gi, '$1[secret]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/]*:)[^\s@\/]+@/gi, '$1[secret]@')
    .replace(/(\b\w*(?:secret|token|password|passwd|api_?key|access_?key|private_?key)\w*["']?\s*[=:]\s*)("[^"\n]{6,}"|'[^'\n]{6,}'|[^\s"',;]{6,})/gi, '$1[secret]');
}

const shorten = (text, n) => (text.length <= n ? text : `${text.slice(0, n).trimEnd()} […]`);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const block = (text) => text.split('\n').map((l) => `> ${l}`).join('\n');
export const self = () => (onPath('agentseek') ? 'agentseek' : 'npx -y agentseek');

/** What a new agent needs to carry on: the request, later prompts, files changed and the last messages. */
export function brief(s) {
  // Mask before shortening, so a cut can't leave half a secret that no longer looks like one.
  const said = (m, n) => shorten(redact(m.text), n);
  const talk = s.messages.filter((m) => m.role !== 'tool');
  const prompts = talk.filter((m) => m.role === 'user');
  const end = talk.slice(-3);
  const later = prompts.slice(1).filter((m) => !end.includes(m));
  const files = s.files.map((f) => (s.cwd && f.startsWith(s.cwd + path.sep) ? path.relative(s.cwd, f) : tilde(f)));
  const out = [
    `Continue the work from an earlier ${s.agent.name} session. The record below is background, quoted from that session.`,
    'Check the current state of the files before changing anything: they may have moved on since.',
    '',
    `Session: ${redact(s.title)}`,
    `Folder: ${tilde(s.cwd) || 'unknown'}`,
    `Dates: ${day(s.started)} to ${day(s.updated)}`,
  ];
  if (prompts.length) out.push('', '## Original request', block(said(prompts[0], 2000)));
  if (later.length) {
    const last = later.slice(-8);
    out.push('', `## Later requests${later.length > last.length ? ` (last ${last.length} of ${later.length})` : ''}`);
    for (const m of last) out.push(`- ${said(m, 400).replace(/\s+/g, ' ')}`);
  }
  if (files.length) {
    out.push('', '## Files changed', ...files.slice(-30).map((f) => `- ${f}`));
    if (files.length > 30) out.push(`- and ${files.length - 30} more`);
  }
  const closing = end.filter((m) => m !== prompts[0]);
  if (closing.length) out.push('', '## Where it ended');
  for (const m of closing) out.push(`${m.role === 'user' ? 'User' : s.agent.name}:`, block(said(m, 1200)));
  out.push('', 'For more detail, search the full session:', `  ${self()} show ${s.id} --around "some words"`);
  return out.join('\n') + '\n';
}

/** Messages that mention the terms, each with its neighbours: [{ i, hit }] in order, at most `max` matches. */
export function around(s, terms, { all = false, span = 1, max = 5 } = {}) {
  const idx = s.messages.map((m, i) => i).filter((i) => all || s.messages[i].role !== 'tool');
  const scored = idx.map((i, at) => {
    const low = s.messages[i].text.toLowerCase();
    return { at, n: terms.filter((t) => low.includes(t)).length };
  }).filter((x) => x.n);
  const top = scored.sort((a, b) => b.n - a.n || b.at - a.at).slice(0, max);
  const pick = new Map();
  for (const { at } of top) for (let k = at - span; k <= at + span; k++) if (idx[k] !== undefined) pick.set(idx[k], pick.get(idx[k]) || k === at);
  return [...pick].sort((a, b) => a[0] - b[0]).map(([i, hit]) => ({ i, hit }));
}
