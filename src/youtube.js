// 영상 목록 · 자막 · 인기 댓글 가져오기 (API 키 없이 youtubei.js 사용)
import { Innertube, Log } from 'youtubei.js';

// 라이브러리가 모르는 화면 요소를 만날 때마다 찍는 경고는 끄고, 진짜 오류만 표시
Log.setLevel(Log.Level.ERROR);

let ytPromise = null;
function yt() {
  if (!ytPromise) {
    ytPromise = Innertube.create({ lang: 'ko', location: 'KR', retrieve_player: false })
      .catch(e => { ytPromise = null; throw e; });
  }
  return ytPromise;
}

const txt = v => (v == null ? '' : typeof v === 'string' ? v : (v.text ?? v.toString?.() ?? '')).trim();

/** "3시간 전", "2 days ago", "스트리밍 시간: 1일 전" → 지난 시간(시간 단위). 모르면 null */
export function parseRelativeHours(s) {
  if (!s) return null;
  const t = String(s).replace(/\s+/g, ' ');
  const m = t.match(/(\d+)\s*(초|분|시간|일|주|개월|달|년|second|minute|hour|day|week|month|year)s?/i);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const map = {
    초: 1 / 3600, second: 1 / 3600, 분: 1 / 60, minute: 1 / 60, 시간: 1, hour: 1,
    일: 24, day: 24, 주: 168, week: 168, 개월: 720, 달: 720, month: 720, 년: 8760, year: 8760,
  };
  return n * (map[unit] ?? 0);
}

/** "조회수 1.2천회", "1,234 views", "1.2만회" → 숫자 */
export function parseViews(s) {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  const t = String(s).replace(/,/g, '');
  const m = t.match(/([\d.]+)\s*(천|만|억|K|M|B)?/i);
  if (!m) return null;
  const mult = { 천: 1e3, 만: 1e4, 억: 1e8, k: 1e3, m: 1e6, b: 1e9 }[(m[2] || '').toLowerCase()] || 1;
  return Math.round(Number(m[1]) * mult);
}

export function extractVideoId(input) {
  if (!input) return null;
  const s = String(input).trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = s.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/);
  return m ? m[1] : null;
}

// 새 검색 결과 형식(LockupView): 메타데이터 줄에서 채널 · 조회수 · 날짜를 뽑아냄
function fromLockup(v) {
  const id = v.content_id;
  const parts = (v.metadata?.metadata?.metadata_rows || [])
    .flatMap(r => (r.metadata_parts || []).map(p => txt(p.text)))
    .filter(Boolean);
  const viewsPart = parts.find(p => /조회수|views?|회$/i.test(p)) || '';
  const published = parts.find(p => /전$|ago|스트리밍/i.test(p)) || '';
  const channel = parts.find(p => p !== viewsPart && p !== published) || '';
  return {
    id,
    url: `https://www.youtube.com/watch?v=${id}`,
    title: txt(v.metadata?.title),
    channel,
    published,
    ageHours: parseRelativeHours(published),
    views: parseViews(viewsPart),
    thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
}

function toItem(v) {
  if (v.type === 'LockupView') return v.content_type === 'VIDEO' && v.content_id ? fromLockup(v) : null;
  if (v.type !== 'Video') return null;
  const id = v.video_id || v.id;
  const published = txt(v.published);
  return {
    id,
    url: `https://www.youtube.com/watch?v=${id}`,
    title: txt(v.title),
    channel: v.author?.name || '',
    published,
    ageHours: parseRelativeHours(published),
    views: parseViews(txt(v.view_count) || txt(v.short_view_count)),
    thumbnail: v.best_thumbnail?.url || v.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
}

async function searchVideos(query, upload_date) {
  const client = await yt();
  const res = await client.search(query, { type: 'video', upload_date });
  return (res.videos || [])
    .filter(v => !(v.type === 'Video' && (v.is_live || v.is_upcoming)))
    .map(v => { try { return toItem(v); } catch { return null; } })
    .filter(v => v && v.id);
}

/** ① 영상 불러오기: 여러 연애 검색어 결과를 합쳐 최신순 정렬 */
export async function fetchLatest({ keywords, upload_date = 'week', max_results = 24 }) {
  const seen = new Map();
  const results = await Promise.allSettled(keywords.map(k => searchVideos(k, upload_date)));
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const v of r.value) if (!seen.has(v.id)) seen.set(v.id, v);
  }
  if (!seen.size) {
    const firstErr = results.find(r => r.status === 'rejected');
    if (firstErr) throw new Error('유튜브 검색 실패: ' + firstErr.reason?.message);
  }
  return [...seen.values()]
    .sort((a, b) => (a.ageHours ?? 1e9) - (b.ageHours ?? 1e9))
    .slice(0, max_results);
}

/** 가점: '연애' 키워드로 뜨기 직전 영상 (조회수 범위 + 시간당 조회수) */
export async function findRising({ keyword = '연애', min_views = 1000, max_views = 5000, min_views_per_hour = 150 }) {
  const pools = await Promise.allSettled([
    searchVideos(keyword, 'today'),
    searchVideos(keyword + ' 고민', 'today'),
    searchVideos(keyword, 'week'),
  ]);
  const seen = new Map();
  for (const p of pools) if (p.status === 'fulfilled') for (const v of p.value) seen.set(v.id, v);
  const out = [];
  for (const v of seen.values()) {
    if (v.views == null || v.ageHours == null) continue;
    const hours = Math.max(v.ageHours, 0.25);
    const vph = Math.round(v.views / hours);
    if (v.views >= min_views && v.views <= max_views && vph >= min_views_per_hour) {
      out.push({ ...v, viewsPerHour: vph, rising: true });
    }
  }
  return out.sort((a, b) => b.viewsPerHour - a.viewsPerHour);
}

/** ② 영상 선택 시: 자막(없으면 제목·설명) + 인기 댓글 */
export async function fetchContext(videoId) {
  const client = await yt();
  const info = await client.getInfo(videoId);
  const b = info.basic_info || {};
  const ctx = {
    id: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: b.title || '',
    channel: b.channel?.name || b.author || '',
    description: (b.short_description || '').slice(0, 2000),
    published: txt(info.primary_info?.relative_date) || txt(info.primary_info?.published) || b.publish_date || '',
    views: b.view_count ?? null,
    thumbnail: b.thumbnail?.[0]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    transcript: '',
    transcriptSource: 'none',
    topComments: [],
  };

  // 자막: 앱(ANDROID → IOS) 클라이언트로 자막 트랙 주소를 받아 직접 내려받음
  for (const clientName of ['ANDROID', 'IOS']) {
    if (ctx.transcript) break;
    try {
      const bi = await client.getBasicInfo(videoId, { client: clientName });
      const tracks = bi.captions?.caption_tracks || [];
      if (!tracks.length) continue;
      const track = tracks.find(t => t.language_code === 'ko' && t.kind !== 'asr')
        || tracks.find(t => t.language_code === 'ko')
        || tracks.find(t => (t.language_code || '').startsWith('ko'))
        || tracks[0];
      const res = await fetch(track.base_url + '&fmt=json3');
      if (!res.ok) continue;
      const data = await res.json();
      const lines = (data.events || []).map(ev => {
        const text = (ev.segs || []).map(x => x.utf8 || '').join('').replace(/\s+/g, ' ').trim();
        if (!text) return null;
        const sec = Math.floor((ev.tStartMs || 0) / 1000);
        return `[${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}] ${text}`;
      }).filter(Boolean);
      if (lines.length) {
        let joined = lines.join('\n');
        if (joined.length > 14000) {
          // 긴 영상은 앞·중간·뒤를 고르게 남김
          const third = Math.floor(lines.length / 3);
          const pick = (arr, n) => arr.join('\n').slice(0, n);
          joined = [pick(lines.slice(0, third), 4600), pick(lines.slice(third, third * 2), 4600), pick(lines.slice(third * 2), 4600)].join('\n…\n');
        }
        ctx.transcript = joined;
        ctx.transcriptSource = 'transcript';
      }
    } catch { /* 다음 클라이언트 시도 */ }
  }
  if (!ctx.transcript) ctx.transcriptSource = 'title_description';

  try {
    const comments = await client.getComments(videoId, 'TOP_COMMENTS');
    ctx.topComments = (comments.contents || [])
      .map(t => t.comment)
      .filter(Boolean)
      .map(c => ({ text: txt(c.content).slice(0, 300), likes: c.like_count || '' }))
      .filter(c => c.text)
      .slice(0, 15);
  } catch { /* 댓글 사용 중지 영상 */ }

  return ctx;
}
