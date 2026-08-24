// 구어체(말투) 문장을 문어체(-다체) 문장으로 바꾸는 규칙 기반 변환기.
// 원칙: 확신이 없으면 그대로 둔다. 어색한 문장을 새로 만드는 것보다 낫다.

import { endsWithJong, getJong, stripJong, withJong } from './hangul.js';

/** 혼자 쓰이면 군말인 표현들. 문장 중간에서 통째로 지운다. */
const FILLERS = [
  '어', '음', '아', '엄', '에', '으', '뭐', '자', '이제', '인제', '막',
  '그', '저기', '뭐냐', '뭐랄까', '아니', '어우', '어어', '음음', '아아',
  '그쵸', '그죠', '있잖아요', '있잖아', '뭐지', '자자', '아이', '에이',
];

/** 구어 어휘 → 문어 어휘. 순서대로 적용한다. */
const LEXICON = [
  [/그니깐|그니까|그러니깐/g, '그러니까'],
  [/근데/g, '그런데'],
  [/그래갖고|그래가지고|그래서요/g, '그래서'],
  [/해갖고|해가지고/g, '해서'],
  [/이래갖고|이래가지고/g, '이래서'],
  [/왜냐면/g, '왜냐하면'],
  [/어쨌든|어쨌거나|암튼|아무튼요/g, '어쨌든'],
  [/이런 거|이런거/g, '이러한 것'],
  [/그런 거|그런거/g, '그러한 것'],
  [/저런 거|저런거/g, '저러한 것'],
  [/어떤 거|어떤거/g, '어떤 것'],
  [/이런 식으로/g, '이러한 방식으로'],
  [/이렇게 해서/g, '이와 같이'],
  [/뭔가/g, '무언가'],
  [/뭘/g, '무엇을'],
  [/이게(?=\s|$)/g, '이것이'],
  [/그게(?=\s|$)/g, '그것이'],
  [/저게(?=\s|$)/g, '저것이'],
  [/이걸(?=\s|$)/g, '이것을'],
  [/그걸(?=\s|$)/g, '그것을'],
  [/이거/g, '이것'],
  [/그거/g, '그것'],
  [/저거/g, '저것'],
  [/여기서/g, '여기에서'],
  [/거기서/g, '거기에서'],
  [/얘기/g, '이야기'],
  [/되게|엄청|겁나|무지|되게나/g, '매우'],
  [/굉장히/g, '매우'],
  [/한번/g, '한 번'],
  [/좀 더/g, '조금 더'],
  [/그담에|그다음에/g, '그다음에'],
  [/맞습니다만/g, '맞지만'],
  [/걔네|걔들/g, '그들'],
  [/애들/g, '아이들'],
  [/많이들/g, '대체로'],
  [/사실은/g, '사실'],
  [/솔직히 말하면|솔직히 말해서/g, '엄밀히 말하면'],
];

/** 더 강한 정리(strict 모드)에서만 적용하는 치환. */
const STRICT_LEXICON = [
  [/제가/g, '필자는'],
  [/저는/g, '필자는'],
  [/저희(가|는|를|의)?/g, '필자'],
  [/내가/g, '필자는'],
  [/진짜|정말|너무|참|아주/g, '매우'],
  [/좀/g, '다소'],
  [/약간/g, '다소'],
  [/조금씩/g, '점차'],
  [/되게요/g, '매우'],
];

/** '-하다'로 끝나지만 동사가 아닌(형용사) 어간들. '한다'가 아니라 '하다'로 끝난다. */
const HA_ADJECTIVES = new Set([
  '필요하', '중요하', '가능하', '불가능하', '간단하', '단순하', '복잡하', '다양하',
  '비슷하', '동일하', '유사하', '확실하', '분명하', '명확하', '정확하', '적절하',
  '충분하', '부족하', '유명하', '특별하', '완벽하', '대단하', '훌륭하', '심하',
  '강하', '약하', '편하', '불편하', '안전하', '위험하', '깨끗하', '조용하',
  '이상하', '신기하', '친절하', '솔직하', '행복하', '미안하', '죄송하', '감사하',
  '흔하', '드물하', '착하', '독특하', '거대하', '거창하', '무難하', '자연스럽하',
  '어색하', '적당하', '평범하', '유리하', '불리하', '유효하', '무의미하', '의미하',
  '풍부하', '섬세하', '탁월하', '치밀하', '뚜렷하', '엄격하', '방대하', '저렴하',
]);

/** 모음으로 끝나는 형용사 어간들. '-ㅂ니다'가 붙어도 '-ㄴ다'가 아니라 '-다'로 끝난다. */
const VOWEL_ADJECTIVES = [
  '빠르', '느리', '다르', '이르', '바르', '고르', '흐리', '가파르', '배부르',
  '크', '예쁘', '바쁘', '아프', '슬프', '기쁘', '나쁘', '고프', '쓰리',
];

/** 어절 끝이 모음 형용사 어간인지 확인한다. */
function isVowelAdjective(stem) {
  const word = stem.split(/\s+/).pop();
  return VOWEL_ADJECTIVES.some((adjective) => word === adjective || word.endsWith(adjective));
}

/** '-하다' 형용사인지 어절 단위로 확인한다. (예: '비용이 저렴하' → true) */
function isHaAdjective(stem) {
  const word = stem.split(/\s+/).pop();
  for (const adjective of HA_ADJECTIVES) {
    if (word === adjective || word.endsWith(adjective)) return true;
  }
  return false;
}

/** 어간 하나를 평서형 '-다체'로 만든다. */
export function toPlain(stem) {
  if (!stem) return stem;
  const last = stem[stem.length - 1];
  const head = stem.slice(0, -1);

  // 받침이 있으면 대개 그대로 '-다'를 붙이면 된다. (했 → 했다, 있 → 있다, 좋 → 좋다)
  if (getJong(last)) return stem + '다';

  if (isVowelAdjective(stem)) return stem + '다';   // 빠르 → 빠르다
  if (last === '하') {
    if (isHaAdjective(stem)) return stem + '다';
    return head + '한다';
  }
  if (last === '되') return head + '된다';
  if (last === '이') return stem + '다';        // 이 → 이다
  if (last === '아니') return stem + '다';

  const IRREGULAR = {
    가: '간다', 오: '온다', 보: '본다', 주: '준다', 사: '산다', 자: '잔다',
    서: '선다', 나: '난다', 지: '진다', 치: '친다', 타: '탄다', 파: '판다',
    기: '긴다', 리: '린다',
    두: '둔다', 배우: '배운다', 만나: '만난다', 다니: '다닌다', 마시: '마신다',
    기다리: '기다린다', 시작하: '시작한다', 나오: '나온다', 들어가: '들어간다',
  };
  if (IRREGULAR[stem]) return IRREGULAR[stem];
  if (IRREGULAR[last]) return head + IRREGULAR[last];

  // 나머지는 형용사/'으' 어간일 가능성이 높다. (예쁘 → 예쁘다)
  return stem + '다';
}

/** '갑니다' 같은 'ㅂ니다' 꼴을 평서형으로 바꾼다. */
function convertBnida(core, tail) {
  const bChar = core[core.length - 1];
  if (getJong(bChar) !== 'ㅂ') return null;
  const base = core.slice(0, -1) + stripJong(bChar);

  if (base.endsWith('이')) return base + (tail === '까' ? 'ㄴ가' : '다');   // 입니다 → 이다
  if (base.endsWith('아니')) return base + '다';

  if (isVowelAdjective(base)) return base + '다';                            // 빠릅니다 → 빠르다
  const last = base[base.length - 1];
  if (tail === '까') return base + '는가';                                   // 합니까 → 하는가
  return base.slice(0, -1) + withJong(last, 'ㄴ') + '다';                    // 합니다 → 한다
}

/** 문장 끝 어미를 문어체로 바꾼다. 바꾸지 못하면 null을 돌려준다. */
function convertEnding(core) {
  // 1) 굳어진 표현부터 처리한다.
  const PHRASES = [
    [/(으로|것으로)?\s*보여(요|집니다)$/, '으로 보인다'],
    [/것\s*같습니다$|것\s*같아요$|것\s*같아$/, '것으로 보인다'],
    [/[것거]\s*(예요|에요|입니다|이에요)$/, ' 것이다'],
    [/\s*(거예요|거에요|거야|겁니다|건데요)$/, ' 것이다'],
    [/해야\s*(돼요|됩니다|해요|합니다|된다)$/, '해야 한다'],
    [/할\s*수\s*(있어요|있습니다)$/, '할 수 있다'],
    [/할\s*수\s*(없어요|없습니다)$/, '할 수 없다'],
    [/있는\s*(거죠|거예요|겁니다)$/, '는 것이다'],
    [/(그렇죠|그렇습니다|그래요|그렇네요)$/, '그렇다'],
    [/(맞아요|맞습니다|맞죠)$/, '맞다'],
    [/(감사합니다|고맙습니다)$/, '감사하다'],
  ];
  for (const [pattern, replacement] of PHRASES) {
    if (pattern.test(core)) return core.replace(pattern, replacement);
  }

  // 2) 어미 표: [어미 정규식, 처리 방식]
  //    'plain'은 어간을 toPlain()에 넘기고, 문자열은 그대로 치환한다.
  const RULES = [
    [/습니다$/, 'plain-strip'],       // 있습니다 → 있다
    [/습니까$/, (stem) => stem + '는가'],
    [/[ㅂ]?니다$/, 'bnida'],
    [/니까$/, 'bnida-q'],
    [/이었어요$|이었습니다$/, (stem) => stem + '이었다'],
    [/였어요$|였습니다$/, (stem) => stem + '였다'],
    [/이에요$|이었죠$/, (stem) => stem + '이다'],
    [/예요$|에요$/, (stem) => stem + '다'],
    [/더라고요$|더라구요$|더라고$/, (stem) => stem + '더라'],
    [/거든요$|거든$/, 'plain-strip'],
    [/잖아요$|잖아$/, 'plain-strip'],
    [/네요$|군요$|는군요$|구나$/, 'plain-strip'],
    [/지요$|죠$/, 'plain-strip'],
    [/[았었]어요$/, (stem, matched) => stem + matched[0] + '다'],
    [/[아어여]요$/, 'vowel-yo'],
    [/해요$/, (stem) => toPlain(stem + '하')],
    [/[돼봐와줘써켜쒀]요$/, 'fixed-yo'],
    [/게요$|ㄹ게$/, 'lgeyo'],
    [/나요$/, (stem) => stem + '는가'],
    [/까요$/, (stem) => stem + '까'],
    [/[는은]데요$/, (stem, matched) => stem + matched.replace(/요$/, '')],
    [/(고요|구요)$/, (stem) => stem + '고'],
    [/시죠$|시지요$/, 'plain-strip'],
  ];

  for (const [pattern, handler] of RULES) {
    const match = core.match(pattern);
    if (!match) continue;
    const matched = match[0];
    const stem = core.slice(0, core.length - matched.length);
    if (!stem) continue;

    if (handler === 'plain-strip') return toPlain(stem);
    if (handler === 'bnida') return convertBnida(core.slice(0, core.length - 2), '다');
    if (handler === 'bnida-q') return convertBnida(core.slice(0, core.length - 2), '까');
    if (handler === 'vowel-yo') {
      // 받침이 있는 어간 뒤의 '-아요/어요'는 '-다'로 끝맺는다. (좋아요 → 좋다)
      const withoutYo = core.slice(0, -1);            // 좋아요 → 좋아
      const stemBeforeVowel = withoutYo.slice(0, -1); // 좋
      if (!stemBeforeVowel) return null;
      if (getJong(stemBeforeVowel[stemBeforeVowel.length - 1])) return stemBeforeVowel + '다';
      return toPlain(withoutYo);
    }
    if (handler === 'fixed-yo') {
      const FIXED = { 돼: '된다', 봐: '본다', 와: '온다', 줘: '준다', 써: '쓴다', 켜: '켠다', 쒀: '쑨다' };
      const key = matched[0];
      return FIXED[key] ? stem + FIXED[key] : null;
    }
    if (handler === 'lgeyo') {
      // 해볼게요 → 해보겠다 (받침 ㄹ을 떼고 '-겠다'를 붙인다)
      const base = core.slice(0, core.length - matched.length);
      if (!base) return null;
      const last = base[base.length - 1];
      if (getJong(last) !== 'ㄹ') return null;
      return base.slice(0, -1) + stripJong(last) + '겠다';
    }
    if (typeof handler === 'function') return handler(stem, matched);
    return stem + handler;
  }
  return null;
}

/** 어휘 치환으로 받침이 바뀌면 조사도 함께 맞춰 준다. (것를 → 것을) */
export function fixParticles(text) {
  return text
    .replace(/것를/g, '것을')
    .replace(/것가/g, '것이')
    .replace(/것는/g, '것은')
    .replace(/것로/g, '것으로')
    .replace(/것라/g, '것이라')
    .replace(/것와/g, '것과')
    .replace(/([것들])(이가|은는)/g, (m, head, particle) => head + particle[0]);
}

/** 문장 하나를 문어체로 바꾼다. */
export function formalizeSentence(sentence, options = {}) {
  const { strict = false, dropFillers = true, convertEndings = true } = options;
  let text = sentence.trim();
  if (!text) return '';

  if (dropFillers) {
    for (const filler of FILLERS) {
      text = text.replace(new RegExp(`(^|\\s)${filler}(?=\\s|,|$)`, 'g'), '$1');
    }
    text = text.replace(/\s{2,}/g, ' ').trim();
  }

  for (const [pattern, replacement] of LEXICON) text = text.replace(pattern, replacement);
  if (strict) {
    for (const [pattern, replacement] of STRICT_LEXICON) text = text.replace(pattern, replacement);
  }

  // 끝의 문장부호를 떼어 두고 어미만 손본다.
  const punctuation = (text.match(/[.?!…]+$/) || [''])[0];
  let core = text.slice(0, text.length - punctuation.length).trim();
  if (!core) return '';

  if (convertEndings) {
    const converted = convertEnding(core);
    if (converted) core = converted;
  }

  core = fixParticles(core).replace(/\s{2,}/g, ' ').trim();
  if (!core) return '';

  if (punctuation) return core + (punctuation.startsWith('.') ? '.' : punctuation);
  if (/[다까가나라야요]$/.test(core) === false && /[?!]$/.test(core)) return core;
  return core + '.';
}

export function formalizeAll(sentences, options = {}) {
  return sentences.map((item) =>
    typeof item === 'string'
      ? formalizeSentence(item, options)
      : { ...item, text: formalizeSentence(item.text, options) }
  ).filter((item) => (typeof item === 'string' ? item : item.text));
}
