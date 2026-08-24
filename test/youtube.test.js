import assert from 'node:assert/strict';
import test from 'node:test';

import { parsePastedTranscript, parseVideoId } from '../src/youtube.js';

test('여러 형태의 유튜브 주소에서 ID를 찾는다', () => {
  const id = 'dQw4w9WgXcQ';
  const inputs = [
    `https://www.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/watch?v=${id}&t=42s`,
    `https://youtu.be/${id}?si=abc`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://m.youtube.com/watch?v=${id}`,
    `youtube.com/watch?v=${id}`,
    id,
  ];
  for (const input of inputs) assert.equal(parseVideoId(input), id, input);
});

test('유튜브가 아닌 주소는 거절한다', () => {
  assert.equal(parseVideoId('https://vimeo.com/12345'), null);
  assert.equal(parseVideoId('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseVideoId(''), null);
});

test('SRT 자막을 파싱한다', () => {
  const srt = '1\n00:00:01,000 --> 00:00:04,000\n안녕하세요\n\n2\n00:00:05,500 --> 00:00:08,000\n반갑습니다';
  const segments = parsePastedTranscript(srt);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].start, 1);
  assert.equal(segments[1].start, 5.5);
  assert.equal(segments[1].text, '반갑습니다');
});

test('“00:12 문장” 형식을 파싱한다', () => {
  const segments = parsePastedTranscript('00:12 안녕하세요\n01:05 오늘은 리액트를 봅니다');
  assert.equal(segments.length, 2);
  assert.equal(segments[1].start, 65);
});

test('시간 표시가 없으면 통째로 한 조각으로 본다', () => {
  const segments = parsePastedTranscript('안녕하세요 오늘은 리액트를 봅니다');
  assert.equal(segments.length, 1);
  assert.equal(segments[0].start, 0);
});
