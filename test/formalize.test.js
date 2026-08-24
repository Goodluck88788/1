import assert from 'node:assert/strict';
import test from 'node:test';

import { formalizeSentence, toPlain } from '../src/formalize.js';

test('종결어미를 -다체로 바꾼다', () => {
  const cases = [
    ['오늘은 리액트를 알아보겠습니다', '오늘은 리액트를 알아보겠다.'],
    ['데이터를 저장합니다', '데이터를 저장한다.'],
    ['성능이 향상됩니다', '성능이 향상된다.'],
    ['결과가 좋았습니다', '결과가 좋았다.'],
    ['이건 파이썬이에요', '이건 파이썬이다.'],
    ['비용이 저렴하죠', '비용이 저렴하다.'],
    ['이 기능은 꼭 필요해요', '이 기능은 꼭 필요하다.'],
    ['그냥 쓰면 돼요', '그냥 쓰면 된다.'],
    ['작동하지 않았거든요', '작동하지 않았다.'],
    ['속도가 정말 좋아요', '속도가 정말 좋다.'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(formalizeSentence(input), expected, `${input} 변환 결과`);
  }
});

test('군말과 구어 어휘를 정리한다', () => {
  assert.equal(formalizeSentence('어 그니까 이거를 봤어요'), '그러니까 이것을 봤다.');
  assert.equal(formalizeSentence('근데 되게 빠릅니다'), '그런데 매우 빠르다.');
  assert.equal(formalizeSentence('음 뭐 이런 거를 씁니다'), '이러한 것을 쓴다.');
});

test('strict 모드는 1인칭과 강조어까지 바꾼다', () => {
  const result = formalizeSentence('제가 진짜 좋아합니다', { strict: true });
  assert.equal(result, '필자는 매우 좋아한다.');
});

test('물음표 문장은 의문형을 유지한다', () => {
  assert.equal(formalizeSentence('이게 왜 문제일까요?'), '이것이 왜 문제일까?');
});

test('옵션을 끄면 원문을 유지한다', () => {
  const result = formalizeSentence('어 이거 좋습니다', { dropFillers: false, convertEndings: false });
  assert.equal(result, '어 이것 좋습니다.');
});

test('toPlain은 형용사와 동사를 구분한다', () => {
  assert.equal(toPlain('시작하'), '시작한다');
  assert.equal(toPlain('필요하'), '필요하다');
  assert.equal(toPlain('있'), '있다');
  assert.equal(toPlain('가'), '간다');
});

test('바꿀 수 없는 문장은 손대지 않는다', () => {
  assert.equal(formalizeSentence('속도가 빨라요'), '속도가 빨라요.');
});
