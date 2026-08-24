import assert from 'node:assert/strict';
import test from 'node:test';

import { fitSize, snapFps } from '../public/clean/lib/frames.js';
import { suggestBitrate } from '../public/clean/lib/encode.js';

test('snapFps는 흔한 프레임 수로 맞춰 준다', () => {
  assert.equal(snapFps(29.9701), 29.97);
  assert.equal(snapFps(30.0004), 30);
  assert.equal(snapFps(23.98), 23.976);
  assert.equal(snapFps(59.94), 59.94);
});

test('snapFps는 동떨어진 값은 그대로 둔다', () => {
  assert.equal(snapFps(15), 15);
  assert.equal(snapFps(0), 30);
  assert.equal(snapFps(NaN), 30);
});

test('fitSize는 긴 변을 맞추고 짝수로 정리한다', () => {
  assert.deepEqual(fitSize(1920, 1080, 1280), { width: 1280, height: 720 });
  assert.deepEqual(fitSize(1080, 1920, 1280), { width: 720, height: 1280 });
  assert.deepEqual(fitSize(640, 360, 0), { width: 640, height: 360 });
  assert.deepEqual(fitSize(640, 360, 1920), { width: 640, height: 360 }, '원본보다 키우지 않는다');

  const odd = fitSize(1001, 563, 0);
  assert.equal(odd.width % 2, 0);
  assert.equal(odd.height % 2, 0);
});

test('suggestBitrate는 화면이 클수록 높고 한계 안에 머문다', () => {
  const small = suggestBitrate(640, 360, 30);
  const large = suggestBitrate(1920, 1080, 30);
  assert.ok(large > small);
  assert.ok(small >= 800_000);
  assert.ok(suggestBitrate(7680, 4320, 60) <= 40_000_000);
  assert.ok(suggestBitrate(1920, 1080, 30, 1.6) > large);
});
