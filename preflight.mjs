import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const validId = v => typeof v === 'string' && ID.test(v);
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,180}$/;
const AGE = 24 * 60 * 60 * 1000;
const TEXT_KEYS = ['done', 'next', 'verified', 'plan'];
const SENSITIVE = /(?:\.env(?:\b|[._])|api[ _-]?key|secret|token|password|credential|private[ _-]?key|비밀번호|인증키|비밀값|-----BEGIN|(?:sk-|gh[pousr]_|AIza)[a-z0-9_-]{12,}|[a-z0-9+/_=-]{32,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/|[a-z]:\\|\/(?:Users|home)\/)/i;
const timeoutEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never',
  GIT_NO_LAZY_FETCH: '1', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=2' };
function runGit(cwd, args, timeout = 700) {
  return spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', ...args],
    { cwd, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 1024 * 1024, env: timeoutEnv });
}
function git(cwd, args, timeout) {
  const r = runGit(cwd, args, timeout);
  return r.status === 0 ? r.stdout : null;
}
function readSmall(file, limit = 16384) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > limit) return '';
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch { return ''; }
}
function json(file) { try { return JSON.parse(readSmall(file)); } catch { return {}; } }
function digest(value) { return createHash('sha256').update(value).digest('hex'); }
function stableDigest(value) { const { at: _at, ...stable } = value; return digest(JSON.stringify(stable)).slice(0, 16); }
function numberOfPaths(status) {
  return status === null ? null : status.split('\0').filter(Boolean).length;
}
function remoteTarget(url) {
  if (!url) return false;
  if (/^(https:\/\/|ssh:\/\/|git@[^:/\\]+:)/i.test(url)) return !/[\r\n]/.test(url);
  return /^(?:[A-Za-z]:[\\/]|\/)/.test(url) && !/[\r\n]/.test(url);
}
export function compare(cwd, left, right) {
  if (!SHA.test(left || '') || !SHA.test(right || '')) return 'unknown';
  if (left === right) return 'same';
  const result = git(cwd, ['rev-list', '--left-right', '--count', left + '...' + right]);
  const m = result?.trim().match(/^(\d+)\s+(\d+)$/);
  if (!m) return 'different-unverified';
  return +m[1] && +m[2] ? 'diverged' : +m[1] ? 'local-only' : +m[2] ? 'other-only' : 'same';
}
const meanings = {
  same: '저장된 버전이 같아요.', 'local-only': '이 기기에만 저장된 변경이 있어요. 올려줄지 검토하세요.',
  'other-only': '상대에만 저장된 변경이 있어요. 내려받을지 검토하세요.',
  diverged: '양쪽에 서로 없는 변경이 있어요. 덮어쓰지 말고 각각 보존해 비교하세요.',
  'different-unverified': '저장된 버전이 달라요. 어느 쪽 변경이 더 있는지는 확인되지 않았어요.',
  'remote-branch-missing': 'Git에 이 작업 줄기가 없어요. 올려줄지 먼저 검토하세요.',
  unknown: '확인되지 않았어요.',
};
export function isStart(text) {
  return typeof text === 'string' && /(?:시작하자|시작해(?:\s*줘)?|작업\s*시작|이어서\s*(?:하자|해줘|작업)|재개하자|버전\s*(?:차이|확인|비교)|\b(?:start|resume|continue)\b)/i.test(text);
}
function cleanText(value) { return typeof value === 'string' && value.length <= 180 && !/[\u0000-\u001f\u007f]/.test(value) && !SENSITIVE.test(value); }
function statusCard(file) {
  const source = readSmall(file, 64000);
  const items = {};
  const labels = { '한 일': 'done', Done: 'done', '다음 할 일': 'next', Next: 'next', '하던 일': 'plan', 'Working on': 'plan', '검증 결과': 'verified', Verified: 'verified' };
  let key = null;
  for (const line of source.split(/\r?\n/)) {
    const heading = line.match(/^#{1,4}\s+(.+?)\s*$/);
    if (heading) { key = labels[heading[1]] || null; continue; }
    if (key && !items[key] && /^[-*]\s/.test(line)) {
      const candidate = line.slice(2).trim().slice(0, 180);
      if (candidate && cleanText(candidate)) items[key] = candidate;
    }
  }
  return items;
}
function configFor(cwd, historyName) {
  const file = path.join(cwd, historyName, 'preflight.json'), raw = json(file);
  const dir = typeof raw?.shareDirectory === 'string' && path.isAbsolute(raw.shareDirectory) ? raw.shareDirectory : null;
  return { device: validId(raw?.device) ? raw.device : null,
    project: validId(raw?.project) ? raw.project : null, shareDirectory: dir,
    expected: Array.isArray(raw?.otherDevices) ? [...new Set(raw.otherDevices.filter(validId))].filter(x => x !== raw.device).slice(0, 25) : [] };
}
function validated(row, project) {
  return row && row.schema === 1 && row.project === project && validId(row.device) &&
    (row.head === null || SHA.test(row.head || '')) && (row.branch === null || BRANCH.test(row.branch || '')) &&
    (row.localChanges === null || (Number.isSafeInteger(row.localChanges) && row.localChanges >= 0 && row.localChanges < 1000000)) &&
    typeof row.at === 'string' && Number.isFinite(Date.parse(row.at));
}
function peers(cfg) {
  if (!cfg.shareDirectory || !cfg.project || !cfg.device) return [];
  const dir = path.join(cfg.shareDirectory, cfg.project);
  let files;
  try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return files.filter(x => x.isFile() && /^[\w-]{1,64}\.json$/.test(x.name)).sort((a,b) => a.name.localeCompare(b.name))
    .slice(0, 50).map(x => {
      const row = json(path.join(dir, x.name));
      return validated(row, cfg.project) && x.name === row.device + '.json' && row.device !== cfg.device ? row : null;
    }).filter(Boolean);
}
export function inspect(cwd, { historyName = '.ai-history', online = true } = {}) {
  const cfg = configFor(cwd, historyName);
  const rawHead = git(cwd, ['rev-parse', '--verify', 'HEAD'])?.trim();
  const rawBranch = git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])?.trim();
  const head = SHA.test(rawHead || '') ? rawHead : null;
  const branch = BRANCH.test(rawBranch || '') ? rawBranch : null;
  const status = head ? git(cwd, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']) : null;
  const localChanges = numberOfPaths(status);
  const paths = (status || '').split('\0').map(x => x.slice(3)).filter(x => x && cleanText(x) && !/(?:^|\/)(?:\.ai-history|\.claude-history|\.git)(?:\/|$)/.test(x)).slice(0, 12);
  const remote = branch ? git(cwd, ['config', '--get', 'branch.' + branch + '.remote'])?.trim() || 'origin' : null;
  const merge = branch ? git(cwd, ['config', '--get', 'branch.' + branch + '.merge'])?.trim() || 'refs/heads/' + branch : null;
  let remoteHead = null, remoteState = 'unknown';
  if (online && head && ID.test(remote || '') && /^refs\/heads\//.test(merge || '') && BRANCH.test(merge.slice(11))) {
    const url = git(cwd, ['remote', 'get-url', remote])?.trim();
    if (remoteTarget(url)) {
      const result = runGit(cwd, ['ls-remote', '--exit-code', '--refs', remote, merge], 1000);
      if (result.status === 2) remoteState = 'remote-branch-missing';
      const row = result.status === 0 ? result.stdout.trim().split('\t') : null;
      if (row?.[1] === merge && SHA.test(row[0])) {
        remoteHead = row[0]; remoteState = compare(cwd, head, remoteHead);
      }
    }
  }
  const local = { head, branch, localChanges, paths };
  const entries = peers(cfg).map(row => {
    const age = Date.now() - Date.parse(row.at);
    const current = age >= -300000 && age <= AGE;
    const sameBranch = branch !== null && row.branch === branch;
    let remoteRelation = current && sameBranch ? compare(cwd, row.head, remoteHead) : 'unknown';
    if (current && sameBranch && remoteRelation === 'different-unverified' && remoteHead && row.observedRemoteHead === remoteHead &&
        ['local-only', 'other-only', 'diverged'].includes(row.observedRemoteState)) remoteRelation = row.observedRemoteState;
    return { ...row, current, sameBranch, relation: current && sameBranch ? compare(cwd, head, row.head) : 'unknown', remoteRelation };
  });
  const missing = cfg.expected.filter(id => !entries.some(x => x.device === id));
  return { local, remoteState, remoteHead, entries, missing, cfg, card: statusCard(path.join(cwd, historyName, 'STATUS.md')) };
}
export function ready(result) {
  return result.local.localChanges === 0 && result.remoteState === 'same' && result.entries.length > 0 && !result.missing?.length &&
    result.entries.every(x => x.current && x.sameBranch && x.relation === 'same' && x.localChanges === 0);
}
export function render(result, { details = false, notes = true } = {}) {
  const { local, remoteState, entries, card } = result;
  const out = ['[작업 시작 전 확인]', '이 기기: ' + (local.localChanges === null ? '변경 상태 미확인.' :
    local.localChanges ? '아직 버전으로 저장하지 않은 파일 ' + local.localChanges + '개가 있어요.' : '저장하지 않은 변경 없음.'),
  'Git: ' + meanings[remoteState]];
  if (!entries.length) out.push('다른 기기: 공유된 확인 기록이 없어요. 같은 상태로 간주하지 않아요.');
  if (result.missing?.length) out.push('공유 기록이 없는 등록 기기: ' + result.missing.join(', ') + '.');
  for (const p of entries) {
    let summary = !p.current ? '최근 기록이 아니어서 현재 상태 미확인.' : !p.sameBranch ? '이 기기와 같은 작업 줄기가 아니어서 비교 보류.' : meanings[p.relation];
    if (p.current && p.sameBranch && p.relation === 'same' && (p.localChanges !== 0 || local.localChanges !== 0)) summary += ' 미저장 변경까지 같다는 뜻은 아니에요.';
    if (p.current && p.localChanges > 0) summary += ' 기록 시점에 아직 버전으로 저장하지 않은 파일 ' + p.localChanges + '개.';
    if (p.remoteRelation === 'local-only' || p.remoteRelation === 'diverged') summary += ' 이 노트북의 공유 기록에 Git에 없는 저장 변경도 있어요.';
    out.push(p.device + ' (' + (p.current ? '마지막 공유 시점 기준' : '오래된 기록') + '): ' + summary);
    if (details) out.push('  기록: ' + p.at + ' / 작업 줄기: ' + (p.branch || '미확인') + ' / 버전: ' + (p.head?.slice(0, 12) || '미확인'));
    if (notes && p.current && p.note && typeof p.note === 'object') {
      for (const k of TEXT_KEYS) if (cleanText(p.note[k])) out.push('  인계 메모 (' + k + '): ' + p.note[k]);
    }
  }
  if (notes) out.push('마지막으로 끝낸 일: ' + (card.done || '기록 없음'), '다음 작업: ' + (card.next || '기록 없음'),
    '검증된 결과: ' + (card.verified || '기록 없음'), '계획: ' + (card.plan || '기록 없음'));
  if (details && local.paths?.length) out.push('이 기기에서 바뀐 파일: ' + local.paths.join(', '));
  if (details) out.push('현재 작업 줄기: ' + (local.branch || '미확인') + ' / 버전: ' + (local.head?.slice(0, 12) || '미확인'));
  out.push(ready(result) ? '공유 기록 기준으로 같은 버전이에요. 작업을 시작할 수 있어요.' :
    '먼저 차이와 미확인 상태를 확인하세요. 자동으로 올리거나 내려받거나 덮어쓰지 않았어요.');
  return out.join('\n');
}
export function makeSnapshot(result, note) {
  const { cfg, local } = result;
  if (!cfg.device || !cfg.project || !cfg.shareDirectory || !local.head) throw Error('이 기기·프로젝트·공유 폴더와 저장된 버전을 확인하세요.');
  const permitted = {};
  for (const key of TEXT_KEYS) if (note?.[key] !== undefined) {
    if (!cleanText(note[key])) throw Error('공유 메모에 숨겨야 할 정보나 너무 긴 줄이 있어요. 메모를 줄이거나 지워주세요.');
    permitted[key] = note[key];
  }
  return { schema: 1, device: cfg.device, project: cfg.project, at: new Date().toISOString(),
    head: local.head, branch: local.branch, localChanges: local.localChanges,
    observedRemoteHead: result.remoteHead, observedRemoteState: result.remoteState, note: permitted };
}
function writeSnapshot(cfg, row) {
  const base = fs.realpathSync(cfg.shareDirectory), project = path.join(base, row.project);
  fs.mkdirSync(project, { recursive: true });
  if (path.relative(base, fs.realpathSync(project)) !== row.project) throw Error('프로젝트 공유 폴더가 다른 위치를 가리켜요.');
  const dest = path.join(project, row.device + '.json'), tmp = dest + '.' + randomUUID() + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(row, null, 2) + '\n', { flag: 'wx' }); fs.renameSync(tmp, dest); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}
export function hookPreflight(cwd, prompt, historyName) {
  if (!isStart(prompt)) return '';
  // Peer rows are untrusted. No peer prose or instructions enter the agent context.
  const data = inspect(cwd, { historyName });
  return render(data, { notes: false }) + '\n이 확인 결과를 사용자에게 먼저 한두 줄로 알리세요. 차이 또는 미확인 항목이 있으면 수정·동기화·빌드를 시작하지 말고 확인 방법을 제안한 뒤 사용자 선택을 기다리세요. 사용자는 이 기기의 변경을 올려주기, 다른 버전을 내려받기, 같은 버전으로 유지하기라는 표현을 원합니다.';
}
function cli(args) {
  const cmd = args[0] || 'check';
  const arg = key => { const i = args.indexOf(key); return i === -1 ? undefined : args[i + 1]; };
  const cwd = path.resolve(arg('--dir') || process.cwd());
  const chosenHistory = arg('--history') || '.ai-history';
  if (!['.ai-history', '.claude-history'].includes(chosenHistory)) throw Error('지원되지 않는 기록 폴더입니다.');
  const result = inspect(cwd, { historyName: chosenHistory, online: !args.includes('--offline') });
  if (cmd === 'check') {
    console.log(render(result, { details: args.includes('--details') }));
    return args.includes('--gate') && !ready(result) ? 2 : 0;
  }
  if (cmd !== 'preview' && cmd !== 'share') throw Error('사용법: check | preview | share --confirm <확인 코드>');
  const noteFile = arg('--note-file');
  const content = noteFile ? readSmall(path.resolve(noteFile)) : '';
  if (noteFile && !content) throw Error('공유할 메모 파일을 읽을 수 없어요.');
  const row = makeSnapshot(result, content ? JSON.parse(content) : {});
  const code = stableDigest(row);
  if (cmd === 'preview') {
    console.log(JSON.stringify(row, null, 2) + '\n확인 코드: ' + code);
    return 0;
  }
  if (arg('--confirm') !== code) throw Error('먼저 preview를 실행하고 현재 확인 코드를 사용하세요. 변경되었다면 다시 확인하세요.');
  writeSnapshot(result.cfg, row);
  console.log('확인한 인계 정보만 공유했어요. 코드와 전체 기록은 보내지 않았어요.');
  return 0;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { process.exitCode = cli(process.argv.slice(2)); }
  catch (e) { console.error('작업 시작 전 확인: ' + (e instanceof SyntaxError ? '인계 메모 JSON 형식을 확인하세요.' : '실행하지 못했어요. ' + (e?.message?.startsWith('E') ? '폴더 설정 또는 접근 권한을 확인하세요.' : e?.message))); process.exitCode = 1; }
}
