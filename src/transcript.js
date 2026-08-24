// 자막 조각(segment)을 정리하고 문장 단위로 나눈다.

const NOISE_PATTERNS = [
  /\[[^\]]{0,20}\]/g,        // [음악], [박수], [Music]
  /\([^)]{0,20}(음악|박수|웃음|잡음|소리|Music|Applause|Laughter)[^)]{0,20}\)/gi,
  /[♪♫]/g,
  /^>>\s*/,
];

/** 자막 한 조각을 다듬는다. */
export function cleanSegmentText(raw) {
  let text = String(raw ?? '').replace(/\r/g, ' ').replace(/\n/g, ' ');
  for (const pattern of NOISE_PATTERNS) text = text.replace(pattern, ' ');
  return text.replace(/\s{2,}/g, ' ').trim();
}

/** 한글 비중이 높으면 한국어 자막으로 본다. */
export function isKorean(text) {
  const sample = text.slice(0, 2000);
  const hangul = (sample.match(/[가-힣]/g) || []).length;
  const letters = (sample.match(/[A-Za-z가-힣]/g) || []).length;
  return letters > 0 && hangul / letters > 0.3;
}

/**
 * 자막 조각들을 하나의 텍스트로 잇고, 글자 위치 → 시각 대응표를 만든다.
 */
export function buildTimeline(segments) {
  let text = '';
  const marks = [];
  let previous = '';

  for (const segment of segments) {
    const cleaned = cleanSegmentText(segment.text);
    if (!cleaned || cleaned === previous) continue;   // 자동 자막의 중복 줄을 걸러 낸다
    previous = cleaned;
    if (text) text += ' ';
    marks.push({ offset: text.length, start: segment.start ?? 0 });
    text += cleaned;
  }
  return { text, marks };
}

/** 글자 위치에 해당하는 자막 시각(초)을 찾는다. */
export function timeAt(marks, offset) {
  if (!marks.length) return 0;
  let low = 0;
  let high = marks.length - 1;
  let found = marks[0];
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (marks[mid].offset <= offset) {
      found = marks[mid];
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found.start;
}

// 문장이 끝났다고 볼 수 있는 한국어 종결 형태들.
const KO_ENDINGS = new RegExp(
  '(습니다|습니까|입니다|니다|세요|십시오|예요|이에요|에요|어요|아요|여요|해요|돼요' +
  '|네요|군요|는군요|거든요|잖아요|더라고요|더라구요|나요|까요|죠|지요|게요|고요|구요' +
  '|한다|간다|된다|이다|있다|없다|같다|보인다|겠다|했다|였다|드립니다|바랍니다)$'
);

/**
 * 문장부호가 거의 없는 자동 자막도 다룰 수 있도록,
 * 문장부호와 한국어 종결어미를 함께 보고 문장을 나눈다.
 */
export function splitSentences(text, options = {}) {
  const { korean = true, maxChars = 220 } = options;
  const sentences = [];
  const tokens = [];

  const wordPattern = /\S+/g;
  let match;
  while ((match = wordPattern.exec(text)) !== null) {
    tokens.push({ word: match[0], offset: match.index });
  }

  let buffer = [];
  let bufferOffset = null;

  const flush = () => {
    if (!buffer.length) return;
    sentences.push({ text: buffer.join(' '), offset: bufferOffset });
    buffer = [];
    bufferOffset = null;
  };

  for (const token of tokens) {
    if (bufferOffset === null) bufferOffset = token.offset;
    buffer.push(token.word);

    const bare = token.word.replace(/["'”’)\]]+$/, '');
    const endsWithPunctuation = /[.!?…]$/.test(bare);
    const endsSentence = endsWithPunctuation || (korean && KO_ENDINGS.test(bare));
    const tooLong = buffer.join(' ').length >= maxChars;

    // 소수점이나 축약어에서 잘리지 않도록 한 글자 뒤의 마침표는 무시한다.
    if (endsWithPunctuation && /^\w\.$/.test(bare)) continue;
    if (endsSentence || tooLong) flush();
  }
  flush();

  return sentences.filter((sentence) => sentence.text.trim().length > 0);
}

/** 초 단위 시각을 mm:ss 또는 hh:mm:ss로 표시한다. */
export function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}
