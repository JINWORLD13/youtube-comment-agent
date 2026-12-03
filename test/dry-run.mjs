// 리허설: 크롬 프로필 열기 → 댓글 창 → 한 글자씩 입력까지 확인하고, 게시하지 않고 취소
// 사용: node test/dry-run.mjs <영상ID 또는 링크> [프로필 이름]
import { postComment } from '../src/poster.js';
import { loadConfig } from '../src/config.js';
import { extractVideoId } from '../src/youtube.js';

const videoId = extractVideoId(process.argv[2]);
const profile = process.argv[3] || '유튜브1';
if (!videoId) { console.error('영상 링크나 ID를 넣으세요'); process.exit(1); }
const cfg = loadConfig();
const text = '리허설 입력 테스트입니다. 이 문장은 게시되지 않고 취소됩니다.';
try {
  const r = await postComment({ jobId: 'dryrun', profile, videoId, text, typing: cfg.typing, dryRun: true },
    { onStatus: (p, m) => console.log(`[${p}] ${m}`) });
  console.log('성공', r);
} catch (e) {
  console.log('실패:', e.message, '\n캡처:', e.screenshot);
  process.exitCode = 1;
}
