// 화면에서 "글자로 보이는 픽셀"을 찾아내는 계산 모듈.
//
// 자막·워터마크·효과 글씨는 배경과 달리 (1) 획이 가늘고 (2) 주변보다 훨씬 밝거나 어둡다.
// 그래서 밝기 영상에 열림/닫힘 연산을 걸어 얻은 top-hat / black-hat 응답이 크게 나온다.
// 그 응답을 임계값으로 자른 뒤, 글자 모양(가로로 이어지고 획이 성긴 덩어리)만 남긴다.
//
// DOM을 쓰지 않으므로 브라우저 워커와 node 테스트에서 그대로 돌아간다.

/** 8비트 밝기(BT.601)로 변환한다. */
export function rgbaToLuma(rgba, out) {
  const luma = out || new Uint8Array(rgba.length >> 2);
  for (let i = 0, p = 0; p < luma.length; i += 4, p++) {
    luma[p] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  }
  return luma;
}

// 한 줄씩 훑으면서 최대/최소를 구하는 슬라이딩 윈도(단조 덱). 반지름과 무관하게 O(픽셀 수).
function morph1d(src, dst, width, height, radius, horizontal, isMax) {
  const len = horizontal ? width : height;
  const lines = horizontal ? height : width;
  const step = horizontal ? 1 : width;
  const lineStep = horizontal ? width : 1;
  const deque = new Int32Array(len);

  for (let line = 0; line < lines; line++) {
    const base = line * lineStep;
    let head = 0;
    let tail = 0;
    let write = 0;

    for (let i = 0; i < len + radius; i++) {
      if (i < len) {
        const value = src[base + i * step];
        while (tail > head) {
          const prev = src[base + deque[tail - 1] * step];
          if (isMax ? prev <= value : prev >= value) tail--;
          else break;
        }
        deque[tail++] = i;
      }
      if (i >= radius) {
        while (deque[head] < write - radius) head++;
        dst[base + write * step] = src[base + deque[head] * step];
        write++;
      }
    }
  }
  return dst;
}

/** 최소값 필터(침식). scratch는 width*height 크기의 임시 버퍼. */
export function erode(src, dst, scratch, width, height, radius) {
  morph1d(src, scratch, width, height, radius, true, false);
  return morph1d(scratch, dst, width, height, radius, false, false);
}

/** 최대값 필터(팽창). */
export function dilate(src, dst, scratch, width, height, radius) {
  morph1d(src, scratch, width, height, radius, true, true);
  return morph1d(scratch, dst, width, height, radius, false, true);
}

/** 이진 마스크(0/1)를 radius만큼 넓힌다. 글자 테두리와 안티에일리어싱까지 덮기 위함. */
export function growMask(mask, dst, scratch, width, height, radius) {
  if (radius <= 0) {
    dst.set(mask);
    return dst;
  }
  return dilate(mask, dst, scratch, width, height, radius);
}

/**
 * 셀 격자 위에서 8방향 연결 요소를 찾아 상자 목록을 만든다.
 * 글자 하나하나가 아니라 "글자 줄"을 잡기 위해 격자 단위로 묶는다.
 */
export function labelBoxes(cells, cols, rows) {
  const seen = new Uint8Array(cells.length);
  const stack = new Int32Array(cells.length);
  const boxes = [];

  for (let start = 0; start < cells.length; start++) {
    if (!cells[start] || seen[start]) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;

    let minX = cols;
    let maxX = -1;
    let minY = rows;
    let maxY = -1;
    let count = 0;

    while (top > 0) {
      const at = stack[--top];
      const cx = at % cols;
      const cy = (at - cx) / cols;
      count++;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= cols) continue;
          const next = ny * cols + nx;
          if (cells[next] && !seen[next]) {
            seen[next] = 1;
            stack[top++] = next;
          }
        }
      }
    }
    boxes.push({ minX, minY, maxX, maxY, cells: count });
  }
  return boxes;
}

const DEFAULTS = {
  strokeRadius: 5,      // 글자 획 굵기의 절반(픽셀). 해상도에 맞춰 자동 계산한다.
  sensitivity: 0.5,     // 0(둔감) ~ 1(예민)
  grow: 3,              // 찾은 글자 픽셀을 넓히는 정도
  cellSize: 8,          // 묶음 격자 크기
  minHeight: 8,         // 글자 줄 최소 높이(픽셀)
  maxHeightRatio: 0.4,  // 화면 높이 대비 최대 글자 줄 높이
  minFill: 0.02,        // 상자 안에서 글자 픽셀이 차지하는 최소 비율
  maxFill: 0.8,         // 이보다 빽빽하면 글자가 아니라 물체로 본다
  maxAreaRatio: 0.55,   // 화면 절반 넘게 잡히면 오검출로 본다
};

/** 해상도에 맞는 기본 획 굵기(1080p에서 약 5px). */
export function suggestStrokeRadius(height) {
  return Math.max(2, Math.round(height / 200));
}

export class TextDetector {
  constructor(options = {}) {
    const config = { ...DEFAULTS, ...options };
    const { width, height } = config;
    if (!width || !height) throw new Error('TextDetector: width/height가 필요합니다.');

    this.config = config;
    this.width = width;
    this.height = height;
    const size = width * height;

    this.luma = new Uint8Array(size);
    this.a = new Uint8Array(size);
    this.b = new Uint8Array(size);
    this.scratch = new Uint8Array(size);
    this.response = new Uint8Array(size);
    this.binary = new Uint8Array(size);
    this.mask = new Uint8Array(size);

    this.cols = Math.ceil(width / config.cellSize);
    this.rows = Math.ceil(height / config.cellSize);
    this.cellCount = new Uint16Array(this.cols * this.rows);
    this.cells = new Uint8Array(this.cols * this.rows);
    this.cellsGrown = new Uint8Array(this.cols * this.rows);
  }

  /** 민감도(0~1)를 실제 밝기 차이 임계값으로 바꾼다. */
  threshold() {
    const s = Math.min(1, Math.max(0, this.config.sensitivity));
    return Math.round(64 - s * 48); // 16 ~ 64
  }

  /**
   * 한 프레임에서 글자 마스크를 만든다.
   * @param {Uint8ClampedArray|Uint8Array} rgba
   * @param {Uint8Array|null} region 처리 대상 영역(1인 곳만 검사). null이면 화면 전체.
   * @returns {{mask: Uint8Array, boxes: Array}} mask는 1인 곳이 지울 픽셀.
   */
  detect(rgba, region = null) {
    const { width, height, config } = this;
    const { strokeRadius, cellSize } = config;
    const size = width * height;

    rgbaToLuma(rgba, this.luma);

    // 열림(어두운 배경 위 밝은 글자) / 닫힘(밝은 배경 위 어두운 글자) 응답
    erode(this.luma, this.a, this.scratch, width, height, strokeRadius);
    dilate(this.a, this.b, this.scratch, width, height, strokeRadius); // 열림 결과 → b
    dilate(this.luma, this.a, this.scratch, width, height, strokeRadius);
    erode(this.a, this.a, this.scratch, width, height, strokeRadius);  // 닫힘 결과 → a

    const limit = this.threshold();
    this.binary.fill(0);
    this.cellCount.fill(0);
    const cols = this.cols;

    for (let i = 0; i < size; i++) {
      const light = this.luma[i] - this.b[i];   // top-hat
      const dark = this.a[i] - this.luma[i];    // black-hat
      const value = light > dark ? light : dark;
      this.response[i] = value > 255 ? 255 : value;
      if (value < limit) continue;
      if (region && !region[i]) continue;
      this.binary[i] = 1;
      const cx = ((i % width) / cellSize) | 0;
      const cy = (((i / width) | 0) / cellSize) | 0;
      this.cellCount[cy * cols + cx]++;
    }

    // 격자 단위로 "글자가 있을 만한 칸"을 고른 뒤 가로로 이어 붙여 글자 줄을 만든다.
    const perCell = cellSize * cellSize;
    const cellOn = Math.max(2, Math.round(perCell * 0.06));
    for (let i = 0; i < this.cells.length; i++) this.cells[i] = this.cellCount[i] >= cellOn ? 1 : 0;
    this.spreadCells();

    const boxes = labelBoxes(this.cellsGrown, this.cols, this.rows);
    const kept = this.filterBoxes(boxes);

    // 남긴 상자 안의 글자 픽셀만 마스크로 확정하고 조금 넓힌다.
    this.mask.fill(0);
    for (const box of kept) {
      for (let y = box.y0; y <= box.y1; y++) {
        const row = y * width;
        for (let x = box.x0; x <= box.x1; x++) {
          if (this.binary[row + x]) this.mask[row + x] = 1;
        }
      }
    }
    growMask(this.mask, this.a, this.scratch, width, height, config.grow);
    this.mask.set(this.a);
    if (region) {
      // 지정 영역 밖으로 번지지 않게 한 번 더 자른다.
      for (let i = 0; i < size; i++) if (!region[i]) this.mask[i] = 0;
    }

    return { mask: this.mask, boxes: kept };
  }

  /** 글자 사이 공백을 메우도록 켜진 칸을 가로 2칸·세로 1칸 넓힌다. */
  spreadCells() {
    const { cols, rows } = this;
    this.cellsGrown.fill(0);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        if (!this.cells[y * cols + x]) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= rows) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= cols) continue;
            this.cellsGrown[ny * cols + nx] = 1;
          }
        }
      }
    }
  }

  /** 글자 줄로 보기 어려운 덩어리를 걸러낸다. */
  filterBoxes(boxes) {
    const { width, height, config } = this;
    const cell = config.cellSize;
    const frameArea = width * height;
    const kept = [];

    for (const box of boxes) {
      const x0 = box.minX * cell;
      const y0 = box.minY * cell;
      const x1 = Math.min(width - 1, (box.maxX + 1) * cell - 1);
      const y1 = Math.min(height - 1, (box.maxY + 1) * cell - 1);
      const w = x1 - x0 + 1;
      const h = y1 - y0 + 1;

      if (h < config.minHeight) continue;
      if (h > height * config.maxHeightRatio) continue;
      if (w * h > frameArea * config.maxAreaRatio) continue;
      if (w < h * 0.4) continue; // 세로로 길쭉한 덩어리는 글자 줄이 아니다

      let pixels = 0;
      for (let y = y0; y <= y1; y++) {
        const row = y * width;
        for (let x = x0; x <= x1; x++) if (this.binary[row + x]) pixels++;
      }
      const fill = pixels / (w * h);
      if (fill < config.minFill || fill > config.maxFill) continue;

      kept.push({ x0, y0, x1, y1, width: w, height: h, fill, pixels });
    }
    return kept;
  }
}

/** 사각형 목록을 픽셀 영역 마스크로 바꾼다. rect는 0~1 비율 좌표. */
export function regionMaskFromRects(rects, width, height, out) {
  const mask = out || new Uint8Array(width * height);
  mask.fill(0);
  for (const rect of rects) {
    const x0 = Math.max(0, Math.round(rect.x * width));
    const y0 = Math.max(0, Math.round(rect.y * height));
    const x1 = Math.min(width - 1, Math.round((rect.x + rect.w) * width) - 1);
    const y1 = Math.min(height - 1, Math.round((rect.y + rect.h) * height) - 1);
    for (let y = y0; y <= y1; y++) {
      const row = y * width;
      for (let x = x0; x <= x1; x++) mask[row + x] = 1;
    }
  }
  return mask;
}

/** 마스크에서 처리할 영역들의 경계 상자를 뽑는다(칠하기 비용을 줄이기 위함). */
export function maskBoxes(mask, width, height, cellSize = 16, pad = 2) {
  const cols = Math.ceil(width / cellSize);
  const rows = Math.ceil(height / cellSize);
  const cells = new Uint8Array(cols * rows);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const cy = (y / cellSize) | 0;
    for (let x = 0; x < width; x++) {
      if (mask[row + x]) cells[cy * cols + ((x / cellSize) | 0)] = 1;
    }
  }
  return labelBoxes(cells, cols, rows).map((box) => ({
    x0: Math.max(0, box.minX * cellSize - pad),
    y0: Math.max(0, box.minY * cellSize - pad),
    x1: Math.min(width - 1, (box.maxX + 1) * cellSize - 1 + pad),
    y1: Math.min(height - 1, (box.maxY + 1) * cellSize - 1 + pad),
  }));
}
