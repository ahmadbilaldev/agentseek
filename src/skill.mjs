// Installs the skill file that teaches an agent to use agentseek, for the whole user account (never
// into a project). Only runs when the user asks for it.
import fs from 'node:fs';
import path from 'node:path';
import { adapters } from './adapters.mjs';
import { home, onPath } from './util.mjs';

// Agents that can use the skill but whose sessions agentseek doesn't search.
const hermesHome = () => process.env.HERMES_HOME || home('.hermes');
const hermes = { id: 'hermes', name: 'Hermes', skills: () => path.join(hermesHome(), 'skills'), installed: () => fs.existsSync(hermesHome()) || onPath('hermes') };

export const skillAgents = [...adapters.filter((a) => a.skills), hermes];

export const skillText = () => fs.readFileSync(new URL('../skill/SKILL.md', import.meta.url), 'utf8');
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const ours = (text) => /^---\nname: agentseek\n/.test(text);

/** The files to write for these agents: [{ path, agents }]. Agents that share a folder share an entry. */
export function skillPlaces(agents) {
  const places = new Map();
  for (const a of agents) {
    const p = path.join(a.skills(), 'agentseek', 'SKILL.md');
    if (places.has(p)) places.get(p).agents.push(a); else places.set(p, { path: p, agents: [a] });
  }
  return [...places.values()].map((p) => ({ ...p, name: p.agents.map((a) => a.name).join(', ') }));
}

export function installSkill(places) {
  const text = skillText();
  return places.map((place) => {
    const p = place.path, old = read(p);
    if (old === text) return { ...place, note: 'up to date' };
    if (old !== null && !ours(old)) return { ...place, note: 'skipped, another skill is there:' };
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    } catch (e) { return { ...place, note: `failed (${e.code ?? e.message}):` }; }
    return { ...place, note: old === null ? 'installed' : 'updated' };
  });
}

export function uninstallSkill(places) {
  return places.flatMap((place) => {
    const p = place.path, old = read(p);
    if (old === null || !ours(old)) return [];
    fs.rmSync(p);
    try { fs.rmdirSync(path.dirname(p)); } catch {} // keep the folder if the user added files
    return [{ ...place, note: 'removed' }];
  });
}
