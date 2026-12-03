// AI: 영상 속 연애 고민 정리 → 시청자 페르소나 댓글 초안 → 규칙 검증 → 어긋나면 재생성

const charLen = s => [...(s || '')].length;

function bigrams(s) {
  const t = (s || '').replace(/\s+/g, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}
export function similarity(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/** 댓글 규칙 검사. 문제 목록을 돌려줌 (빈 배열 = 통과) */
export function validateComment(comment, { min_chars, max_chars, brand }, { scene = '', previous = [] } = {}) {
  const problems = [];
  const c = (comment || '').trim();
  const n = charLen(c);
  if (n < min_chars || n > max_chars) problems.push(`길이 ${n}자 (허용 ${min_chars}~${max_chars}자)`);
  if (!c.includes(brand)) problems.push(`'${brand}' 이름이 없음`);
  if (/https?:\/\/|www\.|\b[\w-]+\.(com|kr|net|co|me|ly)\b/i.test(c)) problems.push('링크 포함');
  if (/#\S/.test(c)) problems.push('해시태그 포함');
  // 운명원을 직접 이용해 본 것처럼 지어낸 후기 금지
  const esc = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fakeReview = new RegExp(
    `${esc}[^.!?\\n]{0,25}(봤는데|봤더니|받았는데|받아봤|받았더니|다녀왔|다녀옴|갔다왔|가봤|해봤|해봄|맞더라|맞췄|맞았|소름|진짜 잘 ?보더라|후기)` +
    `|(봤는데|받아봤|다녀왔|가봤|해봤)[^.!?\\n]{0,15}${esc}`
  );
  if (fakeReview.test(c)) problems.push(`${brand}을(를) 직접 이용해 본 것 같은 후기 표현`);
  if (scene) {
    const keys = scene.split(/[\s,.'"“”‘’…!?~]+/).filter(w => charLen(w) >= 2);
    if (keys.length && !keys.some(k => c.includes(k.slice(0, Math.max(2, charLen(k) - 1)))))
      problems.push('영상 속 장면·말이 댓글에 드러나지 않음');
  }
  for (const p of previous) {
    if (similarity(c, p) > 0.45) { problems.push('이전 댓글과 너무 비슷함'); break; }
  }
  return problems;
}

function buildPrompt(ctx, cfg, feedback, previous) {
  const { min_chars, max_chars, brand } = cfg.comment;
  const source = ctx.transcriptSource === 'transcript'
    ? `[자막]\n${ctx.transcript}`
    : `[자막 없음 — 제목·설명으로 판단]\n${ctx.description}`;
  const comments = ctx.topComments.length
    ? ctx.topComments.map((c, i) => `${i + 1}. ${c.text}`).join('\n')
    : '(인기 댓글 없음)';
  return `너는 유튜브 연애 영상을 방금 끝까지 본 20~30대 한국인 시청자다.

[영상 제목] ${ctx.title}
[채널] ${ctx.channel}
${source}

[인기 댓글]
${comments}

할 일
1) 이 영상이 다루는 연애 고민을 한 줄로 정리한다. (concern)
2) 이 영상에서만 나오는 구체적인 장면이나 말을 하나 고른다. 자막의 표현을 최대한 그대로 짧게 인용한다. (scene)
3) 그 시청자로서 댓글을 쓴다. (comment)
   - 영상 속 그 장면·말을 직접 언급하며 공감하거나 자기 이야기를 짧게 덧붙인다.
   - 인기 댓글의 말투(반말/존댓말, ㅋㅋ·ㅠㅠ 사용)를 참고해 자연스럽게.
   - 끝부분에서 ${brand} 연애사주 이야기를 내 궁금증으로 자연스럽게 꺼낸다. 남에게 들은 소문 정도로만 알고, 나도 한번 보고 싶다는 마음이 드러나면 된다.
     표현은 영상 내용에 맞춰 매번 새로 짓는다. (방향 예: "~라던데 나도 언제 인연 오는지 궁금하다", "~ 얘기 많이 들리던데 이참에 나도 볼까", "이럴 거면 ~에서 내 연애운이나 보고 싶네") 예시 문장을 그대로 베끼지 말 것.
     댓글 전체가 한 사람이 한 호흡에 쓴 글처럼 이어져야 한다. 문장이 중간에 끊기거나 "~고 하더라고"처럼 어색하게 덧붙이지 않는다.
   - 길이는 공백 포함 ${min_chars + 15}~${max_chars - 20}자를 목표로 짧게 쓴다 (절대 ${max_chars}자를 넘기지 않는다). 두세 문장이면 충분하다. 링크·해시태그·이모지 남발 금지.
   - ${brand}을 직접 이용해 본 척하는 후기("봤는데 맞더라" 등)는 절대 금지. 아직 안 가본 사람의 호기심만.
   - 광고 문구 티가 나는 과장(최고, 강추, 무조건)은 쓰지 않는다.
${previous.length ? `\n[이전에 쓴 댓글 — 이것들과 다른 문장·구성으로]\n${previous.map(p => '- ' + p).join('\n')}\n` : ''}${feedback ? `\n[직전 초안의 문제 — 반드시 고쳐서 다시]\n${feedback}\n` : ''}
JSON 한 개만 출력: {"concern": "...", "scene": "...", "comment": "..."}`;
}

async function callAnthropic(prompt, model, signal) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 800, temperature: 0.9, messages: [{ role: 'user', content: prompt }] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`Anthropic ${r.status}: ${j.error?.message || JSON.stringify(j)}`);
  return j.content?.map(c => c.text || '').join('') || '';
}

async function callOpenAI(prompt, model, signal) {
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({ model, temperature: 0.9, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: prompt }] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${j.error?.message || JSON.stringify(j)}`);
  return j.choices?.[0]?.message?.content || '';
}

async function callGemini(prompt, model, signal) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.9, responseMimeType: 'application/json' },
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${j.error?.message || JSON.stringify(j)}`);
  return j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
}

export function activeProvider(aiCfg) {
  const want = aiCfg.provider || 'auto';
  const has = { anthropic: !!process.env.ANTHROPIC_API_KEY, openai: !!process.env.OPENAI_API_KEY, gemini: !!process.env.GEMINI_API_KEY };
  if (want !== 'auto') return has[want] ? want : null;
  return ['anthropic', 'openai', 'gemini'].find(p => has[p]) || null;
}

// 일시적 오류(혼잡 503 · 속도 제한 429 · 500)는 잠깐 기다렸다가 다시 시도
async function callLLM(prompt, aiCfg, signal) {
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try { return await callLLMOnce(prompt, aiCfg, signal); }
    catch (e) {
      lastErr = e;
      if (signal?.aborted) throw e;
      if (!/ (429|500|502|503|529):/.test(String(e.message))) throw e;
      await new Promise(r => setTimeout(r, 2000 * (i + 1)));
    }
  }
  throw lastErr;
}

async function callLLMOnce(prompt, aiCfg, signal) {
  const p = activeProvider(aiCfg);
  if (p === 'anthropic') return callAnthropic(prompt, aiCfg.anthropic_model, signal);
  if (p === 'openai') return callOpenAI(prompt, aiCfg.openai_model, signal);
  if (p === 'gemini') return callGemini(prompt, aiCfg.gemini_model, signal);
  throw new Error('AI 키가 없습니다. .env 에 ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY 중 하나를 넣고 다시 실행하세요.');
}

export function parseJson(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI 응답에서 JSON을 찾지 못함');
  return JSON.parse(m[0]);
}

/** ② 영상 선택 → 고민 한 줄 + 댓글 초안 (규칙 통과할 때까지 최대 4번) */
export async function draftComment(ctx, cfg, previous = [], signal) {
  let feedback = '', last = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    if (signal?.aborted) throw Object.assign(new Error('취소됨'), { name: 'AbortError' });
    const raw = await callLLM(buildPrompt(ctx, cfg, feedback, previous.slice(-8)), cfg.ai, signal);
    let out;
    try { out = parseJson(raw); } catch (e) { feedback = 'JSON 형식으로만 답할 것'; continue; }
    const comment = String(out.comment || '').replace(/\s+/g, ' ').trim();
    const problems = validateComment(comment, cfg.comment, { scene: out.scene, previous });
    last = { concern: String(out.concern || '').trim(), scene: String(out.scene || '').trim(), comment, problems, attempts: attempt };
    if (!problems.length) return last;
    feedback = problems.join(' / ') + ` (직전 초안: "${comment}")`;
    const n = charLen(comment);
    if (n > cfg.comment.max_chars) feedback += `\n직전 초안은 ${n}자였다. 최소 ${n - cfg.comment.max_chars + 20}자를 줄여라. 문장 하나를 통째로 빼고 두 문장으로 써라.`;
    if (n < cfg.comment.min_chars) feedback += `\n직전 초안은 ${n}자였다. 영상 속 장면에 대한 내 반응을 한 문장 더 넣어라.`;
    if (process.env.YCA_DEBUG) console.log('[draft retry]', attempt, problems, '|', out.scene, '|', comment);
  }
  if (!last) throw new Error('AI가 올바른 형식으로 답하지 않았습니다. 다시 시도하세요.');
  return last; // 문제가 남아 있으면 화면에 표시하고, 게시는 막힘
}
