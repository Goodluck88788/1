// 프레임을 순서대로 받아 글자를 지우고 다시 순서대로 내보내는 처리기.
//
// 시간축 복원에는 앞뒤 프레임이 필요하다. 그래서 최근 프레임을 창(window) 크기만큼 들고 있다가
// "뒤 프레임까지 다 모인" 프레임부터 차례대로 복원한다.
// 복원한 프레임도 뒤따르는 프레임의 참고 자료로 계속 쓰이므로, 내보낼 때는 사본을 넘긴다.
//
// DOM을 쓰지 않으므로 워커와 node 테스트에서 그대로 돌아간다.

import { TextDetector, maskBoxes, regionMaskFromRects, suggestStrokeRadius } from './mask.js';
import { spatialInpaint, temporalFill } from './inpaint.js';

function countMask(mask) {
  let count = 0;
  for (const value of mask) if (value) count++;
  return count;
}

export class FramePipeline {
  /**
   * @param {{width:number, height:number, options:object}} setup
   *   options.mode         'auto' | 'region' | 'manual'
   *   options.sensitivity  0~1
   *   options.strokeRadius 0이면 화면 크기에 맞춰 자동
   *   options.grow         글자 둘레를 넓히는 픽셀 수
   *   options.window       참고할 앞뒤 프레임 수(0이면 시간축 복원을 쓰지 않는다)
   *   options.searchRadius 프레임 사이 화면 이동을 찾아볼 최대 픽셀 수
   *   options.rects        0~1 비율의 사각형 목록
   */
  constructor({ width, height, options = {} }) {
    const size = width * height;
    this.width = width;
    this.height = height;
    this.window = Math.max(0, Math.min(6, options.window ?? 3));
    this.strokeRadius = options.strokeRadius > 0 ? options.strokeRadius : suggestStrokeRadius(height);
    this.mode = options.mode || 'auto';
    this.motionTolerance = options.motionTolerance ?? 10;
    this.searchRadius = options.searchRadius ?? 8;

    this.detector = new TextDetector({
      width,
      height,
      strokeRadius: this.strokeRadius,
      sensitivity: options.sensitivity ?? 0.5,
      grow: options.grow ?? 3,
    });
    this.region = options.rects?.length ? regionMaskFromRects(options.rects, width, height) : null;
    this.empty = new Uint8Array(size);

    this.ring = [];
    this.nextOut = 0;
    this.stats = { frames: 0, maskedPixels: 0, temporalPixels: 0 };
  }

  /** 이 프레임에서 지울 픽셀을 정한다. */
  buildMask(frame) {
    if (this.mode === 'manual') return this.region || this.empty;
    const { mask } = this.detector.detect(frame, this.mode === 'region' ? this.region : null);
    // 감지기 내부 버퍼는 다음 프레임에서 덮어써지므로 사본을 남긴다.
    return mask.slice();
  }

  /** 한 프레임을 복원한다. entry.frame이 직접 수정된다. */
  restore(entry) {
    const { width, height, window, ring } = this;
    const maskedPixels = countMask(entry.mask);
    if (!maskedPixels) return { maskedPixels: 0, temporalPixels: 0 };

    const boxes = maskBoxes(entry.mask, width, height, 16, 4);

    let temporalPixels = 0;
    let remaining = entry.mask;

    if (window > 0) {
      const neighbors = ring.filter(
        (other) => other !== entry && Math.abs(other.index - entry.index) <= window
      );
      if (neighbors.length) {
        const result = temporalFill({
          frame: entry.frame,
          mask: entry.mask,
          neighbors,
          width,
          height,
          boxes,
          motionTolerance: this.motionTolerance,
          searchRadius: this.searchRadius,
          minSamples: 2,
        });
        temporalPixels = result.filled;
        remaining = result.remaining;
      }
    }

    if (temporalPixels < maskedPixels) {
      const leftBoxes = temporalPixels ? maskBoxes(remaining, width, height, 16, 4) : boxes;
      spatialInpaint({ rgba: entry.frame, mask: remaining, width, height, boxes: leftBoxes });
    }

    return { maskedPixels, temporalPixels };
  }

  /**
   * 내보낼 수 있는 프레임을 모두 처리한다.
   * @param {boolean} force 뒤 프레임을 더 기다리지 않고 남은 것을 끝까지 밀어낼지
   */
  drain(force) {
    const outs = [];
    while (this.ring.length) {
      const entry = this.ring.find((item) => item.index === this.nextOut);
      if (!entry) break;
      if (!force && this.ring.at(-1).index < this.nextOut + this.window) break;

      const { maskedPixels, temporalPixels } = this.restore(entry);
      this.stats.frames++;
      this.stats.maskedPixels += maskedPixels;
      this.stats.temporalPixels += temporalPixels;

      outs.push({ index: entry.index, frame: entry.frame.slice(), maskedPixels, temporalPixels });

      this.nextOut++;
      while (this.ring.length && this.ring[0].index < this.nextOut - this.window) this.ring.shift();
    }
    return outs;
  }

  /** 프레임을 하나 넣고, 준비된 결과를 받는다. */
  push(index, frame) {
    this.ring.push({ index, frame, mask: this.buildMask(frame) });
    return this.drain(false);
  }

  /** 남은 프레임을 모두 받아 낸다. */
  flush() {
    return this.drain(true);
  }

  /** 설정을 확인할 때 쓰는 한 장짜리 처리(앞뒤 프레임 없이 주변 화면만으로 메운다). */
  preview(frame) {
    const mask = this.buildMask(frame).slice();
    const boxes = maskBoxes(mask, this.width, this.height, 16, 4);
    spatialInpaint({ rgba: frame, mask, width: this.width, height: this.height, boxes });
    return { frame, mask, maskedPixels: countMask(mask) };
  }
}
