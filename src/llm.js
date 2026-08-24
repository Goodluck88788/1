// 선택 기능: Claude로 문어체 문서를 다듬는다. (ANTHROPIC_API_KEY가 있을 때만 동작)

import Anthropic from '@anthropic-ai/sdk';
import { formatTime } from './transcript.js';

const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5';
const CHUNK_CHARS = Number(process.env.CHUNK_CHARS || 3500);
const CONCURRENCY = 3;

export function isAvailable() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

let client = null;
function getClient() {
  if (!client) client = new Anthropic();
  return client;
}

const SYSTEM_PROMPT = `당신은 한국어 원고 편집자입니다. 유튜브 자막(말로 한 구어체)을 읽고, 읽기 좋은 문어체 문서로 다시 씁니다.

규칙:
- 자막에 없는 내용을 지어내지 않습니다. 사실, 숫자, 고유명사는 그대로 둡니다.
- 중요한 내용을 빠뜨리지 않습니다. 요약이 아니라 "문체 변환 + 정리"입니다.
- 종결어미는 '-다'체(평서형)로 씁니다. ~합니다/~해요/~죠 같은 구어체 어미를 쓰지 않습니다.
- "어", "음", "그", "뭐", "이제" 같은 군말과 반복, 자막 오류로 생긴 중복 표현을 정리합니다.
- 한 문단은 3~6문장으로 묶고, 내용이 바뀌면 문단을 나눕니다.
- 소제목은 그 부분의 실제 내용을 요약한 짧은 명사구로 답니다. ("구간 1" 같은 번호 제목은 쓰지 않습니다.)
- 구어체 인용이 꼭 필요한 경우에만 큰따옴표로 남깁니다.

출력은 아래 형태의 JSON 하나만 출력합니다. 설명, 코드펜스, 다른 문장을 덧붙이지 않습니다.
{"sections":[{"heading":"소제목","paragraphs":["문단1","문단2"]}]}`;

/** 문장들을 API 호출 단위로 자른다. */
export function buildChunks(sentences, maxChars = CHUNK_CHARS) {
  const chunks = [];
  let buffer = [];
  let length = 0;

  for (const sentence of sentences) {
    buffer.push(sentence);
    length += sentence.text.length + 1;
    if (length >= maxChars) {
      chunks.push(buffer);
      buffer = [];
      length = 0;
    }
  }
  if (buffer.length) chunks.push(buffer);

  return chunks.map((items) => ({
    start: items[0].start,
    end: items[items.length - 1].start,
    text: items.map((item) => item.text).join(' '),
  }));
}

/** 모델 응답에서 JSON 객체만 뽑아낸다. (코드펜스나 군더더기가 붙어도 견딘다) */
export function extractJson(text) {
  if (!text) return null;
  const withoutFence = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = withoutFence.indexOf('{');
  const end = withoutFence.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(withoutFence.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function callModel(messages, { system, maxTokens = 16000 }) {
  const response = await getClient().messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    system,
    messages,
  });
  return response.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

async function rewriteChunk(chunk, meta, index, total) {
  const prompt = [
    `영상 제목: ${meta.title || '(제목 없음)'}`,
    meta.author ? `채널: ${meta.author}` : '',
    `구간: ${formatTime(chunk.start)} ~ ${formatTime(chunk.end)} (전체 ${total}개 중 ${index + 1}번째)`,
    '',
    '아래 자막을 문어체 문서로 다시 써 주세요.',
    '---',
    chunk.text,
  ]
    .filter(Boolean)
    .join('\n');

  const text = await callModel([{ role: 'user', content: prompt }], { system: SYSTEM_PROMPT });
  const parsed = extractJson(text);
  const sections = Array.isArray(parsed?.sections) ? parsed.sections : [];

  return sections
    .filter((section) => Array.isArray(section.paragraphs) && section.paragraphs.length)
    .map((section) => ({
      heading: String(section.heading || '내용').trim(),
      start: chunk.start,
      end: chunk.end,
      paragraphs: section.paragraphs
        .map((paragraph) => String(paragraph).trim())
        .filter(Boolean)
        .map((paragraph) => ({ start: chunk.start, end: chunk.end, text: paragraph })),
    }));
}

async function summarize(sections, meta) {
  const outline = sections
    .map((section) => `- ${section.heading}: ${section.paragraphs[0]?.text.slice(0, 200) || ''}`)
    .join('\n')
    .slice(0, 8000);

  const text = await callModel(
    [
      {
        role: 'user',
        content: `영상 제목: ${meta.title || ''}\n\n문서 개요:\n${outline}\n\n이 문서의 제목, 3~5문장 요약, 핵심 키워드 5개를 JSON으로만 출력하세요.\n{"title":"...","summary":"...","keywords":["..."]}`,
      },
    ],
    {
      system: '당신은 한국어 편집자입니다. 문어체(-다체)로 간결하게 씁니다. JSON 외의 텍스트는 출력하지 않습니다.',
      maxTokens: 2000,
    }
  );

  const parsed = extractJson(text) || {};
  return {
    title: typeof parsed.title === 'string' ? parsed.title.trim() : null,
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : null,
    keywords: Array.isArray(parsed.keywords) ? parsed.keywords.map(String).slice(0, 8) : [],
  };
}

async function mapWithLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });

  await Promise.all(runners);
  return results;
}

/**
 * 규칙 기반으로 만든 문서를 Claude로 다시 쓴다.
 * 실패한 구간은 규칙 기반 결과를 그대로 쓰고 warnings에 남긴다.
 */
export async function polishDocument(baseDocument, sentences, options = {}) {
  const warnings = [];
  const chunks = buildChunks(sentences);
  if (!chunks.length) return { ...baseDocument, warnings };

  const rewritten = await mapWithLimit(chunks, CONCURRENCY, async (chunk, index) => {
    try {
      return await rewriteChunk(chunk, baseDocument.meta, index, chunks.length);
    } catch (error) {
      warnings.push(`${formatTime(chunk.start)} 구간은 AI 변환에 실패해 규칙 기반 결과를 사용했습니다. (${error.message})`);
      return null;
    }
  });

  const sections = [];
  rewritten.forEach((result, index) => {
    if (result && result.length) {
      sections.push(...result);
      return;
    }
    // 실패한 구간은 규칙 기반 문단으로 메운다.
    const chunk = chunks[index];
    const fallback = baseDocument.sections
      .flatMap((section) => section.paragraphs)
      .filter((paragraph) => paragraph.start >= chunk.start && paragraph.start <= chunk.end);
    if (fallback.length) {
      sections.push({
        heading: `${formatTime(chunk.start)} ~ ${formatTime(chunk.end)}`,
        start: chunk.start,
        end: chunk.end,
        paragraphs: fallback,
      });
    }
  });

  if (!sections.length) {
    return { ...baseDocument, warnings: [...warnings, 'AI 변환 결과가 비어 있어 규칙 기반 문서를 표시합니다.'] };
  }

  let summary = { title: null, summary: null, keywords: [] };
  if (options.summarize !== false) {
    try {
      summary = await summarize(sections, baseDocument.meta);
    } catch (error) {
      warnings.push(`요약 생성에 실패했습니다. (${error.message})`);
    }
  }

  return {
    ...baseDocument,
    engine: 'ai',
    title: summary.title || baseDocument.title,
    summary: summary.summary,
    keywords: summary.keywords,
    sections: sections.map((section, index) => ({ ...section, index: index + 1 })),
    warnings,
  };
}
