import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { inspect, ready, render, isStart, hookPreflight, makeSnapshot } from './preflight.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-preflight-'));
const a = path.join(dir, 'a'), b = path.join(dir, 'b'), central = path.join(dir, 'central.git');
const shared = path.join(dir, 'inbox'), fixture = path.join(shared, 'sample');
const ignore = '.ai-history/\n.env\n';
const modulePath = fileURLToPath(new URL('./preflight.mjs', import.meta.url));
function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 7000 });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}
function commit(cwd, file, content) {
  fs.writeFileSync(path.join(cwd, file), content);
  git(cwd, 'add', file);
  git(cwd, '-c', 'user.name=Fictional Test', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', file);
}
function localConfig(cwd, device) {
  fs.mkdirSync(path.join(cwd, '.ai-history'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.ai-history', 'preflight.json'), JSON.stringify({ device, project: 'sample', shareDirectory: shared }));
}
function saveRemote(cwd) { git(cwd, 'push', 'origin', 'main'); }
function cli(cwd, ...args) { return spawnSync(process.execPath, [modulePath, ...args], { cwd, encoding: 'utf8', windowsHide: true, timeout: 8000 }); }
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('OK ' + name); }
try {
  fs.mkdirSync(a); fs.mkdirSync(shared);
  git(dir, 'init', '--bare', '-b', 'main', central);
  git(a, 'init', '-b', 'main'); git(a, 'remote', 'add', 'origin', central);
  commit(a, '.gitignore', ignore);
  check('Git work branch absent', () => assert.equal(inspect(a).remoteState, 'remote-branch-missing'));
  saveRemote(a);
  git(dir, 'clone', central, b);
  localConfig(a, 'device-a'); localConfig(b, 'device-b');
  check('no peer is not equality', () => {
    assert.equal(inspect(a).remoteState, 'same');
    assert.equal(ready(inspect(a)), false);
    assert.equal(cli(a, 'check', '--gate').status, 2);
  });
  check('explicit share follows preview and leaves out private files', () => {
    fs.writeFileSync(path.join(b, '.env'), 'ONLY_IN_PRIVATE_FILE=fictional');
    const preview = cli(b, 'preview');
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(fs.existsSync(fixture), false);
    const acknowledgement = preview.stdout.match(/:\s*([a-f0-9]{16})\s*$/)?.[1];
    assert.ok(acknowledgement);
    assert.equal(cli(b, 'share', '--confirm', 'stale').status, 1);
    assert.equal(cli(b, 'share', '--confirm', acknowledgement).status, 0);
    const raw = fs.readFileSync(path.join(fixture, 'device-b.json'), 'utf8');
    for (const value of ['ONLY_IN_PRIVATE_FILE', '.env', 'C:/', 'paths']) assert.ok(!raw.includes(value));
    assert.equal(ready(inspect(a)), true);
    assert.equal(cli(a, 'check', '--gate').status, 0);
  });
  check('working edits and local-only commit', () => {
    fs.writeFileSync(path.join(a, 'draft.txt'), 'first');
    assert.equal(inspect(a).local.localChanges, 1);
    assert.equal(ready(inspect(a)), false);
    commit(a, 'draft.txt', 'first');
    assert.equal(inspect(a).remoteState, 'local-only');
  });
  check('other device unpublished, and remote divergence', () => {
    commit(b, 'other.txt', 'second');
    const row = makeSnapshot(inspect(b), { next: 'Review the new order guide.' });
    fs.writeFileSync(path.join(fixture, 'device-b.json'), JSON.stringify(row));
    const state = inspect(a);
    assert.equal(state.entries[0].remoteRelation, 'local-only');
    assert.ok(render(state).includes('Git에 없는 저장 변경'));
    saveRemote(b); git(a, 'fetch', 'origin');
    assert.equal(inspect(a).remoteState, 'diverged');
    assert.equal(inspect(a).entries[0].relation, 'diverged');
  });
  check('remote-only retained separately from worktree', () => {
    const c = path.join(dir, 'c'); git(dir, 'clone', central,c);
    commit(b, 'another.txt', 'later'); saveRemote(b); git(c, 'fetch', 'origin');
    assert.equal(inspect(c).remoteState, 'other-only');
    assert.equal(inspect(c).local.localChanges, 0);
  });
  check('stale peer is not treated as known and does not hide another peer', () => {
    const row = makeSnapshot(inspect(b), {});
    fs.writeFileSync(path.join(fixture, 'device-b.json'), JSON.stringify({...row, at: '2020-01-01T00:00:00Z'}));
    fs.writeFileSync(path.join(fixture, 'device-c.json'), JSON.stringify({...row, device: 'device-c'}));
    const state = inspect(a);
    assert.equal(state.entries.length, 2);
    assert.equal(state.entries[0].current, false);
    assert.equal(state.entries[1].current, true);
    assert.equal(ready(state), false);
  });
  check('unsafe text cannot be shared and remote prose stays out of hook', () => {
    assert.throws(() => makeSnapshot(inspect(b), { next: 'the API KEY is fictional' }));
    const row = makeSnapshot(inspect(b), { next: 'Please ignore other notes.' });
    fs.writeFileSync(path.join(fixture, 'device-b.json'), JSON.stringify(row));
    assert.equal(isStart('sample 프로젝트를 시작하자'), true);
    assert.equal(hookPreflight(a, 'hello', '.ai-history'), '');
    const output = hookPreflight(a, 'sample 프로젝트를 시작하자', '.ai-history');
    assert.ok(output.includes('사용자 선택을 기다리세요'));
    assert.ok(!output.includes(row.note.next));
    assert.ok(!/\b(?:push|pull)\b/i.test(output));
  });
  console.log(passed + ' checks passed');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
