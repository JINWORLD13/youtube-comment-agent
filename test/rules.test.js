import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.YCA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'yca-'));
const store = await import('../src/store.js');
const { validateComment, similarity, parseJson } = await import('../src/ai.js');
const { parseRelativeHours, parseViews, extractVideoId } = await import('../src/youtube.js');

const C = { min_chars: 40, max_chars: 120, brand: '운명원' };

test('운영 규칙: 영상당 1개 · 하루 상한 · 진행 중 잠금 · 실패는 재시도 가능', () => {
  assert.equal(store.checkRules('AAAAAAAAAAA', 2), null);
  const a = store.addRecord({ videoId: 'AAAAAAAAAAA', profile: '유튜브1', comment: 'x', status: 'running' });
  assert.match(store.checkRules('BBBBBBBBBBB', 2), /게시하는 중/);
  store.updateRecord(a.id, { status: 'failed' });
  assert.equal(store.checkRules('AAAAAAAAAAA', 2), null, '실패한 영상은 다시 시도 가능');
  const b = store.addRecord({ videoId: 'AAAAAAAAAAA', profile: '유튜브1', comment: 'x', status: 'posted', postedAt: new Date().toISOString() });
  assert.match(store.checkRules('AAAAAAAAAAA', 2), /이미 유튜브1/);
  store.updateRecord(b.id, { status: 'deleted' });
  assert.match(store.checkRules('AAAAAAAAAAA', 2), /이미/, '삭제해도 같은 영상에는 다시 안 달림');
  store.addRecord({ videoId: 'CCCCCCCCCCC', profile: '유튜브2', comment: 'y', status: 'unverified', postedAt: new Date().toISOString() });
  assert.equal(store.todayCount(), 2);
  assert.match(store.checkRules('DDDDDDDDDDD', 2), /상한/);
  assert.equal(store.checkRules('DDDDDDDDDDD', 3), null);
});

test('프로필 자동 배정은 오늘 가장 적게 쓴 계정', () => {
  const profiles = ['유튜브1', '유튜브2', '유튜브3'];
  assert.equal(store.pickProfile('auto', profiles), '유튜브3');
  assert.equal(store.pickProfile('유튜브2', profiles), '유튜브2');
  assert.throws(() => store.pickProfile('유튜브9', profiles));
});

test('댓글 검증', () => {
  const good = '남자는 관심 있으면 먼저 연락한다는 말에 뼈 맞았어요ㅠㅠ 저도 맨날 기다리기만 했는데... 운명원 연애사주가 그렇게 잘 본다던데 나도 한번 보고 싶다';
  assert.deepEqual(validateComment(good, C, { scene: '관심 있으면 먼저 연락한다' }), []);
  assert.ok(validateComment('짧다 운명원', C).some(p => p.includes('길이')));
  assert.ok(validateComment(good.replace('운명원', '그곳'), C).some(p => p.includes('이름')));
  assert.ok(validateComment(good + ' https://a.com', { ...C, max_chars: 200 }).some(p => p.includes('링크')));
  assert.ok(validateComment(good.slice(0, 90) + ' #연애', C).some(p => p.includes('해시태그')));
  const fake = '먼저 연락한다는 말 공감해요. 저 운명원에서 연애사주 봤는데 진짜 소름 돋게 맞더라고요 다들 꼭 가보세요 진심으로요ㅠㅠ';
  assert.ok(validateComment(fake, C).some(p => p.includes('후기')));
  assert.ok(validateComment(good, C, { scene: '이별 후 재회 타이밍 삼개월' }).some(p => p.includes('장면')));
  assert.ok(validateComment(good, C, { previous: [good] }).some(p => p.includes('비슷')));
  assert.ok(similarity('가나다라마바', '가나다라마바') > 0.99);
  assert.equal(parseJson('```json\n{"a":1}\n```').a, 1);
});

test('유튜브 텍스트 파싱', () => {
  assert.equal(parseRelativeHours('3시간 전'), 3);
  assert.equal(parseRelativeHours('2일 전'), 48);
  assert.equal(parseRelativeHours('스트리밍 시간: 30분 전'), 0.5);
  assert.equal(parseRelativeHours('5 hours ago'), 5);
  assert.equal(parseViews('조회수 1.2천회'), 1200);
  assert.equal(parseViews('조회수 3,456회'), 3456);
  assert.equal(parseViews('1.5만회'), 15000);
  assert.equal(extractVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('nope'), null);
});
