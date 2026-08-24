// 지운 글자 자리를 원래 배경으로 되돌리는 모듈.
//
// 1) 시간축 복원 — 자막은 몇 초마다 바뀌지만 그 뒤의 배경은 그대로다.
//    앞뒤 프레임 중 같은 자리가 가려지지 않은 프레임을 찾아 중앙값을 가져오면 "진짜 배경"이 나온다.
//    카메라가 움직인 프레임은 주변 밝기를 비교해 걸러낸다.
// 2) 공간 보간 — 시간축에서 못 채운 자리는 피라미드(push-pull)로 초기값을 만들고
//    자코비 확산을 돌려 테두리와 자연스럽게 이어 붙인다.
//
// 어느 쪽이든 마스크 안쪽 픽셀만 바꾼다. 지우기로 정한 자리 밖의 화면은 그대로 둔다.
//
// DOM을 쓰지 않으므로 워커와 node 테스트에서 그대로 돌아간다.

/**
 * 두 프레임 사이의 화면 이동량(dx, dy)을 정수 픽셀 단위로 찾는다.
 * 카메라가 움직이는 장면에서도 "같은 배경"을 짚어 내기 위한 대략적인 추정이다.
 * @returns {{dx:number, dy:number, score:number}|null} 배경이 아예 달라졌으면 null
 */
export function estimateShift({ frame, mask, neighbor, area, width, height, radius = 8, tolerance = 10 }) {
  const pad = 8;
  const x0 = Math.max(radius, area.x0 - pad);
  const y0 = Math.max(radius, area.y0 - pad);
  const x1 = Math.min(width - 1 - radius, area.x1 + pad);
  const y1 = Math.min(height - 1 - radius, area.y1 + pad);
  if (x1 <= x0 || y1 <= y0) return null;

  // 배경으로 쓸 수 있는(가려지지 않은) 점을 400개쯤 고른다.
  const step = Math.max(1, Math.round(Math.sqrt(((x1 - x0) * (y1 - y0)) / 400)));
  const points = [];
  for (let y = y0; y <= y1; y += step) {
    const row = y * width;
    for (let x = x0; x <= x1; x += step) {
      if (!mask[row + x]) points.push(row + x);
    }
  }
  if (points.length < 24) return null;

  const scoreOf = (dx, dy) => {
    const offset = dy * width + dx;
    let sum = 0;
    let count = 0;
    for (const p of points) {
      const q = p + offset;
      if (neighbor.mask[q]) continue;
      const i = p << 2;
      const j = q << 2;
      sum += Math.abs(frame[i] - neighbor.frame[j]) +
        Math.abs(frame[i + 1] - neighbor.frame[j + 1]) +
        Math.abs(frame[i + 2] - neighbor.frame[j + 2]);
      count++;
    }
    return count >= points.length / 2 ? sum / (count * 3) : Infinity;
  };

  let best = { dx: 0, dy: 0, score: scoreOf(0, 0) };
  if (radius > 0 && best.score > tolerance / 2) {
    // 성글게 훑어 대략의 위치를 잡고, 그 둘레만 한 칸씩 다시 본다.
    for (const coarse of [3, 1]) {
      const centerX = best.dx;
      const centerY = best.dy;
      const span = coarse === 3 ? radius : coarse * 2;
      for (let dy = centerY - span; dy <= centerY + span; dy += coarse) {
        if (Math.abs(dy) > radius) continue;
        for (let dx = centerX - span; dx <= centerX + span; dx += coarse) {
          if (Math.abs(dx) > radius) continue;
          const score = scoreOf(dx, dy);
          if (score < best.score) best = { dx, dy, score };
        }
      }
    }
  }
  return Number.isFinite(best.score) ? best : null;
}

/**
 * 앞뒤 프레임에서 가려지지 않은 값을 가져와 채운다.
 * @returns {{filled: number, remaining: Uint8Array}} remaining이 1인 곳은 공간 보간이 필요하다.
 */
export function temporalFill({
  frame,
  mask,
  neighbors = [],
  width,
  height,
  boxes = null,
  motionTolerance = 10,
  searchRadius = 8,
  minSamples = 2,
  remaining = null,
}) {
  const left = remaining || new Uint8Array(width * height);
  left.set(mask);
  if (!neighbors.length) return { filled: 0, remaining: left };

  const areas = boxes && boxes.length ? boxes : [{ x0: 0, y0: 0, x1: width - 1, y1: height - 1 }];
  const pickedFrames = new Array(neighbors.length);
  const pickedAt = new Int32Array(neighbors.length);
  const values = new Float64Array(neighbors.length);
  let filled = 0;

  for (const area of areas) {
    // 구역마다 믿을 만한 프레임과 그 프레임에서의 배경 위치를 먼저 정한다.
    const usable = [];
    for (const neighbor of neighbors) {
      const shift = estimateShift({
        frame,
        mask,
        neighbor,
        area,
        width,
        height,
        radius: searchRadius,
        tolerance: motionTolerance,
      });
      if (!shift || shift.score > motionTolerance) continue;
      usable.push({ neighbor, offset: shift.dy * width + shift.dx, dx: shift.dx, dy: shift.dy });
    }
    if (usable.length < minSamples) continue;

    for (let y = area.y0; y <= area.y1; y++) {
      const row = y * width;
      for (let x = area.x0; x <= area.x1; x++) {
        const p = row + x;
        if (!left[p]) continue;

        let count = 0;
        for (const item of usable) {
          const nx = x + item.dx;
          const ny = y + item.dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const q = p + item.offset;
          if (item.neighbor.mask[q]) continue;
          pickedFrames[count] = item.neighbor.frame;
          pickedAt[count] = q << 2;
          count++;
        }
        if (count < minSamples) continue;

        const i = p << 2;
        for (let channel = 0; channel < 3; channel++) {
          // 표본이 몇 개 안 되므로 삽입 정렬로 중앙값을 구한다.
          for (let k = 0; k < count; k++) {
            let at = k;
            const value = pickedFrames[k][pickedAt[k] + channel];
            while (at > 0 && values[at - 1] > value) {
              values[at] = values[at - 1];
              at--;
            }
            values[at] = value;
          }
          const mid = count >> 1;
          frame[i + channel] = count % 2
            ? values[mid]
            : Math.round((values[mid - 1] + values[mid]) / 2);
        }
        left[p] = 0;
        filled++;
      }
    }
  }
  return { filled, remaining: left };
}

/** 피라미드를 한 단계 줄인다(가려진 곳은 가중치 0). */
function pullLevel(color, weight, w, h) {
  const w2 = Math.max(1, w >> 1);
  const h2 = Math.max(1, h >> 1);
  const color2 = new Float32Array(w2 * h2 * 3);
  const weight2 = new Float32Array(w2 * h2);

  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      let sum = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < 2; dy++) {
        const sy = y * 2 + dy;
        if (sy >= h) continue;
        for (let dx = 0; dx < 2; dx++) {
          const sx = x * 2 + dx;
          if (sx >= w) continue;
          const p = sy * w + sx;
          const weightValue = weight[p];
          if (weightValue <= 0) continue;
          sum += weightValue;
          r += color[p * 3] * weightValue;
          g += color[p * 3 + 1] * weightValue;
          b += color[p * 3 + 2] * weightValue;
        }
      }
      const p2 = y * w2 + x;
      if (sum > 0) {
        color2[p2 * 3] = r / sum;
        color2[p2 * 3 + 1] = g / sum;
        color2[p2 * 3 + 2] = b / sum;
        weight2[p2] = Math.min(1, sum / 4);
      }
    }
  }
  return { color: color2, weight: weight2, width: w2, height: h2 };
}

/** 위 단계의 값으로 빈 곳을 메운다. */
function pushLevel(fine, coarse) {
  const { color, weight, width, height } = fine;
  for (let y = 0; y < height; y++) {
    const cy = Math.min(coarse.height - 1, y >> 1);
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const alpha = Math.min(1, weight[p]);
      if (alpha >= 1) continue;
      const cp = cy * coarse.width + Math.min(coarse.width - 1, x >> 1);
      for (let channel = 0; channel < 3; channel++) {
        color[p * 3 + channel] = color[p * 3 + channel] * alpha +
          coarse.color[cp * 3 + channel] * (1 - alpha);
      }
      weight[p] = Math.max(alpha, coarse.weight[cp]);
    }
  }
}

/**
 * 남은 자리를 주변 화면으로 채운다. 구역(box)마다 잘라서 처리하므로 화면이 커도 부담이 적다.
 * @param {Uint8ClampedArray|Uint8Array} rgba 직접 수정된다.
 */
export function spatialInpaint({ rgba, mask, width, height, boxes = null, iterations = 40, pad = 6 }) {
  const areas = boxes && boxes.length ? boxes : [{ x0: 0, y0: 0, x1: width - 1, y1: height - 1 }];
  let filled = 0;

  for (const area of areas) {
    const x0 = Math.max(0, area.x0 - pad);
    const y0 = Math.max(0, area.y0 - pad);
    const x1 = Math.min(width - 1, area.x1 + pad);
    const y1 = Math.min(height - 1, area.y1 + pad);
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (w < 2 || h < 2) continue;

    const size = w * h;
    const color = new Float32Array(size * 3);
    const weight = new Float32Array(size);
    const holes = [];

    for (let y = 0; y < h; y++) {
      const srcRow = (y0 + y) * width + x0;
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        const i = (srcRow + x) << 2;
        color[p * 3] = rgba[i];
        color[p * 3 + 1] = rgba[i + 1];
        color[p * 3 + 2] = rgba[i + 2];
        if (mask[srcRow + x]) holes.push(p);
        else weight[p] = 1;
      }
    }
    if (!holes.length) continue;

    // 피라미드로 거친 초기값을 만든다.
    const levels = [{ color, weight, width: w, height: h }];
    while (levels.at(-1).width > 2 && levels.at(-1).height > 2) {
      const top = levels.at(-1);
      levels.push(pullLevel(top.color, top.weight, top.width, top.height));
    }
    for (let level = levels.length - 2; level >= 0; level--) pushLevel(levels[level], levels[level + 1]);

    // 자코비 확산으로 테두리와 매끄럽게 잇는다.
    const next = new Float32Array(holes.length * 3);
    for (let step = 0; step < iterations; step++) {
      for (let k = 0; k < holes.length; k++) {
        const p = holes[k];
        const x = p % w;
        const y = (p - x) / w;
        const left = x > 0 ? p - 1 : p + 1;
        const right = x < w - 1 ? p + 1 : p - 1;
        const up = y > 0 ? p - w : p + w;
        const down = y < h - 1 ? p + w : p - w;
        for (let channel = 0; channel < 3; channel++) {
          next[k * 3 + channel] = (
            color[left * 3 + channel] + color[right * 3 + channel] +
            color[up * 3 + channel] + color[down * 3 + channel]
          ) / 4;
        }
      }
      for (let k = 0; k < holes.length; k++) {
        const p = holes[k];
        color[p * 3] = next[k * 3];
        color[p * 3 + 1] = next[k * 3 + 1];
        color[p * 3 + 2] = next[k * 3 + 2];
      }
    }

    for (const p of holes) {
      const x = p % w;
      const y = (p - x) / w;
      const i = ((y0 + y) * width + x0 + x) << 2;
      rgba[i] = Math.max(0, Math.min(255, Math.round(color[p * 3])));
      rgba[i + 1] = Math.max(0, Math.min(255, Math.round(color[p * 3 + 1])));
      rgba[i + 2] = Math.max(0, Math.min(255, Math.round(color[p * 3 + 2])));
      filled++;
    }
  }
  return filled;
}
