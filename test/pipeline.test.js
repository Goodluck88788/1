import assert from 'node:assert/strict';
import test from 'node:test';

import { FramePipeline } from '../public/clean/lib/pipeline.js';

const WIDTH = 96;
const HEIGHT = 72;
const FRAMES = 12;
const PAN = 4; // 프레임마다 배경이 왼쪽으로 4px 흐른다

/** 흘러가는 배경 위에 늘 같은 자리에 얹힌 흰 상자(로고 같은 것). */
function scene(index, { withLogo = true } = {}) {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const offset = index * PAN;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 4;
      const sx = x + offset;
      const value = Math.round(Math.sin(sx * 0.13) * 50 + Math.cos(y * 0.19) * 35 + 130);
      rgba[i] = value;
      rgba[i + 1] = 255 - value;
      rgba[i + 2] = (value * 2 + y) & 0xff;
      rgba[i + 3] = 255;
    }
  }
  if (withLogo) {
    for (let y = 24; y < 32; y++) {
      for (let x = 40; x < 48; x++) {
        const i = (y * WIDTH + x) * 4;
        rgba[i] = 255;
        rgba[i + 1] = 255;
        rgba[i + 2] = 255;
      }
    }
  }
  return rgba;
}

function makePipeline(options) {
  return new FramePipeline({ width: WIDTH, height: HEIGHT, options });
}

function runAll(pipeline, { withLogo = true } = {}) {
  const outputs = [];
  for (let index = 0; index < FRAMES; index++) {
    outputs.push(...pipeline.push(index, scene(index, { withLogo })));
  }
  outputs.push(...pipeline.flush());
  return outputs;
}

test('넣은 순서 그대로, 빠짐없이 한 번씩 내보낸다', () => {
  for (const window of [0, 1, 3, 6]) {
    const pipeline = makePipeline({
      mode: 'manual',
      window,
      rects: [{ x: 40 / WIDTH, y: 24 / HEIGHT, w: 8 / WIDTH, h: 8 / HEIGHT }],
    });
    const outputs = runAll(pipeline);
    assert.deepEqual(
      outputs.map((out) => out.index),
      Array.from({ length: FRAMES }, (_, i) => i),
      `앞뒤 참고 ±${window}일 때 순서가 어긋났다`
    );
    assert.equal(pipeline.stats.frames, FRAMES);
  }
});

test('들고 있는 프레임 수가 창 크기를 넘지 않는다', () => {
  const pipeline = makePipeline({ mode: 'manual', window: 2, rects: [{ x: 0.4, y: 0.3, w: 0.1, h: 0.1 }] });
  let peak = 0;
  for (let index = 0; index < FRAMES; index++) {
    pipeline.push(index, scene(index));
    peak = Math.max(peak, pipeline.ring.length);
  }
  assert.ok(peak <= 5, `메모리에 남는 프레임이 너무 많다: ${peak}`);
});

test('흐르는 배경 위의 고정 로고를 앞뒤 프레임으로 되살린다', () => {
  const pipeline = makePipeline({
    mode: 'manual',
    window: 2,
    searchRadius: 10,
    rects: [{ x: 40 / WIDTH, y: 24 / HEIGHT, w: 8 / WIDTH, h: 8 / HEIGHT }],
  });
  const outputs = runAll(pipeline);

  // 앞뒤가 모두 있는 가운데 프레임들만 확인한다.
  for (const out of outputs.slice(3, FRAMES - 3)) {
    const truth = scene(out.index, { withLogo: false });
    let worst = 0;
    for (let y = 24; y < 32; y++) {
      for (let x = 40; x < 48; x++) {
        const i = (y * WIDTH + x) * 4;
        for (let channel = 0; channel < 3; channel++) {
          worst = Math.max(worst, Math.abs(out.frame[i + channel] - truth[i + channel]));
        }
      }
    }
    assert.equal(worst, 0, `${out.index}번 프레임이 원본과 달라졌다: 오차 ${worst}`);
    assert.ok(out.temporalPixels > 0, `${out.index}번 프레임은 앞뒤 프레임을 참고해야 한다`);
  }
});

test('지운 자리 밖은 손대지 않는다', () => {
  const pipeline = makePipeline({
    mode: 'manual',
    window: 2,
    rects: [{ x: 40 / WIDTH, y: 24 / HEIGHT, w: 8 / WIDTH, h: 8 / HEIGHT }],
  });
  const outputs = runAll(pipeline);
  const out = outputs[5];
  const source = scene(out.index);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      if (x >= 40 && x < 48 && y >= 24 && y < 32) continue;
      const i = (y * WIDTH + x) * 4;
      assert.equal(out.frame[i], source[i], `${x},${y} 픽셀이 바뀌었다`);
    }
  }
});

test('지울 것이 없으면 화면을 그대로 돌려준다', () => {
  const pipeline = makePipeline({ mode: 'auto', window: 1, sensitivity: 0.5 });
  const outputs = runAll(pipeline, { withLogo: false });
  assert.equal(outputs.length, FRAMES);
  assert.equal(pipeline.stats.maskedPixels, 0);
  assert.deepEqual(outputs[4].frame, scene(4, { withLogo: false }));
});

test('미리보기는 앞뒤 프레임 없이 한 장만 처리한다', () => {
  const pipeline = makePipeline({
    mode: 'manual',
    window: 3,
    rects: [{ x: 40 / WIDTH, y: 24 / HEIGHT, w: 8 / WIDTH, h: 8 / HEIGHT }],
  });
  const result = pipeline.preview(scene(0));
  assert.equal(result.maskedPixels, 64);
  const middle = (28 * WIDTH + 44) * 4;
  assert.ok(result.frame[middle] !== 255, '흰 상자가 남아 있으면 안 된다');
  assert.equal(pipeline.ring.length, 0, '미리보기는 링에 쌓이지 않는다');
});
