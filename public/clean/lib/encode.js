// 복원한 프레임을 H.264로 다시 압축하고, 원본 소리를 붙여 MP4로 묶는다.
// WebCodecs(VideoEncoder / AudioEncoder)를 쓰므로 서버에 파일을 올리지 않는다.

import { Mp4Muxer } from './mp4.js';

const VIDEO_CODECS = ['avc1.640028', 'avc1.4d0028', 'avc1.42e01f', 'avc1.640033'];
const AUDIO_CODEC = 'mp4a.40.2';
const AAC_BLOCK = 1024;

/** 이 브라우저에서 처리·저장이 가능한지 확인한다. */
export function checkSupport() {
  const missing = [];
  if (typeof VideoEncoder === 'undefined') missing.push('VideoEncoder');
  if (typeof VideoFrame === 'undefined') missing.push('VideoFrame');
  if (typeof Worker === 'undefined') missing.push('Worker');
  return { ok: missing.length === 0, missing };
}

async function pickVideoCodec(config) {
  for (const codec of VIDEO_CODECS) {
    try {
      const support = await VideoEncoder.isConfigSupported({ ...config, codec });
      if (support.supported) return support.config;
    } catch {
      // 지원하지 않는 조합은 건너뛴다
    }
  }
  return null;
}

/** 인코더가 밀리지 않도록 잠시 기다린다. */
function waitForQueue(encoder, limit) {
  if (encoder.encodeQueueSize <= limit) return Promise.resolve();
  if ('ondequeue' in encoder) {
    return new Promise((resolve) => {
      const check = () => {
        if (encoder.encodeQueueSize <= limit) {
          encoder.removeEventListener('dequeue', check);
          resolve();
        }
      };
      encoder.addEventListener('dequeue', check);
      check();
    });
  }
  return new Promise((resolve) => {
    const poll = () => (encoder.encodeQueueSize <= limit ? resolve() : setTimeout(poll, 8));
    poll();
  });
}

/** 화면 크기와 프레임 수에 맞는 무난한 비트레이트(bps). */
export function suggestBitrate(width, height, fps, quality = 1) {
  const pixels = width * height;
  const base = pixels * Math.min(fps, 60) * 0.09;
  return Math.round(Math.max(800_000, Math.min(40_000_000, base)) * quality);
}

export class VideoWriter {
  constructor({ muxer, encoder, fps, width, height, keyInterval }) {
    this.muxer = muxer;
    this.encoder = encoder;
    this.fps = fps;
    this.width = width;
    this.height = height;
    this.keyInterval = keyInterval;
    this.error = null;
  }

  static async create({ width, height, fps, bitrate }) {
    const config = await pickVideoCodec({
      width,
      height,
      bitrate,
      framerate: fps,
      avc: { format: 'avc' },
    });
    if (!config) throw new Error('이 브라우저가 H.264 인코딩을 지원하지 않습니다. 크롬이나 엣지에서 열어 주세요.');

    const muxer = new Mp4Muxer({ width, height, fps });
    const writer = new VideoWriter({
      muxer,
      encoder: null,
      fps,
      width,
      height,
      keyInterval: Math.max(1, Math.round(fps * 2)),
    });

    const encoder = new VideoEncoder({
      output: (chunk, metadata) => {
        const description = metadata?.decoderConfig?.description;
        if (description) muxer.setVideoDescription(new Uint8Array(description));
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        muxer.addVideoChunk({ data, timestamp: chunk.timestamp, type: chunk.type });
      },
      error: (error) => {
        writer.error = error;
      },
    });
    encoder.configure({ ...config, avc: { format: 'avc' } });
    writer.encoder = encoder;
    return writer;
  }

  /** @param {ImageData|{data:Uint8ClampedArray}} image 처리된 프레임 */
  async add(image, index) {
    if (this.error) throw this.error;
    const frame = new VideoFrame(image.data, {
      format: 'RGBA',
      codedWidth: this.width,
      codedHeight: this.height,
      timestamp: Math.round((index * 1e6) / this.fps),
      duration: Math.round(1e6 / this.fps),
    });
    this.encoder.encode(frame, { keyFrame: index % this.keyInterval === 0 });
    frame.close();
    await waitForQueue(this.encoder, 6);
  }

  async finish() {
    await this.encoder.flush();
    this.encoder.close();
    if (this.error) throw this.error;
    return this.muxer.finalize();
  }
}

/**
 * 원본 파일의 소리를 그대로 다시 인코딩해 붙인다.
 * 소리가 없거나 브라우저가 AAC 인코딩을 못 하면 조용히 건너뛴다.
 * @returns {Promise<{added:boolean, reason?:string}>}
 */
export async function attachAudio(muxer, file) {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    return { added: false, reason: '이 브라우저는 소리 재인코딩을 지원하지 않아 소리 없이 저장합니다.' };
  }

  let audioBuffer;
  try {
    const context = new (self.AudioContext || self.webkitAudioContext)();
    audioBuffer = await context.decodeAudioData(await file.arrayBuffer());
    context.close();
  } catch {
    return { added: false, reason: '' }; // 소리 트랙이 없는 영상
  }
  if (!audioBuffer || !audioBuffer.length) return { added: false, reason: '' };

  const channels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;
  const config = { codec: AUDIO_CODEC, sampleRate, numberOfChannels: channels, bitrate: 128_000 };

  try {
    const support = await AudioEncoder.isConfigSupported(config);
    if (!support.supported) throw new Error('unsupported');
  } catch {
    return { added: false, reason: '이 브라우저가 AAC 인코딩을 지원하지 않아 소리 없이 저장합니다.' };
  }

  let failure = null;
  const encoder = new AudioEncoder({
    output: (chunk, metadata) => {
      const description = metadata?.decoderConfig?.description;
      if (description) muxer.setAudioConfig({ sampleRate, channels, description: new Uint8Array(description) });
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      muxer.addAudioChunk({ data, timestamp: chunk.timestamp });
    },
    error: (error) => {
      failure = error;
    },
  });
  encoder.configure(config);

  for (let offset = 0; offset < audioBuffer.length && !failure; offset += AAC_BLOCK) {
    const count = Math.min(AAC_BLOCK, audioBuffer.length - offset);
    const planar = new Float32Array(count * channels);
    for (let channel = 0; channel < channels; channel++) {
      audioBuffer.copyFromChannel(planar.subarray(channel * count, (channel + 1) * count), channel, offset);
    }
    const data = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: count,
      numberOfChannels: channels,
      timestamp: Math.round((offset / sampleRate) * 1e6),
      data: planar,
    });
    encoder.encode(data);
    data.close();
    if (encoder.encodeQueueSize > 32) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  try {
    await encoder.flush();
    encoder.close();
  } catch (error) {
    return { added: false, reason: `소리를 옮기지 못했습니다: ${error.message}` };
  }
  if (failure) return { added: false, reason: `소리를 옮기지 못했습니다: ${failure.message}` };
  return { added: muxer.hasAudio(), reason: '' };
}
