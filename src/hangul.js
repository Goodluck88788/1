// 한글 음절 분해/조합 유틸리티 — 종결어미 변환에 사용한다.

const BASE = 0xac00;
const LAST = 0xd7a3;

export const CHO = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
export const JUNG = ['ㅏ','ㅐ','ㅑ','ㅒ','ㅓ','ㅔ','ㅕ','ㅖ','ㅗ','ㅘ','ㅙ','ㅚ','ㅛ','ㅜ','ㅝ','ㅞ','ㅟ','ㅠ','ㅡ','ㅢ','ㅣ'];
export const JONG = ['','ㄱ','ㄲ','ㄳ','ㄴ','ㄵ','ㄶ','ㄷ','ㄹ','ㄺ','ㄻ','ㄼ','ㄽ','ㄾ','ㄿ','ㅀ','ㅁ','ㅂ','ㅄ','ㅅ','ㅆ','ㅇ','ㅈ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];

export function isSyllable(ch) {
  if (!ch) return false;
  const code = ch.codePointAt(0);
  return code >= BASE && code <= LAST;
}

export function decompose(ch) {
  if (!isSyllable(ch)) return null;
  const index = ch.codePointAt(0) - BASE;
  return {
    cho: Math.floor(index / 588),
    jung: Math.floor((index % 588) / 28),
    jong: index % 28,
  };
}

export function compose(cho, jung, jong = 0) {
  return String.fromCodePoint(BASE + cho * 588 + jung * 28 + jong);
}

/** 음절의 받침 글자를 돌려준다. 받침이 없으면 빈 문자열. */
export function getJong(ch) {
  const parts = decompose(ch);
  return parts ? JONG[parts.jong] : '';
}

export function hasJong(ch) {
  return getJong(ch) !== '';
}

/** 받침을 제거한 음절을 돌려준다. (갑 → 가) */
export function stripJong(ch) {
  const parts = decompose(ch);
  if (!parts) return ch;
  return compose(parts.cho, parts.jung, 0);
}

/** 받침을 갈아 끼운다. (가, 'ㄴ') → 간 */
export function withJong(ch, jongLetter) {
  const parts = decompose(ch);
  if (!parts) return ch;
  const index = JONG.indexOf(jongLetter);
  if (index < 0) return ch;
  return compose(parts.cho, parts.jung, index);
}

/** 문자열의 마지막 음절에 받침이 있는지 확인한다. */
export function endsWithJong(word) {
  if (!word) return false;
  return hasJong(word[word.length - 1]);
}
