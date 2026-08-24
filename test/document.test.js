import assert from 'node:assert/strict';
import test from 'node:test';

import { buildDocument, toMarkdown, toPlainText } from '../src/document.js';
import { buildChunks, extractJson } from '../src/llm.js';

const meta = { videoId: 'abc12345678', title: '테스트 영상', author: '테스트 채널', duration: 600, url: 'https://youtu.be/abc12345678' };

function sampleSegments(count = 40) {
  return Array.from({ length: count }, (_, index) => ({
    start: index * 15,
    duration: 15,
    text: `어 그러니까 ${index}번 항목은 이렇게 처리해요 결과가 좋았습니다`,
  }));
}

test('자막에서 구간과 문단이 있는 문서를 만든다', () => {
  const document = buildDocument({ meta, segments: sampleSegments(), options: { sectionMinutes: 3 } });
  assert.ok(document.sections.length >= 3, '3분 단위 구간이 나뉜다');
  assert.ok(document.stats.sentences > 0);
  const firstParagraph = document.sections[0].paragraphs[0].text;
  assert.match(firstParagraph, /처리한다/);
  assert.doesNotMatch(firstParagraph, /처리해요/);
});

test('구간 나누기를 끄면 본문 하나로 묶는다', () => {
  const document = buildDocument({ meta, segments: sampleSegments(), options: { sectionMinutes: 0 } });
  assert.equal(document.sections.length, 1);
  assert.equal(document.sections[0].heading, '본문');
});

test('마크다운과 일반 텍스트를 만든다', () => {
  const document = buildDocument({ meta, segments: sampleSegments(12) });
  const markdown = toMarkdown(document);
  assert.match(markdown, /^# 테스트 영상/);
  assert.match(markdown, /테스트 채널/);
  assert.match(toPlainText(document), /테스트 영상/);
});

test('AI 호출 단위로 문장을 자른다', () => {
  const sentences = Array.from({ length: 40 }, (_, index) => ({ start: index * 10, text: '가'.repeat(200) }));
  const chunks = buildChunks(sentences, 1000);
  assert.ok(chunks.length > 1);
  assert.equal(chunks[0].start, 0);
});

test('코드펜스가 붙은 JSON 응답도 읽어 낸다', () => {
  const parsed = extractJson('```json\n{"sections":[{"heading":"제목","paragraphs":["문단"]}]}\n```');
  assert.equal(parsed.sections[0].heading, '제목');
  assert.equal(extractJson('설명 없음'), null);
});
