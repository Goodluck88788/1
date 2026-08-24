import assert from 'node:assert/strict';
import test from 'node:test';

import { TextDetector, labelBoxes, maskBoxes, regionMaskFromRects, rgbaToLuma } from '../public/clean/lib/mask.js';

const WIDTH = 192;
const HEIGHT = 128;

/** 가로로 완만하게 밝아지는 배경. 글자가 아니므로 검출되면 안 된다. */
function gradientFrame() {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 4;
      const value = 40 + Math.round((x / WIDTH) * 120);
      rgba[i] = value;
      rgba[i + 1] = value;
      rgba[i + 2] = value + 10;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

/** 자막처럼 획이 가는 흰 글자 줄을 그린다. */
function drawTextLine(rgba, { top = 96, height = 16, from = 40, to = 150 } = {}) {
  for (let x = from; x < to; x += 8) {
    for (let dx = 0; dx < 3; dx++) {
      for (let y = top; y < top + height; y++) {
        const i = (y * WIDTH + x + dx) * 4;
        rgba[i] = 255;
        rgba[i + 1] = 255;
        rgba[i + 2] = 255;
      }
    }
    const middle = top + (height >> 1);
    for (let dx = 0; dx < 6; dx++) {
      const i = (middle * WIDTH + x + dx) * 4;
      rgba[i] = 255;
      rgba[i + 1] = 255;
      rgba[i + 2] = 255;
    }
  }
  return rgba;
}

function countMask(mask) {
  let count = 0;
  for (const value of mask) if (value) count++;
  return count;
}

test('rgbaToLuma는 밝기를 8비트로 바꾼다', () => {
  const rgba = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
  const luma = rgbaToLuma(rgba);
  assert.equal(luma.length, 2);
  assert.ok(luma[0] > 245);
  assert.equal(luma[1], 0);
});

test('배경만 있는 화면에서는 글자를 찾지 않는다', () => {
  const detector = new TextDetector({ width: WIDTH, height: HEIGHT, strokeRadius: 3 });
  const { mask, boxes } = detector.detect(gradientFrame());
  assert.equal(boxes.length, 0);
  assert.equal(countMask(mask), 0);
});

test('자막처럼 생긴 글자 줄을 찾아낸다', () => {
  const detector = new TextDetector({ width: WIDTH, height: HEIGHT, strokeRadius: 3 });
  const frame = drawTextLine(gradientFrame());
  const { mask, boxes } = detector.detect(frame);

  assert.ok(boxes.length >= 1, '글자 상자를 하나 이상 찾아야 한다');
  const box = boxes.reduce((big, next) => (next.width * next.height > big.width * big.height ? next : big));
  assert.ok(box.y0 >= 80 && box.y1 <= 127, `글자 줄 위치가 어긋났다: ${box.y0}~${box.y1}`);
  assert.ok(box.width > 80, `글자 줄이 가로로 이어져야 한다: ${box.width}`);

  // 글자 획은 거의 다 마스크에 들어가야 한다.
  let strokePixels = 0;
  let covered = 0;
  for (let p = 0; p < WIDTH * HEIGHT; p++) {
    if (frame[p * 4] !== 255 || frame[p * 4 + 1] !== 255) continue;
    strokePixels++;
    if (mask[p]) covered++;
  }
  assert.ok(covered / strokePixels > 0.9, `글자 획 대부분을 덮어야 한다 (${covered}/${strokePixels})`);
  assert.ok(countMask(mask) < WIDTH * HEIGHT * 0.2, '화면 전체를 지우면 안 된다');
});

test('지정 영역 밖은 건드리지 않는다', () => {
  const detector = new TextDetector({ width: WIDTH, height: HEIGHT, strokeRadius: 3 });
  const frame = drawTextLine(gradientFrame());
  const region = regionMaskFromRects([{ x: 0, y: 0, w: 1, h: 0.5 }], WIDTH, HEIGHT);
  const { mask } = detector.detect(frame, region);
  for (let y = HEIGHT / 2; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) assert.equal(mask[y * WIDTH + x], 0);
  }
});

test('labelBoxes는 떨어진 덩어리를 따로 센다', () => {
  const cols = 6;
  const rows = 4;
  const cells = new Uint8Array(cols * rows);
  cells[0] = 1;
  cells[1] = 1;
  cells[rows * cols - 1] = 1;
  const boxes = labelBoxes(cells, cols, rows);
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0].cells, 2);
});

test('maskBoxes는 마스크를 감싸는 상자를 만든다', () => {
  const mask = new Uint8Array(WIDTH * HEIGHT);
  for (let y = 30; y < 40; y++) for (let x = 50; x < 70; x++) mask[y * WIDTH + x] = 1;
  const boxes = maskBoxes(mask, WIDTH, HEIGHT, 16, 2);
  assert.equal(boxes.length, 1);
  assert.ok(boxes[0].x0 <= 50 && boxes[0].x1 >= 69);
  assert.ok(boxes[0].y0 <= 30 && boxes[0].y1 >= 39);
});
