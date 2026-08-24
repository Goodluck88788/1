import assert from 'node:assert/strict';
import test from 'node:test';

import { estimateShift, spatialInpaint, temporalFill } from '../public/clean/lib/inpaint.js';

const WIDTH = 64;
const HEIGHT = 48;

/** 자리마다 값이 다른 배경(복원이 제자리를 찾았는지 확인하기 위함) */
function background(shift = 0) {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 4;
      rgba[i] = (x * 3 + shift) & 0xff;
      rgba[i + 1] = (y * 5 + shift) & 0xff;
      rgba[i + 2] = ((x + y) * 2 + shift) & 0xff;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

function boxMask(x0, y0, x1, y1) {
  const mask = new Uint8Array(WIDTH * HEIGHT);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) mask[y * WIDTH + x] = 1;
  return mask;
}

function paint(rgba, mask, value) {
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const i = p << 2;
    rgba[i] = value;
    rgba[i + 1] = value;
    rgba[i + 2] = value;
  }
}

test('앞뒤 프레임이 멀쩡하면 배경을 그대로 되살린다', () => {
  const truth = background();
  const frame = background();
  const mask = boxMask(20, 20, 30, 26);
  paint(frame, mask, 255); // 여기에 자막이 얹혀 있다고 본다

  const clean = new Uint8Array(WIDTH * HEIGHT);
  const neighbors = [
    { frame: background(), mask: clean },
    { frame: background(), mask: clean },
    { frame: background(), mask: clean },
  ];

  const { filled, remaining } = temporalFill({ frame, mask, neighbors, width: WIDTH, height: HEIGHT });
  assert.equal(filled, 11 * 7);

  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    assert.equal(remaining[p], 0, '시간축에서 채웠으면 남은 자리로 표시되면 안 된다');
    const i = p << 2;
    assert.equal(frame[i], truth[i]);
    assert.equal(frame[i + 1], truth[i + 1]);
    assert.equal(frame[i + 2], truth[i + 2]);
  }
});

test('앞뒤 프레임에서도 같은 자리가 가려져 있으면 남겨 둔다', () => {
  const frame = background();
  const mask = boxMask(20, 20, 30, 26);
  paint(frame, mask, 255);

  const neighbors = [
    { frame: background(), mask },
    { frame: background(), mask },
  ];
  const { filled, remaining } = temporalFill({ frame, mask, neighbors, width: WIDTH, height: HEIGHT });
  assert.equal(filled, 0);
  let left = 0;
  for (const value of remaining) if (value) left++;
  assert.equal(left, 11 * 7);
});

test('장면이 바뀐 프레임은 참고하지 않는다', () => {
  const frame = background();
  const mask = boxMask(20, 20, 30, 26);
  paint(frame, mask, 255);

  const clean = new Uint8Array(WIDTH * HEIGHT);
  const neighbors = [
    { frame: background(90), mask: clean },
    { frame: background(90), mask: clean },
  ];
  const { filled } = temporalFill({ frame, mask, neighbors, width: WIDTH, height: HEIGHT, motionTolerance: 10 });
  assert.equal(filled, 0, '밝기가 확 달라진 프레임은 걸러야 한다');
});

test('공간 보간은 주변 색과 이어지게 채운다', () => {
  const truth = background();
  const rgba = background();
  const mask = boxMask(24, 18, 33, 24);
  paint(rgba, mask, 0);

  spatialInpaint({ rgba, mask, width: WIDTH, height: HEIGHT, iterations: 60 });

  let worst = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const i = p << 2;
    for (let channel = 0; channel < 3; channel++) {
      worst = Math.max(worst, Math.abs(rgba[i + channel] - truth[i + channel]));
    }
  }
  // 완만한 배경이므로 원본과 거의 같은 값이 나와야 한다.
  assert.ok(worst <= 6, `보간 오차가 너무 크다: ${worst}`);
});

test('공간 보간은 마스크 밖 화면을 건드리지 않는다', () => {
  const rgba = background();
  const before = rgba.slice();
  const mask = boxMask(10, 10, 14, 14);
  spatialInpaint({ rgba, mask, width: WIDTH, height: HEIGHT, iterations: 10 });

  for (let p = 0; p < mask.length; p++) {
    if (mask[p]) continue;
    const i = p << 2;
    assert.equal(rgba[i], before[i]);
    assert.equal(rgba[i + 1], before[i + 1]);
    assert.equal(rgba[i + 2], before[i + 2]);
  }
});

/** 가로로 흘러가는 무늬. offset만큼 밀린 같은 장면을 만든다. */
function panningScene(offset) {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 4;
      const sx = x + offset;
      const value = Math.round(Math.sin(sx * 0.2) * 45 + Math.cos(y * 0.17) * 40 + 128);
      rgba[i] = value;
      rgba[i + 1] = 255 - value;
      rgba[i + 2] = (value + y) & 0xff;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

test('estimateShift는 프레임 사이 화면 이동을 찾아낸다', () => {
  const frame = panningScene(0);
  const mask = new Uint8Array(WIDTH * HEIGHT);
  const neighbor = { frame: panningScene(12), mask };
  const shift = estimateShift({
    frame,
    mask,
    neighbor,
    area: { x0: 18, y0: 16, x1: 34, y1: 30 },
    width: WIDTH,
    height: HEIGHT,
    radius: 14,
  });
  assert.ok(shift, '이동량을 찾아야 한다');
  assert.equal(shift.dx, -12);
  assert.equal(shift.dy, 0);
});

test('고정 로고도 배경이 흐르면 앞뒤 프레임에서 되살린다', () => {
  const truth = panningScene(0);
  const frame = panningScene(0);
  const mask = boxMask(20, 18, 29, 26); // 매 프레임 같은 자리를 가리는 로고
  paint(frame, mask, 255);

  const neighbors = [
    { frame: panningScene(12), mask },
    { frame: panningScene(-12), mask },
  ];
  const { filled } = temporalFill({
    frame,
    mask,
    neighbors,
    width: WIDTH,
    height: HEIGHT,
    searchRadius: 14,
    motionTolerance: 12,
  });
  assert.equal(filled, 10 * 9, '가려진 자리를 모두 채워야 한다');

  let worst = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const i = p << 2;
    for (let channel = 0; channel < 3; channel++) {
      worst = Math.max(worst, Math.abs(frame[i + channel] - truth[i + channel]));
    }
  }
  assert.ok(worst <= 2, `원본과 거의 같아야 한다: 오차 ${worst}`);
});

test('이동을 찾지 않으면 같은 자리가 가려진 프레임은 도움이 되지 않는다', () => {
  const frame = panningScene(0);
  const mask = boxMask(20, 18, 29, 26);
  paint(frame, mask, 255);
  const neighbors = [
    { frame: panningScene(12), mask },
    { frame: panningScene(-12), mask },
  ];
  const { filled } = temporalFill({ frame, mask, neighbors, width: WIDTH, height: HEIGHT, searchRadius: 0 });
  assert.equal(filled, 0);
});
