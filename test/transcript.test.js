import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTimeline, cleanSegmentText, formatTime, isKorean, splitSentences, timeAt } from '../src/transcript.js';

test('자막 잡음을 제거한다', () => {
  assert.equal(cleanSegmentText('[음악] 안녕하세요  여러분'), '안녕하세요 여러분');
  assert.equal(cleanSegmentText('♪ (Applause) 반갑습니다'), '반갑습니다');
});

test('연속 중복 자막을 걸러 낸다', () => {
  const { text, marks } = buildTimeline([
    { start: 0, text: '안녕하세요' },
    { start: 2, text: '안녕하세요' },
    { start: 4, text: '반갑습니다' },
  ]);
  assert.equal(text, '안녕하세요 반갑습니다');
  assert.equal(marks.length, 2);
  assert.equal(timeAt(marks, text.indexOf('반갑')), 4);
});

test('문장부호가 없어도 종결어미로 문장을 나눈다', () => {
  const sentences = splitSentences('안녕하세요 오늘은 리액트를 봅니다 이건 정말 쉬워요');
  assert.equal(sentences.length, 3);
  assert.equal(sentences[2].text, '이건 정말 쉬워요');
});

test('영어 자막은 문장부호 기준으로 나눈다', () => {
  const text = 'Hello there. This is a test. Thanks for watching.';
  assert.equal(isKorean(text), false);
  assert.equal(splitSentences(text, { korean: false }).length, 3);
});

test('시간 표기', () => {
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(75), '01:15');
  assert.equal(formatTime(3725), '1:02:05');
});
