import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AGENTS, claudeSession, codexSession, fakeAgents, makeHome, oneOfEach, uuid } from './fixtures.mjs';
import { redact } from '../src/brief.mjs';
import { editedFiles } from '../src/util.mjs';

const withHome = (fn) => { const h = makeHome(); try { return fn(h); } finally { h.remove(); } };

describe('every agent', () => {
  let h, found;
  before(() => { h = makeHome(); oneOfEach(h); found = h.run(['zebra', '--json']).json(); });
  after(() => h.remove());
  for (const [i, a] of AGENTS.entries()) test(`${a}: id, folder and text`, () => {
    const s = found.find((x) => x.agent === a);
    assert.ok(s, 'session found');
    assert.equal(s.id, uuid(i + 1));
    assert.equal(s.cwd, `/work/${a}`);
    assert.equal(s.matches[0].role, 'user');
    assert.match(s.matches[0].text, new RegExp(`^zebra question for ${a}`));
    assert.ok(s.resume.includes(s.id));
  });
  for (const a of ['claude', 'codex', 'opencode', 'commandcode']) test(`${a}: edited files`, () => {
    assert.deepEqual(found.find((x) => x.agent === a).files, [`/work/${a}/src/a.ts`]);
  });
  test('doctor reads them all, and reports one it cannot', () => {
    assert.equal(h.run(['doctor']).status, 0);
    h.write('.codex/sessions/2026/01/02/rollout-2026-01-02T11-00-00-' + uuid(99) + '.jsonl.zst', 'not zstd');
    const r = h.run(['doctor', '--json']);
    assert.equal(r.status, 1);
    assert.equal(r.json().find((x) => x.agent === 'codex').failed.length, 1);
  });
});

test('--version prints the package version', () => withHome((h) => {
  const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const flag of ['--version', '-v']) assert.equal(h.run([flag]).stdout, version + '\n');
}));

test('query: case-insensitive, AND-ed, phrases, special characters', () => withHome((h) => {
  h.write(`.claude/projects/p/${uuid(1)}.jsonl`, claudeSession(uuid(1), '/work/a', [['user', 'Fix the Rate Limit (v2.0) in ÜBER service']]));
  const n = (...q) => h.run([...q, '--json']).json().length;
  assert.equal(n('RATE', 'fix'), 1);
  assert.equal(n('"rate limit"'), 1);
  assert.equal(n('"limit rate"'), 0);
  assert.equal(n('rate', 'missing'), 0);
  assert.equal(n('(v2.0)'), 1);
  assert.equal(n('v2x0'), 0);
  assert.equal(n('über'), 1);
}));

test('automated and temp-folder sessions are hidden, counted, and shown on request', () => withHome((h) => {
  const put = (n, cwd, meta) => h.write(`.codex/sessions/2026/01/02/rollout-2026-01-02T10-00-00-${uuid(n)}.jsonl`, codexSession(uuid(n), cwd, [['user', `panda ${n}`]], meta));
  put(1, '/work/a');
  put(2, '/work/a', { source: { subagent: { other: 'guardian' } } });
  put(3, '/private/tmp/x');
  put(4, '/tmpfiles/x');
  assert.deepEqual(h.run(['panda', '--json']).json().map((s) => s.id).sort(), [uuid(1), uuid(4)]);
  const all = h.run(['panda', '--json', '--automated']).json();
  assert.equal(all.length, 4);
  assert.equal(all.find((s) => s.id === uuid(2)).automated, 'automatic review');
  assert.match(h.run(['panda', '--plain']).stderr, /2 automated or temp-folder sessions hidden/);
  assert.match(h.run(['"panda 2"', '--plain']).stderr, /No sessions match.*1 automated/);
}));

test('repeats fold into one result, but not across folders or in --json', () => withHome((h) => {
  for (const [n, cwd] of [[1, '/work/a'], [2, '/work/a'], [3, '/work/a'], [4, '/work/b']]) h.write(`.claude/projects/p/${uuid(n)}.jsonl`, claudeSession(uuid(n), cwd, [['user', `text ${n}`]], 'Same title'));
  const plain = h.run(['--plain']).stdout;
  assert.equal(plain.match(/Same title/g).length, 2);
  assert.match(plain, /Same title ×3/);
  assert.equal(h.run(['--json']).json().length, 4);
  // A group counts once towards the limit.
  assert.equal(h.run(['--plain', '-n', '2']).stdout.match(/Same title/g).length, 2);
}));

test('--file: edited before mentioned, by path ending, whole names only', () => withHome((h) => {
  const edit = (file) => ['assistant', [{ type: 'tool_use', name: 'Write', input: { file_path: file, content: '' } }]];
  h.write(`.claude/projects/p/${uuid(1)}.jsonl`, claudeSession(uuid(1), '/old/shop', [['user', 'one'], edit('/old/shop/src/auth.ts')]));
  h.write(`.claude/projects/p/${uuid(2)}.jsonl`, claudeSession(uuid(2), '/old/shop', [['user', 'look at src/auth.ts please'], ['assistant', 'ok'], ['user', 'later']]));
  h.write(`.claude/projects/p/${uuid(3)}.jsonl`, claudeSession(uuid(3), '/old/shop', [['user', 'three'], edit('/old/shop/src/oauth.ts')]));
  assert.deepEqual(h.run(['--file', 'src/auth.ts', '--json']).json().map((s) => [s.id, s.file]), [[uuid(1), 'edited'], [uuid(2), 'mentioned']]);
  assert.deepEqual(h.run(['--file', './auth.ts', '--json', '-n', '1']).json().map((s) => s.id), [uuid(1)]);
  assert.equal(h.run(['--file', 'nope.ts', '--json']).json().length, 0);
}));

test('--brief and show --around give an agent short, relevant text', () => withHome((h) => {
  const filler = Array.from({ length: 20 }, (_, i) => ['assistant', `filler ${i}`]);
  h.write(`.claude/projects/p/${uuid(1)}.jsonl`, claudeSession(uuid(1), '/work/a', [['user', 'start'], ...filler, ['user', 'walrus ' + 'x'.repeat(5000)], ...filler]));
  const asking = claudeSession(uuid(2), '/work/a', [['user', 'where did we discuss the walrus?']]);
  asking[0].timestamp = new Date().toISOString();
  h.write(`.claude/projects/p/${uuid(2)}.jsonl`, asking);
  const [first, second] = h.run(['walrus', '--brief']).stdout.split('\n\n');
  assert.ok(first.startsWith(uuid(1)) && !first.includes('active now'), 'older sessions come first');
  assert.ok(second.startsWith(uuid(2)) && second.includes('active now, may be this conversation'));
  const one = h.run(['walrus', '--brief', '-n', '1']).stdout;
  assert.ok(one.startsWith(uuid(1)) && one.includes('There are more'), 'the asking session does not take the only place');
  for (const words of [['agents'], ['doctor'], ['skill', 'install']]) assert.match(h.run([...words, '--brief', '--yes']).stdout, /No sessions match/, 'words, not commands');
  const near = h.run(['show', uuid(1), '--around', 'walrus']).stdout;
  assert.match(near, /walrus/);
  assert.match(near, /filler 19[\s\S]*walrus[\s\S]*filler 0/);
  assert.ok(near.length < 2500);
  assert.equal(h.run(['show', uuid(1), '--around', 'zzz']).status, 1);
}));

test('continue --print: request, files, ending, no secrets', () => withHome((h) => {
  const key = 'ghp_' + 'a1B2'.repeat(9);
  h.write(`.claude/projects/p/${uuid(1)}.jsonl`, claudeSession(uuid(1), '/work/a', [
    ['user', `Fix login. ${'pad '.repeat(494)}token ${key}`],
    ['assistant', [{ type: 'tool_use', name: 'Edit', input: { file_path: '/work/a/src/login.ts' } }]],
    ['user', 'also the logout'], ['assistant', 'one'], ['assistant', 'two'], ['assistant', 'Both fixed; tests still to write.'],
  ]));
  const text = h.run(['continue', uuid(1), '--print']).stdout;
  assert.match(text, /## Original request\n> Fix login/);
  assert.match(text, /## Later requests\n- also the logout/);
  assert.match(text, /## Files changed\n- src\/login\.ts/);
  assert.match(text, /tests still to write/);
  assert.ok(!text.includes('ghp_'), 'a secret cut in half by the length limit is still masked');
  assert.match(h.run(['continue', uuid(1), '--in', 'codex']).stderr, /needs a terminal/);
}));

test('redact masks credentials and leaves ordinary text alone', () => {
  for (const s of ['sk-ant-api03-abcdefghijklmnop1234', 'AKIAABCDEFGHIJKLMNOP', 'DB_PASSWORD=hunter2hunter2', 'Authorization: Bearer abcdef1234567890', 'postgres://me:s3cretpw@host/db', '"apiKey": "abcdef123456"']) assert.match(redact(s), /\[secret\]/, s);
  for (const s of ['the token expired', 'src/token.ts', 'https://example.com/a:b@c', 'task-list and sk-1']) assert.equal(redact(s), s);
});

test('editedFiles: edit tools and patches, not reads', () => {
  assert.deepEqual(editedFiles('Edit', { file_path: '/a b.ts' }), ['/a b.ts']);
  assert.deepEqual(editedFiles('Read', { file_path: '/a.ts' }), []);
  assert.deepEqual(editedFiles('write_file', '{"path":"x.ts"}'), ['x.ts']);
  assert.deepEqual(editedFiles('shell', { command: 'apply_patch <<E\n*** Add File: n.ts\n+1\n*** Update File: o.ts\n*** Move to: p.ts\n' }), ['n.ts', 'o.ts', 'p.ts']);
});

test('resume: right folder, and a remembered move', () => withHome((h) => {
  const called = fakeAgents(h, ['claude', 'codex']);
  const now = path.join(h.home, 'Documents/new/shop'), old = path.join(h.home, 'Documents/shop');
  fs.mkdirSync(path.join(now, 'web'), { recursive: true });
  h.write(`.claude/projects/p/${uuid(1)}.jsonl`, claudeSession(uuid(1), now, [['user', 'a']]));
  h.write(`.codex/sessions/2026/01/02/rollout-2026-01-02T10-00-00-${uuid(2)}.jsonl`, codexSession(uuid(2), path.join(old, 'web'), [['user', 'b']]));
  assert.equal(h.run(['resume', uuid(1)]).status, 0);
  assert.deepEqual(called(), { cwd: now, args: ['--resume', uuid(1)] });
  // Without a terminal it can't ask, so it says what it did.
  const r = h.run(['resume', uuid(2)]);
  assert.match(r.stderr, /no longer exists/);
  assert.equal(called().cwd, h.home);
  h.write('.config/agentseek/moved.json', JSON.stringify({ [old]: now }));
  h.run(['resume', uuid(2)]);
  assert.deepEqual(called(), { cwd: path.join(now, 'web'), args: ['resume', '-C', path.join(now, 'web'), uuid(2)] });
}));

describe('skill install', () => {
  const file = (dir) => path.join(dir, 'agentseek/SKILL.md');
  const listed = (h) => fs.readdirSync(h.home, { recursive: true }).filter((p) => p.endsWith('agentseek/SKILL.md')).sort();

  test('one global copy per folder, and only after being told', () => withHome((h) => {
    oneOfEach(h);
    fs.mkdirSync(path.join(h.home, '.hermes'));
    const asked = h.run(['skill', 'install']);
    assert.match(asked.stderr, /Say which agents with --agent \(found: .*deepseek.*hermes\)/);
    assert.deepEqual(listed(h), []);
    assert.equal(h.run(['skill', 'install', '--yes']).status, 0);
    assert.deepEqual(listed(h), ['.agents/skills', '.claude/skills', '.hermes/skills'].map(file));
    assert.match(h.run(['skill', 'install', '--yes']).stdout, /Claude Code: up to date/);
    h.run(['skill', 'uninstall']);
    assert.deepEqual(listed(h), []);
  }));
  test('each agent goes to the folder it reads', () => {
    for (const a of [...AGENTS, 'hermes']) withHome((h) => {
      assert.equal(h.run(['skill', 'install', '-a', a]).status, 0, a);
      assert.deepEqual(listed(h), [file(a === 'claude' ? '.claude/skills' : a === 'hermes' ? '.hermes/skills' : '.agents/skills')], a);
    });
  });
  test('without Hermes installed, nothing is written for it', () => withHome((h) => {
    oneOfEach(h);
    h.run(['skill', 'install', '--yes']);
    assert.ok(!fs.existsSync(path.join(h.home, '.hermes')));
  }));
  test("someone else's skill of the same name is left alone", () => withHome((h) => {
    const p = h.write(file('.agents/skills'), 'someone else wrote this');
    const r = h.run(['skill', 'install', '-a', 'codex']);
    assert.match(r.stdout, /skipped/);
    assert.equal(r.status, 1);
    h.run(['skill', 'uninstall']);
    assert.equal(fs.readFileSync(p, 'utf8'), 'someone else wrote this');
  }));
});
