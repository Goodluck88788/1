// 웹앱 서버
//   /        유튜브 자막 → 문어체 문서 변환 (API 사용)
//   /clean/  영상 자막·글씨 지우개 (브라우저 안에서만 처리, 서버 API 없음)

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { DEFAULT_OPTIONS, buildDocument, toMarkdown, toPlainText, toSentences } from './src/document.js';
import { isAvailable, polishDocument } from './src/llm.js';
import { TranscriptError, fetchTranscript, parsePastedTranscript, parseVideoId } from './src/youtube.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(here, 'public')));

function normalizeOptions(input = {}) {
  const clamp = (value, min, max, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  };

  return {
    ...DEFAULT_OPTIONS,
    strict: Boolean(input.strict),
    dropFillers: input.dropFillers !== false,
    convertEndings: input.convertEndings !== false,
    includeTimestamps: input.includeTimestamps !== false,
    sectionMinutes: clamp(input.sectionMinutes, 0, 30, DEFAULT_OPTIONS.sectionMinutes),
    paragraphSentences: clamp(input.paragraphSentences, 2, 10, DEFAULT_OPTIONS.paragraphSentences),
    useAI: Boolean(input.useAI),
    lang: /^[a-zA-Z-]{2,10}$/.test(input.lang || '') ? input.lang : 'ko',
  };
}

app.get('/api/config', (req, res) => {
  res.json({
    ai: isAvailable(),
    model: process.env.CLAUDE_MODEL || 'claude-opus-5',
    defaults: DEFAULT_OPTIONS,
  });
});

app.post('/api/document', async (req, res) => {
  const { url, transcript } = req.body || {};
  const options = normalizeOptions(req.body?.options);
  const warnings = [];

  try {
    let meta;
    let segments;
    let track = null;

    if (transcript && String(transcript).trim()) {
      segments = parsePastedTranscript(transcript);
      if (!segments.length) throw new TranscriptError('붙여넣은 자막에서 문장을 찾지 못했습니다.', 'EMPTY_INPUT', 400);
      const videoId = url ? parseVideoId(url) : null;
      meta = {
        videoId,
        title: (req.body?.title && String(req.body.title).slice(0, 200)) || '붙여넣은 자막 정리',
        author: '',
        duration: segments.at(-1)?.start || 0,
        url: videoId ? `https://www.youtube.com/watch?v=${videoId}` : '',
        thumbnail: videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '',
      };
    } else {
      const videoId = parseVideoId(url);
      if (!videoId) {
        throw new TranscriptError(
          '유튜브 주소를 인식하지 못했습니다. 예: https://www.youtube.com/watch?v=... 또는 https://youtu.be/...',
          'INVALID_URL',
          400
        );
      }
      const fetched = await fetchTranscript(videoId, { lang: options.lang });
      meta = fetched.meta;
      segments = fetched.segments;
      track = fetched.track;
      if (track?.auto) warnings.push('자동 생성 자막이라 원문에 오탈자가 있을 수 있습니다.');
    }

    let document = buildDocument({ meta, segments, options });
    document.trackName = track ? `${track.name}${track.auto ? ' (자동 생성)' : ''}` : '직접 입력';

    if (options.useAI) {
      if (!isAvailable()) {
        warnings.push('ANTHROPIC_API_KEY가 설정되지 않아 규칙 기반 변환만 적용했습니다.');
      } else {
        const { sentences } = toSentences(segments);
        const polished = await polishDocument(document, sentences, {});
        warnings.push(...(polished.warnings || []));
        document = polished;
      }
    }

    res.json({
      meta,
      track,
      engine: document.engine,
      document: {
        title: document.title,
        summary: document.summary,
        keywords: document.keywords || [],
        sections: document.sections,
        trackName: document.trackName,
      },
      markdown: toMarkdown(document, options),
      text: toPlainText(document),
      rawTranscript: {
        text: document.rawText,
        segments: segments.slice(0, 5000),
      },
      stats: document.stats,
      warnings,
    });
  } catch (error) {
    if (error instanceof TranscriptError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('[document] 처리 실패:', error);
    res.status(500).json({ error: `문서를 만드는 중 문제가 생겼습니다: ${error.message}`, code: 'INTERNAL' });
  }
});

app.use((req, res) => res.status(404).json({ error: '요청한 경로를 찾을 수 없습니다.' }));

if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(`유튜브 스크립트 문서화: http://localhost:${PORT}`);
    console.log(`영상 자막 지우개:     http://localhost:${PORT}/clean/`);
    console.log(`AI 다듬기: ${isAvailable() ? '사용 가능' : '비활성 (ANTHROPIC_API_KEY 없음)'}`);
  });
}

export default app;
