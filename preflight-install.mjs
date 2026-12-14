import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const mark = '// AI_HISTORY_PREFLIGHT_V1';
const oldReader = "  const reader = mentionReader || (held && held.reader) || '';";
const newReader = "  const reader = [preflight, mentionReader || (held && held.reader) || ''].filter(Boolean).join('\\n\\n');";
function install(target, apply) {
  const file = path.join(target, 'prompt-submit.mjs');
  const moduleFile = path.join(target, 'preflight.mjs');
  const sourceModule = fs.readFileSync(path.join(here, 'preflight.mjs'));
  let source = fs.readFileSync(file, 'utf8');
  const seen = source.includes(mark);
  if (!seen) {
    if (source.split(oldReader).length !== 2) throw Error('기존 훅 위치를 정확히 확인하지 못해 변경하지 않았어요.');
    const code = [
      mark,
      '  let preflight = "";',
      '  try {',
      '    const { hookPreflight } = await import("./preflight.mjs");',
      '    const historyName = typeof historyDirName === "function" ? historyDirName(env) : (env.AUTO_HISTORY_DIRNAME || ".ai-history");',
      '    if (typeof raw === "string") preflight = hookPreflight(r.anchor, raw, historyName);',
      '  } catch { /* 기존 기록은 점검 오류와 별개로 유지한다. */ }',
      newReader,
    ].join('\n');
    source = source.replace(oldReader, code);
  }
  if (!apply) { console.log(seen ? '이미 작업 시작 알림 연결됨.' : '작업 시작 알림 추가 가능. 아직 변경하지 않았어요.'); return; }
  const suffix = '.preflight-' + randomUUID() + '.mjs', staged = file + suffix;
  if (!seen) {
    try {
      fs.writeFileSync(staged, source, { flag: 'wx' });
      if (spawnSync(process.execPath, ['--check', staged], { windowsHide: true, timeout: 5000 }).status !== 0) throw Error('훅 문법 확인에 실패했어요.');
      if (path.resolve(target) !== here) {
        fs.mkdirSync(path.join(target, 'backup'), { recursive: true });
        fs.copyFileSync(file, path.join(target, 'backup', 'prompt-submit' + suffix), fs.constants.COPYFILE_EXCL);
      }
      if (moduleFile !== path.join(here, 'preflight.mjs')) fs.writeFileSync(moduleFile, sourceModule, { flag: fs.existsSync(moduleFile) ? 'w' : 'wx' });
      fs.renameSync(staged, file);
    } finally { if (fs.existsSync(staged)) fs.unlinkSync(staged); }
  }
  console.log(seen ? '기존 작업 시작 알림 연결 유지.' : '기존 기록을 유지하고 작업 시작 알림을 연결했어요.');
}
try {
  const a = process.argv.slice(2);
  const idx = a.indexOf('--target');
  if (idx === -1 || !a[idx + 1]) throw Error('사용법: node preflight-install.mjs --target <기존 훅 폴더> [--apply]');
  install(fs.realpathSync(path.resolve(a[idx + 1])), a.includes('--apply'));
} catch (e) { console.error(e?.message || '설치를 확인하지 못했어요.'); process.exitCode = 1; }
