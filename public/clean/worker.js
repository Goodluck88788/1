// 처리기(FramePipeline)를 워커에서 돌리기 위한 연결 코드.
// 무거운 계산을 화면 스레드 밖으로 빼서, 처리 중에도 화면이 멈추지 않게 한다.

import { FramePipeline } from './lib/pipeline.js';

let pipeline = null;

function toMessages(outs) {
  return outs.map((out) => ({
    index: out.index,
    buffer: out.frame.buffer,
    maskedPixels: out.maskedPixels,
    temporalPixels: out.temporalPixels,
  }));
}

self.onmessage = (event) => {
  const message = event.data;

  try {
    if (message.type === 'init') {
      pipeline = new FramePipeline({
        width: message.width,
        height: message.height,
        options: message.options || {},
      });
      self.postMessage({ type: 'ready', strokeRadius: pipeline.strokeRadius });
      return;
    }

    if (!pipeline) throw new Error('워커가 아직 준비되지 않았습니다.');

    if (message.type === 'preview') {
      const result = pipeline.preview(new Uint8ClampedArray(message.buffer));
      const mask = result.mask.slice();
      self.postMessage(
        { type: 'preview', buffer: result.frame.buffer, mask: mask.buffer, maskedPixels: result.maskedPixels },
        [result.frame.buffer, mask.buffer]
      );
      return;
    }

    if (message.type === 'push') {
      const frames = toMessages(pipeline.push(message.index, new Uint8ClampedArray(message.buffer)));
      self.postMessage({ type: 'ack', frames }, frames.map((frame) => frame.buffer));
      return;
    }

    if (message.type === 'flush') {
      const frames = toMessages(pipeline.flush());
      self.postMessage({ type: 'ack', frames }, frames.map((frame) => frame.buffer));
      self.postMessage({ type: 'done', stats: pipeline.stats });
      return;
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message || String(error) });
  }
};
