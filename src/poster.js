// ③ 댓글 달기: 크롬 프로필을 열고 → 댓글 창 → 한 글자씩 타이핑 → 게시 → 내 댓글 확인 → (설정 시) 삭제
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import os from 'node:os';

// 로그인 확인용: 크롬 쿠키 DB에서 구글/유튜브 로그인 쿠키 '이름'만 확인 (값은 읽지 않음)
let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* Node 22.5 미만 */ }
import { chromium } from 'playwright-core';
import { PROFILE_DIR, SHOT_DIR } from './config.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => (s || '').replace(/\s+/g, ' ').trim();

export function profilePath(name) {
  return path.join(PROFILE_DIR, name);
}

/** 프로필 쿠키에 구글 로그인 쿠키(SID 등)가 있는지. 판단 불가면 null */
function hasLoginCookies(dir) {
  const src = path.join(dir, 'Default', 'Cookies');
  if (!fs.existsSync(src)) return false;
  if (!DatabaseSync) return null;
  const tmp = path.join(os.tmpdir(), `yca-cookies-${process.pid}-${Date.now()}.db`);
  try {
    fs.copyFileSync(src, tmp); // 크롬이 열려 있어도 읽을 수 있게 복사본으로
    const db = new DatabaseSync(tmp, { readOnly: true });
    const row = db.prepare(
      "SELECT COUNT(*) AS n FROM cookies WHERE name IN ('SID','__Secure-3PSID','LOGIN_INFO') AND (host_key LIKE '%youtube.com' OR host_key LIKE '%google.com')"
    ).get();
    db.close();
    return row.n > 0;
  } catch { return null; }
  finally { fs.rmSync(tmp, { force: true }); }
}

export function profileStatus(name) {
  const dir = profilePath(name);
  const created = fs.existsSync(path.join(dir, 'Local State')) || fs.existsSync(path.join(dir, 'Default'));
  const login = created ? hasLoginCookies(dir) : false;
  return {
    name,
    created,
    loggedIn: login === true,
    loginUnknown: login === null,
    open: openContexts.has(name) || loginProcs.has(name),
    loginWindowOpen: loginProcs.has(name),
  };
}

/** 로그아웃: 이 프로그램 전용 프로필 폴더를 통째로 지움 (평소 크롬과 구글 계정 자체에는 영향 없음) */
export function logoutProfile(name) {
  if (openContexts.has(name) || loginProcs.has(name)) throw new Error(`${name} 창이 열려 있습니다. 창을 닫은 뒤 다시 시도하세요.`);
  fs.rmSync(profilePath(name), { recursive: true, force: true });
}

function chromeExecutable() {
  const cands = process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(process.env.HOME || '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]
    : process.platform === 'win32'
      ? [`${process.env['PROGRAMFILES']}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env['PROGRAMFILES(X86)']}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`]
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
  return cands.find(p => p && fs.existsSync(p)) || null;
}

// ── 프로필 로그인: 자동 제어 없이 일반 크롬으로 열어 직접 구글 로그인 ──────────
const loginProcs = new Map();
export function openForLogin(name) {
  if (openContexts.has(name)) throw new Error(`${name} 프로필이 이미 자동 제어 중입니다. 끝난 뒤 다시 시도하세요.`);
  if (loginProcs.has(name)) throw new Error(`${name} 로그인 창이 이미 열려 있습니다.`);
  const exe = chromeExecutable();
  if (!exe) throw new Error('구글 크롬을 찾지 못했습니다. 크롬을 설치하세요.');
  fs.mkdirSync(profilePath(name), { recursive: true });
  const url = 'https://accounts.google.com/ServiceLogin?hl=ko&continue=' + encodeURIComponent('https://www.youtube.com/?hl=ko');
  const proc = spawn(exe, [`--user-data-dir=${profilePath(name)}`, '--lang=ko-KR', '--no-first-run', '--no-default-browser-check', url], { stdio: 'ignore' });
  loginProcs.set(name, proc);
  proc.on('exit', () => loginProcs.delete(name));
  proc.on('error', () => loginProcs.delete(name));
}

// ── 자동 제어 ───────────────────────────────────────────────────────────────
const openContexts = new Map();

async function launch(name) {
  if (loginProcs.has(name)) throw new Error(`${name} 로그인 창이 열려 있습니다. 그 크롬 창을 닫고 다시 시도하세요.`);
  if (openContexts.has(name)) throw new Error(`${name} 프로필이 이미 열려 있습니다.`);
  const st = profileStatus(name);
  if (!st.created || st.loggedIn === false && !st.loginUnknown) throw new Error(`${name} 프로필이 로그인되어 있지 않습니다. 위쪽 [로그인] 버튼으로 구글 계정에 로그인하고 그 창을 닫은 뒤 다시 시도하세요.`);
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(profilePath(name), {
      channel: 'chrome',
      headless: false,
      viewport: null,
      locale: 'ko-KR',
      // 맥 크롬은 로그인 쿠키를 키체인으로 암호화함. Playwright 기본값(가짜 키체인)을 빼야 직접 로그인한 상태가 유지됨
      ignoreDefaultArgs: ['--use-mock-keychain', '--password-store=basic'],
      args: ['--lang=ko-KR', '--start-maximized', '--no-first-run', '--no-default-browser-check'],
    });
  } catch (e) {
    const m = String(e.message || e);
    if (/already in use|ProcessSingleton|SingletonLock|profile.*in use/i.test(m))
      throw new Error(`${name} 프로필을 다른 크롬 창이 쓰고 있습니다. 그 창을 닫고 다시 시도하세요.`);
    if (/Chromium distribution 'chrome' is not found|executable/i.test(m))
      throw new Error('구글 크롬을 찾지 못했습니다. 크롬을 설치하세요.');
    throw e;
  }
  openContexts.set(name, ctx);
  ctx.on('close', () => openContexts.delete(name));
  const page = ctx.pages()[0] || (await ctx.newPage());
  return { ctx, page };
}

async function shot(page, id, tag) {
  try {
    const file = `${id}-${tag}-${Date.now()}.png`;
    await page.screenshot({ path: path.join(SHOT_DIR, file) });
    return `/shots/${file}`;
  } catch { return null; }
}

async function pauseVideo(page) {
  await page.evaluate(() => { const v = document.querySelector('video'); if (v) { v.pause(); v.muted = true; } }).catch(() => {});
}

async function ensureLoggedIn(page) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await page.locator('#avatar-btn, ytd-topbar-menu-button-renderer #avatar-btn, button#avatar-btn').count()) return;
    if (await page.locator('ytd-masthead a[href*="accounts.google.com/ServiceLogin"]').count())
      throw new Error('이 프로필은 유튜브에 로그인되어 있지 않습니다. [로그인] 버튼으로 로그인한 뒤 다시 시도하세요.');
    await sleep(500);
  }
  throw new Error('로그인 상태를 확인하지 못했습니다 (유튜브 화면이 열리지 않음).');
}

async function scrollToCommentBox(page) {
  const placeholder = page.locator('ytd-comments #simplebox-placeholder').first();
  for (let i = 0; i < 30; i++) {
    if (await placeholder.isVisible().catch(() => false)) {
      await placeholder.scrollIntoViewIfNeeded();
      return placeholder;
    }
    const off = page.locator('ytd-comments ytd-message-renderer, ytd-comments #message').first();
    if (await off.isVisible().catch(() => false)) {
      const t = norm(await off.innerText().catch(() => ''));
      if (/사용 중지|turned off|disabled/i.test(t)) throw new Error('이 영상은 댓글이 사용 중지되어 있습니다.');
    }
    await page.mouse.wheel(0, 700);
    await sleep(700);
  }
  throw new Error('댓글 입력 창을 찾지 못했습니다.');
}

/** 화면에서 내 댓글 스레드 찾기 (본문 앞 25자 일치) */
function myThread(page, text) {
  const head = norm(text).slice(0, 25);
  return page.locator('ytd-comment-thread-renderer').filter({ has: page.locator('#content-text', { hasText: head }) }).first();
}

/**
 * 댓글 게시. hooks.onStatus(단계, 메시지), hooks.onSubmitted() 호출.
 * 반환: { commentUrl, screenshot, ctx, page }  — 브라우저는 열어 둔 채로 반환 (삭제/확인용)
 */
export async function postComment({ jobId, profile, videoId, text, typing, dryRun = false }, hooks) {
  const status = (step, msg) => hooks.onStatus?.(step, msg);
  status('opening', `${profile} 프로필 여는 중`);
  const { ctx, page } = await launch(profile);
  try {
    await page.goto(`https://www.youtube.com/watch?v=${videoId}&hl=ko&persist_hl=1`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await ensureLoggedIn(page);
    await sleep(1500);
    await pauseVideo(page);

    status('opening', '댓글 창 찾는 중');
    const placeholder = await scrollToCommentBox(page);
    await pauseVideo(page);
    await placeholder.click();
    const box = page.locator('ytd-commentbox #contenteditable-root').first();
    await box.waitFor({ state: 'visible', timeout: 10000 });
    await box.click();

    // 한 글자씩 타이핑
    const chars = [...text];
    const { min_delay_ms: lo = 60, max_delay_ms: hi = 160 } = typing || {};
    for (let i = 0; i < chars.length; i++) {
      await page.keyboard.type(chars[i]);
      if (i % 5 === 0 || i === chars.length - 1) status('typing', `입력 중 ${i + 1}/${chars.length}자`);
      await sleep(lo + Math.random() * (hi - lo));
    }
    const typed = norm(await box.innerText());
    if (typed !== norm(text)) throw new Error(`입력된 글자가 초안과 다릅니다: "${typed.slice(0, 40)}…"`);

    // 리허설: 게시하지 않고 취소한 뒤 종료
    if (dryRun) {
      status('typing', '리허설: 입력 확인 완료 · 게시하지 않고 취소');
      const screenshot = await shot(page, jobId, 'dryrun');
      await page.locator('ytd-commentbox #cancel-button button, ytd-commentbox #cancel-button').first().click().catch(() => {});
      await sleep(1500);
      await ctx.close().catch(() => {});
      return { dryRun: true, screenshot };
    }

    // 게시
    const submit = page.locator('ytd-commentbox #submit-button button, ytd-commentbox #submit-button').first();
    await submit.waitFor({ state: 'visible', timeout: 5000 });
    await sleep(600);
    await submit.click();
    hooks.onSubmitted?.();
    status('verifying', '게시 완료 · 내 댓글 확인 중');

    // 내 댓글이 목록에 보이는지 확인
    const thread = myThread(page, text);
    await thread.waitFor({ state: 'visible', timeout: 25000 });
    await thread.scrollIntoViewIfNeeded();
    const href = await thread.locator('#published-time-text a, a[href*="&lc="]').first().getAttribute('href').catch(() => null);
    const commentUrl = href ? new URL(href, 'https://www.youtube.com').toString() : `https://www.youtube.com/watch?v=${videoId}`;
    await sleep(800);
    const screenshot = await shot(page, jobId, 'posted');
    return { commentUrl, screenshot, ctx, page };
  } catch (e) {
    e.screenshot = await shot(page, jobId, 'fail');
    await sleep(1500);
    await ctx.close().catch(() => {});
    throw e;
  }
}

/** 열린 페이지에서 내 댓글 삭제 → 사라졌는지 확인 */
export async function deleteOnPage(page, { jobId, text }) {
  const thread = myThread(page, text);
  await thread.waitFor({ state: 'visible', timeout: 20000 });
  await thread.scrollIntoViewIfNeeded();
  await thread.hover();
  const menuBtn = thread.locator('#action-menu button, #action-menu yt-icon-button').first();
  await menuBtn.waitFor({ state: 'visible', timeout: 5000 });
  await menuBtn.click();
  // 실제 메뉴: tp-yt-iron-dropdown > ytd-menu-popup-renderer > [role=menuitem] (고정 · 수정 · 삭제)
  const delItem = page.locator('tp-yt-iron-dropdown:visible [role="menuitem"]')
    .filter({ hasText: /^\s*(삭제|Delete)\s*$/ }).first();
  await delItem.waitFor({ state: 'visible', timeout: 5000 });
  await delItem.click();
  // 확인 창: '삭제' 버튼
  const confirm = page.locator('yt-confirm-dialog-renderer #confirm-button button, yt-confirm-dialog-renderer #confirm-button, tp-yt-paper-dialog:visible button')
    .filter({ hasText: /삭제|Delete/ }).first();
  await confirm.waitFor({ state: 'visible', timeout: 8000 });
  await confirm.click();
  await thread.waitFor({ state: 'detached', timeout: 15000 }).catch(async () => {
    if (await thread.isVisible().catch(() => false)) throw new Error('삭제 후에도 댓글이 보입니다.');
  });
  // 새로고침해서 한 번 더 확인
  await page.reload({ waitUntil: 'domcontentloaded' });
  await pauseVideo(page);
  await sleep(2500);
  for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 700); await sleep(600); }
  await sleep(2000);
  if (await myThread(page, text).isVisible().catch(() => false)) throw new Error('새로고침 후에도 댓글이 남아 있습니다.');
  return { screenshot: await shot(page, jobId, 'deleted') };
}

/** 기록에서 [삭제] 눌렀을 때: 프로필을 다시 열어 댓글 링크로 가서 삭제 */
export async function deleteComment({ jobId, profile, commentUrl, videoId, text }, hooks = {}) {
  hooks.onStatus?.('deleting', `${profile} 프로필 여는 중 (삭제)`);
  const { ctx, page } = await launch(profile);
  try {
    const url = commentUrl || `https://www.youtube.com/watch?v=${videoId}`;
    await page.goto(url + (url.includes('hl=') ? '' : '&hl=ko'), { waitUntil: 'domcontentloaded', timeout: 45000 });
    await ensureLoggedIn(page);
    await sleep(1500);
    await pauseVideo(page);
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 700); await sleep(600); }
    hooks.onStatus?.('deleting', '삭제 중');
    const r = await deleteOnPage(page, { jobId, text });
    await sleep(1500);
    return r;
  } catch (e) {
    e.screenshot = await shot(page, jobId, 'delete-fail');
    throw e;
  } finally {
    await ctx.close().catch(() => {});
  }
}
