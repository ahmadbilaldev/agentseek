// Projects get moved after a session ran in them. This finds where a folder went, and remembers the
// answer in agentseek's own config file.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, home, readJson } from './util.mjs';

const file = () => path.join(process.env.XDG_CONFIG_HOME || home('.config'), 'agentseek', 'moved.json');
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

let known;
const moves = () => (known ??= readJson(file()) ?? {});

export function remember(from, to) {
  known = { ...moves(), [from]: to };
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(known, null, 2) + '\n');
  } catch {} // only a convenience: ask again next time
}

/** The session folder as it is on disk now, or undefined if it is gone and we don't know where to. */
export function whereIs(cwd) {
  if (!cwd) return undefined;
  if (isDir(cwd)) return cwd;
  for (const [from, to] of Object.entries(moves()).sort((a, b) => b[0].length - a[0].length)) {
    if (!inside(cwd, from)) continue;
    const now = path.join(to, path.relative(from, cwd));
    if (isDir(now)) return now;
  }
  return undefined;
}

/**
 * Look for a missing folder by name: [{ dir, from, to }], where `from` -> `to` is the part that moved.
 * ~/a/shop/web is found at ~/b/shop/web by finding a "shop" that has a "web" in it.
 */
export function findMoved(cwd, { ms = 1500, depth = 6 } = {}) {
  let base = path.resolve(cwd);
  const gone = [];
  while (!isDir(base) && path.dirname(base) !== base) { gone.unshift(path.basename(base)); base = path.dirname(base); }
  if (!gone.length || !inside(cwd, HOME)) return [];

  const look = (root) => {
    const found = [], stop = Date.now() + ms;
    let level = [root];
    for (let d = 0; d < depth && level.length; d++) {
      const next = [];
      for (const dir of level) {
        if (Date.now() > stop) return found;
        let ents;
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
        if (ents.some((e) => e.name === '.git')) continue; // a project: nothing moved into it
        for (const e of ents) {
          if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || (dir === HOME && e.name === 'Library')) continue;
          const p = path.join(dir, e.name), k = gone.indexOf(e.name);
          if (k !== -1) {
            const now = path.join(p, ...gone.slice(k + 1));
            if (isDir(now)) found.push({ k, dir: now, from: path.join(base, ...gone.slice(0, k + 1)), to: p });
          }
          next.push(p);
        }
      }
      level = next;
    }
    return found;
  };
  // Most moves stay under the same top folder (~/Documents), which is much quicker to walk than all of home.
  const top = path.join(HOME, path.relative(HOME, cwd).split(path.sep)[0]);
  let found = isDir(top) ? look(top) : [];
  if (!found.length) found = look(HOME);
  const best = Math.min(...found.map((f) => f.k));
  return found.filter((f) => f.k === best).slice(0, 5).map(({ dir, from, to }) => ({ dir, from, to }));
}
