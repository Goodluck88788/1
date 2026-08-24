// 문장 목록을 문단 · 구간으로 묶어 문서 구조와 마크다운을 만든다.

import { formalizeSentence } from './formalize.js';
import { buildTimeline, formatTime, isKorean, splitSentences, timeAt } from './transcript.js';

export const DEFAULT_OPTIONS = {
  strict: false,
  dropFillers: true,
  convertEndings: true,
  includeTimestamps: true,
  sectionMinutes: 3,
  paragraphSentences: 4,
  paragraphChars: 420,
};

// 접속사 하나만 남은 조각은 다음 문장에 붙인다. (문장 분리 과정에서 생기는 부스러기)
const CONNECTIVE_ONLY = /^(그러니까|그니까|그런데|근데|그래서|그리고|하지만|그러면|그럼|그래도|또|또한|즉|따라서|그러나|아니면|왜냐하면|어쨌든)[,.]?$/;

function mergeFragments(sentences) {
  const merged = [];
  let carry = '';

  for (const sentence of sentences) {
    const text = `${carry}${carry ? ' ' : ''}${sentence.text}`.trim();
    // 군말이 앞에 붙은 접속사 조각도 같이 걸러 낸다. ("어 그러니까")
    const bare = text.replace(/\s+/g, ' ').replace(/^(?:(?:어|음|아|자|그|뭐|이제|막|저기)\s+)+/, '');
    if (CONNECTIVE_ONLY.test(bare) || bare.length < 4) {
      carry = bare;
      continue;
    }
    carry = '';
    merged.push({ ...sentence, text });
  }
  if (carry && merged.length) merged[merged.length - 1].text += ` ${carry}`;
  else if (carry) merged.push({ start: 0, text: carry });
  return merged;
}

/** 자막 조각 → 시각이 붙은 문장 목록. */
export function toSentences(segments) {
  const { text, marks } = buildTimeline(segments);
  const korean = isKorean(text);
  return {
    korean,
    rawText: text,
    sentences: mergeFragments(
      splitSentences(text, { korean }).map((sentence) => ({
        text: sentence.text,
        start: timeAt(marks, sentence.offset),
      }))
    ),
  };
}

function groupParagraphs(sentences, options) {
  const paragraphs = [];
  let buffer = [];

  const flush = () => {
    if (!buffer.length) return;
    paragraphs.push({
      start: buffer[0].start,
      end: buffer[buffer.length - 1].start,
      text: buffer.map((item) => item.text).join(' '),
    });
    buffer = [];
  };

  for (const sentence of sentences) {
    buffer.push(sentence);
    const length = buffer.reduce((sum, item) => sum + item.text.length, 0);
    if (buffer.length >= options.paragraphSentences || length >= options.paragraphChars) flush();
  }
  flush();
  return paragraphs;
}

function groupSections(paragraphs, options) {
  if (!options.sectionMinutes) {
    return [{ index: 1, heading: '본문', start: paragraphs[0]?.start ?? 0, end: paragraphs.at(-1)?.end ?? 0, paragraphs }];
  }

  const window = options.sectionMinutes * 60;
  const sections = [];
  for (const paragraph of paragraphs) {
    const bucket = Math.floor(paragraph.start / window);
    const last = sections.at(-1);
    if (last && last.bucket === bucket) {
      last.paragraphs.push(paragraph);
      last.end = paragraph.end;
    } else {
      sections.push({ bucket, start: paragraph.start, end: paragraph.end, paragraphs: [paragraph] });
    }
  }

  return sections.map((section, index) => ({
    index: index + 1,
    heading: `구간 ${index + 1} · ${formatTime(section.start)}–${formatTime(section.end)}`,
    start: section.start,
    end: section.end,
    paragraphs: section.paragraphs,
  }));
}

/**
 * 자막에서 문서 구조를 만든다. (규칙 기반 변환)
 */
export function buildDocument({ meta, segments, options = {} }) {
  const settings = { ...DEFAULT_OPTIONS, ...options };
  const { sentences, rawText, korean } = toSentences(segments);

  const formalized = sentences
    .map((sentence) => ({
      start: sentence.start,
      text: korean
        ? formalizeSentence(sentence.text, settings)
        : sentence.text.trim(),
    }))
    .filter((sentence) => sentence.text);

  const paragraphs = groupParagraphs(formalized, settings);
  const sections = groupSections(paragraphs, settings);

  return {
    title: meta.title || '자막 정리 문서',
    meta,
    summary: null,
    keywords: [],
    sections,
    engine: 'rules',
    korean,
    rawText,
    stats: {
      segments: segments.length,
      sentences: formalized.length,
      characters: formalized.reduce((sum, item) => sum + item.text.length, 0),
    },
  };
}

/** 문서 구조 → 마크다운 문자열. */
export function toMarkdown(document, options = {}) {
  const settings = { ...DEFAULT_OPTIONS, ...options };
  const lines = [];
  const meta = document.meta || {};

  lines.push(`# ${document.title}`, '');

  const info = [];
  if (meta.author) info.push(`**채널** ${meta.author}`);
  if (meta.duration) info.push(`**길이** ${formatTime(meta.duration)}`);
  if (meta.url) info.push(`**원본** ${meta.url}`);
  if (document.trackName) info.push(`**자막** ${document.trackName}`);
  info.push(`**정리 방식** ${document.engine === 'ai' ? 'AI 문어체 변환' : '규칙 기반 문어체 변환'}`);
  if (info.length) lines.push(`> ${info.join(' · ')}`, '');

  if (document.summary) {
    lines.push('## 요약', '', document.summary, '');
  }
  if (document.keywords?.length) {
    lines.push('## 핵심 키워드', '', document.keywords.map((word) => `- ${word}`).join('\n'), '');
  }

  for (const section of document.sections) {
    const timestamp = settings.includeTimestamps ? ` <sub>(${formatTime(section.start)})</sub>` : '';
    lines.push(`## ${section.heading}${timestamp}`, '');
    for (const paragraph of section.paragraphs) {
      const prefix =
        settings.includeTimestamps && document.engine !== 'ai'
          ? `\`${formatTime(paragraph.start)}\` `
          : '';
      lines.push(`${prefix}${paragraph.text}`, '');
    }
  }

  lines.push('---', '', `*이 문서는 유튜브 자막을 문어체로 자동 변환해 만들었습니다. (${new Date().toISOString().slice(0, 10)})*`);
  return lines.join('\n');
}

/** 문서 구조 → 서식 없는 텍스트. */
export function toPlainText(document) {
  const lines = [document.title, ''];
  if (document.meta?.url) lines.push(`원본: ${document.meta.url}`, '');
  if (document.summary) lines.push('[요약]', document.summary, '');
  for (const section of document.sections) {
    lines.push(`[${section.heading}]`, '');
    for (const paragraph of section.paragraphs) lines.push(paragraph.text, '');
  }
  return lines.join('\n');
}
