import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import { ROOT, SHOT_DIR, loadConfig } from './src/config.js';
import * as store from './src/store.js';
import { fetchLatest, findRising, fetchContext, extractVideoId } from './src/youtube.js';
import { draftComment, validateComment, activeProvider } from './src/ai.js';
import { postComment, deleteOnPage, deleteComment, openForLogin, profileStatus, logoutProfile } from './src/poster.js';

const app = express();
app.use(express.json());
// 화면 파일은 항상 새로 받게 (코드를 고친 뒤 옛 화면이 남지 않도록)
app.use(express.static(path.join(ROOT, 'public'), { etag: false, lastModified: false, setHeaders: res => res.set('Cache-Control', 'no-store') }));
app.use('/shots', express.static(SHOT_DIR));

store.recoverStale();

// 서버가 새로 켜질 때마다 바뀌는 값. 화면이 이 값이 바뀐 걸 보면 스스로 새로고침해 새 코드를 받음
const BOOT_ID = String(Date.now());

const wrap = fn => async (req, res) => {
  try { await fn(req, res); } catch (e) { res.status(e.status || 500).json({ error: e.message || String(e) }); }
};
const fail = (status, message) => Object.assign(new Error(message), { status });

// ── 진행 상태 (메모리) ────────────────────────────────────────────────
const jobs = new Map();
function newJob(kind, recordId) {
  const job = { id: crypto.randomUUID(), kind, recordId, phase: 'opening', message: '', history: [], done: false, error: null, commentUrl: null, screenshot: null, deleteAt: null };
  jobs.set(job.id, job);
  return job;
}
function setPhase(job, phase, message) {
  job.phase = phase; job.message = message;
  job.history.push({ t: new Date().toISOString(), phase, message });
}

// ── API ────────────────────────────────────────────────────────────────
app.get('/api/state', wrap(async (req, res) => {
  const cfg = loadConfig();
  res.json({
    bootId: BOOT_ID,
    profiles: cfg.profiles.map(profileStatus),
    dailyMax: cfg.limits.daily_max_comments,
    today: store.todayCount(),
    comment: cfg.comment,
    cleanup: cfg.cleanup,
    provider: activeProvider(cfg.ai),
    rising: cfg.rising,
  });
}));

app.get('/api/videos', wrap(async (req, res) => {
  const cfg = loadConfig();
  const keywords = req.query.q ? [String(req.query.q)] : cfg.search.keywords;
  let videos;
  try { videos = await fetchLatest({ ...cfg.search, keywords }); }
  catch (e) { throw fail(502, '유튜브 검색에 실패했습니다 (인터넷 연결 확인): ' + e.message); }
  const used = new Set(store.listLog().filter(r => ['posted', 'unverified', 'deleted', 'delete_failed', 'running'].includes(r.status)).map(r => r.videoId));
  res.json({ videos: videos.map(v => ({ ...v, commented: used.has(v.id) })) });
}));

app.get('/api/rising', wrap(async (req, res) => {
  const cfg = loadConfig();
  res.json({ videos: await findRising(cfg.rising) });
}));

const recentDrafts = [];

// ② 영상 선택 → 고민 한 줄 + 댓글 초안
app.post('/api/draft', wrap(async (req, res) => {
  const cfg = loadConfig();
  // 사용자가 다른 영상을 누르면 화면이 이 요청을 취소함 → 연결이 끊기면 AI 호출도 멈춤
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const videoId = extractVideoId(req.body.videoId || req.body.input);
  if (!videoId) throw fail(400, '유튜브 영상 링크(또는 영상 ID)를 확인하세요.');
  let ctx;
  try { ctx = await fetchContext(videoId); }
  catch (e) { throw fail(502, '유튜브에서 영상 정보를 가져오지 못했습니다 (인터넷 연결 · 영상 공개 여부 확인): ' + e.message); }
  // 이미 게시한 댓글 + 이번 실행에서 만든 초안과 겹치지 않게 (영상마다 다르게)
  const previous = [...store.listLog().filter(r => r.comment).slice(0, 10).map(r => r.comment), ...recentDrafts.slice(-8)];
  if (ac.signal.aborted) return;
  let draft;
  try { draft = await draftComment(ctx, cfg, previous, ac.signal); }
  catch (e) { if (ac.signal.aborted) return; throw e; }
  if (ac.signal.aborted) return;
  if (draft.comment) recentDrafts.push(draft.comment);
  const prev = store.listLog().find(r => r.videoId === videoId && ['posted', 'unverified', 'deleted', 'delete_failed', 'running'].includes(r.status));
  res.json({
    video: { id: ctx.id, url: ctx.url, title: ctx.title, channel: ctx.channel, published: ctx.published, views: ctx.views, thumbnail: ctx.thumbnail },
    source: ctx.transcriptSource,
    topCommentCount: ctx.topComments.length,
    ...draft,
    alreadyCommented: prev ? `${prev.profile} 계정으로 이미 댓글을 단 영상입니다.` : null,
  });
}));

// 초안을 손으로 고쳤을 때 규칙 재검사
app.post('/api/validate', wrap(async (req, res) => {
  const cfg = loadConfig();
  res.json({ problems: validateComment(req.body.comment, cfg.comment, { scene: req.body.scene || '' }) });
}));

// ③ 댓글 달기
app.post('/api/post', wrap(async (req, res) => {
  const cfg = loadConfig();
  const videoId = extractVideoId(req.body.videoId);
  const comment = String(req.body.comment || '').replace(/\s+/g, ' ').trim();
  if (!videoId) throw fail(400, '영상을 먼저 선택하세요.');
  const problems = validateComment(comment, cfg.comment, { scene: req.body.scene || '' });
  if (problems.length) throw fail(400, '댓글 규칙 위반: ' + problems.join(', '));
  const blocked = store.checkRules(videoId, cfg.limits.daily_max_comments);
  if (blocked) throw fail(409, blocked);
  // 자동 배정은 로그인해 둔(프로필 폴더가 있는) 계정만 대상으로
  const ready = cfg.profiles.filter(p => { const st = profileStatus(p); return st.loggedIn || st.loginUnknown; });
  if (!ready.length) throw fail(400, '로그인된 프로필이 없습니다. 위쪽 [로그인]으로 먼저 로그인하세요.');
  const profile = store.pickProfile(req.body.profile, req.body.profile && req.body.profile !== 'auto' ? cfg.profiles : ready);

  const rec = store.addRecord({ videoId, title: req.body.title || '', profile, comment, status: 'running' });
  const job = newJob('post', rec.id);
  res.json({ jobId: job.id, profile });

  let submitted = false;
  let opened = null;
  try {
    opened = await postComment({ jobId: job.id, profile, videoId, text: comment, typing: cfg.typing }, {
      onStatus: (p, m) => setPhase(job, p, m),
      onSubmitted: () => { submitted = true; store.updateRecord(rec.id, { status: 'unverified', postedAt: new Date().toISOString() }); },
    });
    job.commentUrl = opened.commentUrl; job.screenshot = opened.screenshot;
    store.updateRecord(rec.id, { status: 'posted', commentUrl: opened.commentUrl, screenshot: opened.screenshot });
    setPhase(job, 'posted', '게시 완료 · 내 댓글 확인됨');

    if (cfg.cleanup.auto_delete_after_verify) {
      const wait = Math.max(3, Number(cfg.cleanup.delete_after_seconds) || 15);
      job.deleteAt = Date.now() + wait * 1000;
      setPhase(job, 'posted', `게시 완료 · ${wait}초 뒤 자동 삭제`);
      await new Promise(r => setTimeout(r, wait * 1000));
      setPhase(job, 'deleting', '내 댓글 삭제 중');
      try {
        const d = await deleteOnPage(opened.page, { jobId: job.id, text: comment });
        store.updateRecord(rec.id, { status: 'deleted', deletedAt: new Date().toISOString(), deleteScreenshot: d.screenshot });
        setPhase(job, 'deleted', '삭제 완료 · 새로고침 후 사라진 것까지 확인');
      } catch (e) {
        store.updateRecord(rec.id, { status: 'delete_failed', deleteReason: e.message });
        setPhase(job, 'delete_failed', '자동 삭제 실패: ' + e.message + ' — 기록에서 [삭제]를 다시 누르세요');
      }
    }
  } catch (e) {
    job.error = e.message; job.screenshot = e.screenshot || null;
    store.updateRecord(rec.id, submitted
      ? { status: 'unverified', reason: '게시는 눌렀지만 확인 실패: ' + e.message, screenshot: e.screenshot }
      : { status: 'failed', reason: e.message, screenshot: e.screenshot });
    setPhase(job, 'failed', e.message);
  } finally {
    job.done = true;
    if (opened?.ctx) setTimeout(() => opened.ctx.close().catch(() => {}), 4000);
  }
}));

// 기록에서 직접 삭제
app.post('/api/delete/:recordId', wrap(async (req, res) => {
  const rec = store.getRecord(req.params.recordId);
  if (!rec) throw fail(404, '기록을 찾지 못했습니다.');
  if (!['posted', 'unverified', 'delete_failed'].includes(rec.status)) throw fail(409, '삭제할 수 있는 상태가 아닙니다.');
  const job = newJob('delete', rec.id);
  res.json({ jobId: job.id });
  try {
    const d = await deleteComment({ jobId: job.id, profile: rec.profile, commentUrl: rec.commentUrl, videoId: rec.videoId, text: rec.comment }, {
      onStatus: (p, m) => setPhase(job, p, m),
    });
    store.updateRecord(rec.id, { status: 'deleted', deletedAt: new Date().toISOString(), deleteScreenshot: d.screenshot, deleteReason: null });
    setPhase(job, 'deleted', '삭제 완료');
  } catch (e) {
    job.error = e.message; job.screenshot = e.screenshot || null;
    store.updateRecord(rec.id, { status: 'delete_failed', deleteReason: e.message });
    setPhase(job, 'failed', '삭제 실패: ' + e.message);
  } finally { job.done = true; }
}));

app.get('/api/jobs/:id', wrap(async (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) throw fail(404, '작업을 찾지 못했습니다.');
  res.json({ ...job, deleteIn: job.deleteAt ? Math.max(0, Math.ceil((job.deleteAt - Date.now()) / 1000)) : null });
}));

app.get('/api/log', wrap(async (req, res) => res.json({ log: store.listLog() })));

// 기록 비우기 (백업 후). 비우면 영상당 1개 · 하루 상한 계산도 새로 시작됨
app.post('/api/log/archive', wrap(async (req, res) => {
  if ([...jobs.values()].some(j => !j.done)) throw fail(409, '게시·삭제가 진행 중입니다. 끝난 뒤 다시 시도하세요.');
  res.json(store.archiveLog());
}));

app.post('/api/profiles/:name/login', wrap(async (req, res) => {
  const cfg = loadConfig();
  if (!cfg.profiles.includes(req.params.name)) throw fail(404, '설정에 없는 프로필입니다.');
  openForLogin(req.params.name);
  res.json({ ok: true });
}));

app.post('/api/profiles/:name/logout', wrap(async (req, res) => {
  const cfg = loadConfig();
  if (!cfg.profiles.includes(req.params.name)) throw fail(404, '설정에 없는 프로필입니다.');
  if ([...jobs.values()].some(j => !j.done)) throw fail(409, '게시·삭제가 진행 중입니다. 끝난 뒤 다시 시도하세요.');
  logoutProfile(req.params.name);
  res.json({ ok: true });
}));

const PORT = Number(process.env.PORT) || 4321;
app.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log(`\n  유튜브 댓글 에이전트 대시보드: ${url}\n`);
  if (!process.env.NO_OPEN) {
    const cmd = process.platform === 'darwin' ? `open ${url}` : process.platform === 'win32' ? `start ${url}` : `xdg-open ${url}`;
    exec(cmd, () => {});
  }
});
