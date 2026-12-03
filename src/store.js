// 운영 규칙(영상당 1개 · 하루 상한 · 기록)을 코드로 강제하는 저장소
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.js';

const LOG_FILE = path.join(DATA_DIR, 'log.json');

// 영상 1개를 "썼다"로 치는 상태 (실패는 다시 시도 가능)
const OCCUPYING = new Set(['running', 'posted', 'unverified', 'deleted', 'delete_failed']);
// 하루 상한에 들어가는 상태 (실제로 게시된 것)
const COUNTED = new Set(['posted', 'unverified', 'deleted', 'delete_failed']);

function read() {
  try { return JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')); } catch { return []; }
}
function write(rows) {
  const tmp = LOG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rows, null, 2));
  fs.renameSync(tmp, LOG_FILE);
}

export function localDay(d = new Date()) {
  const t = new Date(d);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

export function listLog() {
  return read().sort((a, b) => b.time.localeCompare(a.time));
}

export function todayCount(now = new Date()) {
  const day = localDay(now);
  return read().filter(r => COUNTED.has(r.status) && r.postedAt && localDay(r.postedAt) === day).length;
}

export function postedByProfileToday(profile, now = new Date()) {
  const day = localDay(now);
  return read().filter(r => r.profile === profile && COUNTED.has(r.status) && r.postedAt && localDay(r.postedAt) === day).length;
}

/** 게시 전 검사. 통과하면 null, 막히면 사유 문자열. */
export function checkRules(videoId, dailyMax, now = new Date()) {
  const rows = read();
  if (rows.some(r => r.status === 'running')) return '다른 댓글을 게시하는 중입니다. 끝난 뒤 다시 시도하세요.';
  const prev = rows.find(r => r.videoId === videoId && OCCUPYING.has(r.status));
  if (prev) return `이 영상에는 이미 ${prev.profile} 계정으로 댓글을 달았습니다 (영상당 1개).`;
  if (todayCount(now) >= dailyMax) return `오늘 게시 상한(${dailyMax}개)에 도달했습니다.`;
  return null;
}

/** 프로필 배정: 지정하면 그대로, '자동'이면 오늘 가장 적게 쓴 프로필 (같으면 순서대로) */
export function pickProfile(requested, profiles, now = new Date()) {
  if (requested && requested !== 'auto') {
    if (!profiles.includes(requested)) throw new Error(`설정에 없는 프로필: ${requested}`);
    return requested;
  }
  let best = profiles[0], bestN = Infinity;
  for (const p of profiles) {
    const n = postedByProfileToday(p, now);
    if (n < bestN) { best = p; bestN = n; }
  }
  return best;
}

export function addRecord(rec) {
  const rows = read();
  const row = { id: crypto.randomUUID(), time: new Date().toISOString(), ...rec };
  rows.push(row);
  write(rows);
  return row;
}

export function updateRecord(id, patch) {
  const rows = read();
  const i = rows.findIndex(r => r.id === id);
  if (i < 0) return null;
  rows[i] = { ...rows[i], ...patch, updatedAt: new Date().toISOString() };
  write(rows);
  return rows[i];
}

export function getRecord(id) {
  return read().find(r => r.id === id) || null;
}

/** 서버가 게시 도중 꺼졌을 때 'running'으로 남은 기록 정리 */
export function recoverStale() {
  const rows = read();
  let changed = false;
  for (const r of rows) {
    if (r.status === 'running') { r.status = 'failed'; r.reason = '프로그램이 게시 도중 종료됨'; changed = true; }
  }
  if (changed) write(rows);
}

/** 기록 비우기: 지금 기록을 data/archive/ 로 옮겨 보관하고 새 장부로 시작 (진행 중이면 거부) */
export function archiveLog() {
  const rows = read();
  if (rows.some(r => r.status === 'running')) throw new Error('게시 중인 작업이 있어 비울 수 없습니다.');
  const dir = path.join(DATA_DIR, 'archive');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `log-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(rows, null, 2));
  write([]);
  return { archived: rows.length, file: path.relative(DATA_DIR, file) };
}
