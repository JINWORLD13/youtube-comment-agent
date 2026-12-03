const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const chars = s => [...(s || '')].length;

async function api(url, opts = {}) {
  const r = await fetch(url, { headers: { 'content-type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `요청 실패 (${r.status})`);
  return j;
}

let state = null;          // 서버 설정·상태
let current = null;        // 선택한 영상 + 초안
let busy = false;          // 게시/삭제 진행 중
const videoCache = new Map();

// ── 상단 상태 ────────────────────────────────────────────────────────
let bootId = null;
async function loadState() {
  state = await api('/api/state');
  // 서버가 새 코드로 다시 켜졌으면, 진행 중인 작업이 없을 때 화면도 새로고침
  if (bootId && state.bootId !== bootId && !busy) { location.reload(); return; }
  bootId = state.bootId;
  $('#todayPill').textContent = `오늘 ${state.today} / ${state.dailyMax}`;
  $('#todayPill').className = 'pill ' + (state.today >= state.dailyMax ? 'bad' : '');
  $('#aiPill').textContent = state.provider ? `AI: ${state.provider}` : 'AI 키 없음 (.env)';
  $('#aiPill').className = 'pill ' + (state.provider ? 'ok' : 'bad');
  $('#cleanupPill').textContent = state.cleanup.auto_delete_after_verify ? `확인 후 ${state.cleanup.delete_after_seconds}초 뒤 자동 삭제` : '자동 삭제 꺼짐';
  $('#deleteStep').classList.toggle('hidden', !state.cleanup.auto_delete_after_verify);

  const label = p => p.loginWindowOpen ? '로그인 창 열림 · 로그인 후 창을 닫으세요'
    : p.loggedIn ? '로그인 확인됨' : p.loginUnknown ? '로그인 여부 확인 불가' : '로그인 안 됨';
  $('#profiles').innerHTML = state.profiles.map(p => `
    <span class="prof" title="${label(p)}">
      <span class="dot ${p.loggedIn ? 'on' : p.loginWindowOpen ? 'wait' : ''}"></span>${esc(p.name)}
      ${p.loggedIn
        ? `<button class="btn sm ghost" data-logout="${esc(p.name)}">로그아웃</button>`
        : `<button class="btn sm ghost" data-login="${esc(p.name)}">${p.loginWindowOpen ? '로그인 중…' : '로그인'}</button>`}
    </span>`).join('');

  const sel = $('#profileSel');
  const keep = sel.value;
  sel.innerHTML = (state.profiles.length > 1 ? `<option value="auto">자동 배정 (오늘 덜 쓴 계정 순서)</option>` : '') +
    state.profiles.map(p => `<option value="${esc(p.name)}" ${p.loggedIn || p.loginUnknown ? '' : 'disabled'}>${esc(p.name)}${p.loggedIn ? '' : p.loginUnknown ? '' : ' — 로그인 필요'}</option>`).join('');
  if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
  updatePostButton();
}

$('#profiles').addEventListener('click', async e => {
  const out = e.target.dataset.logout;
  if (out) {
    if (busy) return alertBox('진행 중에는 로그아웃할 수 없어요.', true);
    if (!confirm(`${out} 계정에서 로그아웃할까요? 이 프로그램 전용 크롬 프로필의 로그인 정보가 지워지고, 다시 쓰려면 로그인해야 해요.`)) return;
    try { await api(`/api/profiles/${encodeURIComponent(out)}/logout`, { method: 'POST' }); alertBox(`${out} 로그아웃했어요.`); }
    catch (err) { alertBox(err.message, true); }
    return loadState();
  }
  const name = e.target.dataset.login;
  if (!name) return;
  try {
    await api(`/api/profiles/${encodeURIComponent(name)}/login`, { method: 'POST' });
    alertBox(`${name} 크롬 창이 열렸어요. 구글 계정으로 로그인하고, 유튜브 오른쪽 위에 프로필 사진이 보이면 그 창을 닫아 주세요. 닫으면 로그인을 확인해 초록색으로 바뀝니다.`);
    setTimeout(loadState, 1500);
  } catch (err) { alertBox(err.message, true); }
});

function alertBox(msg, bad) {
  $('#jobMsg').innerHTML = `<span style="color:${bad ? 'var(--bad)' : 'inherit'}">${esc(msg)}</span>`;
}

// ── ① 영상 불러오기 ───────────────────────────────────────────────────
function renderVideos(list, hint) {
  $('#listHint').textContent = hint;
  $('#videoList').innerHTML = list.map(v => {
    videoCache.set(v.id, v);
    const tags = [
      v.rising ? `<span class="tag hot">시간당 ${v.viewsPerHour.toLocaleString()}회</span>` : '',
      v.commented ? `<span class="tag done">댓글 단 영상</span>` : '',
    ].join('');
    return `<li class="video ${current?.video?.id === v.id ? 'active' : ''}" data-id="${esc(v.id)}">
      <img src="${esc(v.thumbnail)}" alt="" loading="lazy" />
      <div>
        <div class="t">${esc(v.title)}</div>
        <div class="meta">${esc(v.channel)}</div>
        <div class="meta">${esc(v.published || '')}${v.views != null ? ' · 조회수 ' + Number(v.views).toLocaleString() + '회' : ''}</div>
        ${tags}
      </div>
    </li>`;
  }).join('');
}

async function loadList(kind) {
  const btn = kind === 'rising' ? $('#risingBtn') : $('#loadBtn');
  btn.disabled = true;
  $('#listHint').textContent = kind === 'rising' ? '뜨기 직전 영상을 찾는 중…' : '최신 영상을 불러오는 중…';
  try {
    if (kind === 'rising') {
      const { videos } = await api('/api/rising');
      const r = state?.rising || {};
      renderVideos(videos, videos.length
        ? `조회수 ${r.min_views?.toLocaleString()}~${r.max_views?.toLocaleString()} · 시간당 ${r.min_views_per_hour}회 이상: ${videos.length}개`
        : '조건에 맞는 영상이 지금은 없어요. 잠시 뒤 다시 찾아보세요.');
    } else {
      const q = $('#keyword').value.trim();
      const { videos } = await api('/api/videos' + (q ? `?q=${encodeURIComponent(q)}` : ''));
      renderVideos(videos, videos.length ? `최신순 ${videos.length}개 · 하나를 고르세요` : '영상을 찾지 못했어요.');
    }
  } catch (e) {
    $('#listHint').textContent = '불러오기 실패: ' + e.message;
  } finally { btn.disabled = false; }
}
$('#loadBtn').onclick = () => loadList('latest');
$('#risingBtn').onclick = () => loadList('rising');
$('#keyword').addEventListener('keydown', e => { if (e.key === 'Enter') loadList('latest'); });

$('#videoList').addEventListener('click', e => {
  const li = e.target.closest('.video');
  if (!li || busy) return;
  document.querySelectorAll('.video').forEach(x => x.classList.toggle('active', x === li));
  selectVideo(li.dataset.id, videoCache.get(li.dataset.id));
});

// ── ② 영상 선택 → 초안 ─────────────────────────────────────────────────
function showSelected(v) {
  $('#selectEmpty').classList.add('hidden');
  $('#selected').classList.remove('hidden');
  $('#selVideo').href = v.url || `https://www.youtube.com/watch?v=${v.id}`;
  $('#selThumb').src = v.thumbnail || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
  $('#selTitle').textContent = v.title || v.id;
  $('#selMeta').textContent = [v.channel, v.published].filter(Boolean).join(' · ');
}

let draftSeq = 0;        // 마지막으로 누른 영상 번호
let draftCtrl = null;    // 진행 중인 초안 요청 (새로 누르면 취소)
async function selectVideo(idOrLink, preview) {
  draftCtrl?.abort();
  const ctrl = new AbortController();
  draftCtrl = ctrl;
  const seq = ++draftSeq;
  current = null;
  updatePostButton();
  resetSteps();
  $('#draftError').classList.add('hidden');
  $('#draftBox').classList.add('hidden');
  if (preview) showSelected(preview);
  else { $('#selectEmpty').classList.add('hidden'); $('#selected').classList.remove('hidden'); $('#selTitle').textContent = '영상 불러오는 중…'; $('#selMeta').textContent = ''; $('#selThumb').removeAttribute('src'); }
  $('#draftLoading').classList.remove('hidden');
  try {
    const d = await api('/api/draft', { method: 'POST', body: preview ? { videoId: idOrLink } : { input: idOrLink }, signal: ctrl.signal });
    if (seq !== draftSeq) return;          // 그 사이 다른 영상을 눌렀으면 버림
    current = d;
    showSelected({ ...d.video, published: d.video.published || preview?.published });
    $('#concern').textContent = d.concern || '—';
    $('#scene').textContent = d.scene || '—';
    $('#draft').value = d.comment || '';
    $('#sourceInfo').textContent = (d.source === 'transcript' ? '자막' : '자막 없음 → 제목·설명') + ` + 인기 댓글 ${d.topCommentCount}개로 작성`;
    $('#already').textContent = d.alreadyCommented || '';
    $('#already').classList.toggle('hidden', !d.alreadyCommented);
    $('#draftBox').classList.remove('hidden');
    runChecks();
  } catch (e) {
    if (e.name === 'AbortError' || seq !== draftSeq) return;   // 취소된 요청은 조용히 무시
    $('#draftError').textContent = e.message;
    $('#draftError').classList.remove('hidden');
  } finally {
    if (seq === draftSeq) $('#draftLoading').classList.add('hidden');
  }
}
$('#linkBtn').onclick = () => { const v = $('#linkInput').value.trim(); if (v && !busy) selectVideo(v, null); };
$('#linkInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('#linkBtn').click(); });
$('#redraftBtn').onclick = () => { if (current && !busy) selectVideo(current.video.id, { ...current.video }); };

// 초안 규칙 체크 (화면에서 바로 + 서버에서 한 번 더)
let serverProblems = [];
let checkTimer = null;
function runChecks() {
  if (!state || !current) return;
  const c = $('#draft').value.replace(/\s+/g, ' ').trim();
  const { min_chars, max_chars, brand } = state.comment;
  const n = chars(c);
  $('#charCount').textContent = `${n}자 / ${min_chars}~${max_chars}`;
  $('#charCount').className = 'count ' + (n < min_chars || n > max_chars ? 'over' : '');
  const local = [
    ['길이', n >= min_chars && n <= max_chars],
    [`${brand} 언급`, c.includes(brand)],
    ['링크 없음', !/https?:\/\/|www\./i.test(c)],
    ['해시태그 없음', !/#\S/.test(c)],
  ];
  const render = () => {
    $('#checks').innerHTML = local.map(([k, ok]) => `<span class="chk ${ok ? '' : 'no'}">${ok ? '✓' : '✕'} ${esc(k)}</span>`).join('') +
      serverProblems.filter(p => !/길이|이름이 없음|링크|해시태그/.test(p)).map(p => `<span class="chk no">✕ ${esc(p)}</span>`).join('');
    current.valid = local.every(x => x[1]) && serverProblems.length === 0;
    updatePostButton();
  };
  render();
  clearTimeout(checkTimer);
  checkTimer = setTimeout(async () => {
    try { serverProblems = (await api('/api/validate', { method: 'POST', body: { comment: c, scene: current.scene } })).problems; }
    catch { serverProblems = []; }
    render();
  }, 300);
}
$('#draft').addEventListener('input', runChecks);

// ── ③ 댓글 달기 ───────────────────────────────────────────────────────
function updatePostButton() {
  const reasons = [];
  if (!current) reasons.push('영상을 고르고 초안이 준비되면 누를 수 있어요.');
  else if (!current.valid) reasons.push('초안이 규칙을 통과해야 해요 (빨간 표시 확인).');
  else if (current.alreadyCommented) reasons.push('이미 댓글을 단 영상이에요 (영상당 1개).');
  if (state && state.today >= state.dailyMax) reasons.push(`오늘 상한 ${state.dailyMax}개에 도달했어요.`);
  if (busy) reasons.push('진행 중…');
  $('#postBtn').disabled = reasons.length > 0;
  $('#postHint').textContent = reasons[0] || '누르면 크롬이 열리고 한 글자씩 입력돼요.';
}

const ORDER = ['opening', 'typing', 'posted', 'deleted'];
function resetSteps() {
  document.querySelectorAll('#steps li').forEach(li => (li.className = ''));
  if (state) $('#deleteStep').classList.toggle('hidden', !state.cleanup.auto_delete_after_verify);
  $('#jobMsg').textContent = '';
  $('#jobLinks').innerHTML = '';
}
function paintSteps(job) {
  const map = { opening: 'opening', typing: 'typing', verifying: 'posted', posted: 'posted', deleting: 'deleted', deleted: 'deleted', delete_failed: 'deleted' };
  const lastOk = [...job.history].reverse().find(h => h.phase !== 'failed');
  const cur = job.phase === 'failed' ? (lastOk ? map[lastOk.phase] : 'opening') : map[job.phase];
  const idx = ORDER.indexOf(cur);
  document.querySelectorAll('#steps li').forEach(li => {
    const i = ORDER.indexOf(li.dataset.step);
    const hidden = li.classList.contains('hidden');
    li.className = hidden ? 'hidden' : '';
    if (i < idx) li.classList.add('done');
    else if (i === idx) {
      if (job.phase === 'failed' || job.phase === 'delete_failed') li.classList.add('fail');
      else if (['posted', 'deleted'].includes(job.phase)) li.classList.add('done');
      else li.classList.add('active');
    }
  });
  let msg = job.message || '';
  if (job.deleteIn != null && job.phase === 'posted') msg = `게시 완료 · 내 댓글 확인됨 — ${job.deleteIn}초 뒤 자동 삭제`;
  $('#jobMsg').textContent = msg;
  $('#jobMsg').style.color = job.phase === 'failed' || job.phase === 'delete_failed' ? 'var(--bad)' : '';
  const links = [];
  if (job.commentUrl) links.push(`<a href="${esc(job.commentUrl)}" target="_blank" rel="noopener">→ 댓글 보기 (유튜브)</a>`);
  if (job.screenshot) links.push(`<a href="${esc(job.screenshot)}" target="_blank" rel="noopener">${job.error ? '실패 화면 캡처' : '게시 화면 캡처'}</a><img src="${esc(job.screenshot)}" alt="" />`);
  $('#jobLinks').innerHTML = links.join('');
}

async function followJob(jobId) {
  busy = true; updatePostButton();
  try {
    for (;;) {
      const job = await api(`/api/jobs/${jobId}`);
      paintSteps(job);
      if (job.done) break;
      await new Promise(r => setTimeout(r, 700));
    }
  } finally {
    busy = false;
    await Promise.all([loadState(), loadLog()]);
    if (current) {
      const rec = (lastLog || []).find(r => r.videoId === current.video.id && ['posted', 'unverified', 'deleted', 'delete_failed'].includes(r.status));
      if (rec) {
        current.alreadyCommented = `${rec.profile} 계정으로 댓글을 단 영상입니다.`;
        document.querySelector(`.video[data-id="${current.video.id}"]`)?.querySelector('div')?.insertAdjacentHTML('beforeend', '<span class="tag done">댓글 단 영상</span>');
      }
    }
    updatePostButton();
  }
}

$('#postBtn').onclick = async () => {
  if (!current || busy) return;
  resetSteps();
  try {
    const { jobId, profile } = await api('/api/post', {
      method: 'POST',
      body: { videoId: current.video.id, title: current.video.title, comment: $('#draft').value, scene: current.scene, profile: $('#profileSel').value },
    });
    $('#jobMsg').textContent = `${profile} 프로필로 진행합니다`;
    await followJob(jobId);
  } catch (e) { alertBox(e.message, true); }
};

// ── 기록 ─────────────────────────────────────────────────────────────
const ST = { running: '진행 중', posted: '게시 완료', unverified: '게시됨(확인 실패)', failed: '실패', deleted: '게시 → 삭제됨', delete_failed: '게시됨 · 삭제 실패' };
let lastLog = [];
async function loadLog() {
  const { log } = await api('/api/log');
  lastLog = log;
  $('#logBody').innerHTML = log.length ? log.map(r => {
    const t = new Date(r.time);
    const reason = r.reason || r.deleteReason;
    const shots = [r.screenshot && `<a href="${esc(r.screenshot)}" target="_blank">캡처</a>`, r.deleteScreenshot && `<a href="${esc(r.deleteScreenshot)}" target="_blank">삭제 캡처</a>`].filter(Boolean).join(' · ');
    return `<tr>
      <td class="meta">${t.toLocaleDateString('ko-KR')}<br>${t.toLocaleTimeString('ko-KR')}</td>
      <td><a href="https://www.youtube.com/watch?v=${esc(r.videoId)}" target="_blank">${esc(r.title || r.videoId)}</a></td>
      <td>${esc(r.profile)}</td>
      <td class="c">${esc(r.comment)}</td>
      <td><span class="st ${esc(r.status)}">${ST[r.status] || esc(r.status)}</span>
        ${reason ? `<div class="reason">${esc(reason)}</div>` : ''}
        ${r.commentUrl && r.status !== 'deleted' ? `<div><a href="${esc(r.commentUrl)}" target="_blank">댓글 보기</a></div>` : ''}
        ${shots ? `<div class="meta">${shots}</div>` : ''}</td>
      <td>${['posted', 'unverified', 'delete_failed'].includes(r.status) ? `<button class="btn sm" data-del="${esc(r.id)}">삭제</button>` : ''}</td>
    </tr>`;
  }).join('') : `<tr><td colspan="6" class="meta">아직 기록이 없어요.</td></tr>`;
}
$('#refreshLog').onclick = async () => {
  const btn = $('#refreshLog');
  btn.disabled = true; btn.textContent = '불러오는 중…';
  try {
    await Promise.all([loadLog(), loadState()]);
    $('#logUpdated').textContent = `갱신됨 ${new Date().toLocaleTimeString('ko-KR')} · ${lastLog.length}건`;
  } catch (e) {
    $('#logUpdated').textContent = '갱신 실패: ' + e.message;
  } finally { btn.disabled = false; btn.textContent = '새로고침'; }
};
$('#clearLog').onclick = async () => {
  if (busy) return alertBox('진행 중에는 비울 수 없어요.', true);
  if (!lastLog.length) return;
  if (!confirm(`기록 ${lastLog.length}건을 비울까요?\n지금 기록은 data/archive 폴더에 백업되고, 영상당 1개 · 오늘 게시 수 계산도 새로 시작돼요.`)) return;
  try {
    const r = await api('/api/log/archive', { method: 'POST' });
    await Promise.all([loadLog(), loadState()]);
    $('#logUpdated').textContent = `${r.archived}건 비움 · 백업: data/${r.file}`;
  } catch (e) { alertBox(e.message, true); }
};

$('#logBody').addEventListener('click', async e => {
  const id = e.target.dataset.del;
  if (!id || busy) return;
  resetSteps();
  try {
    const { jobId } = await api(`/api/delete/${id}`, { method: 'POST' });
    await followJob(jobId);
  } catch (err) { alertBox(err.message, true); }
});

loadState().catch(e => alertBox('서버 연결 실패: ' + e.message, true));
// 로그인 창을 닫으면 상태가 바뀌도록 주기적으로 다시 확인
setInterval(() => { if (!busy) loadState().catch(() => {}); }, 4000);
loadLog().catch(() => {});
