// WebCodecs가 뱉은 H.264 / AAC 조각을 그대로 재생 가능한 MP4 파일로 묶는 최소 muxer.
// 외부 라이브러리 없이 동작하도록 필요한 상자(box)만 직접 만든다.

const MOVIE_TIMESCALE = 90000; // 30fps·29.97fps 모두 정수로 떨어진다
const AAC_FRAME_SAMPLES = 1024;

function ascii(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function concat(parts) {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function u8(value) {
  return new Uint8Array([value & 0xff]);
}

function u16(value) {
  return new Uint8Array([(value >> 8) & 0xff, value & 0xff]);
}

function u32(value) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0);
  return out;
}

function i32(value) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value | 0);
  return out;
}

function u64(value) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(Math.round(value)));
  return out;
}

function box(type, ...parts) {
  const body = concat(parts);
  return concat([u32(body.length + 8), ascii(type), body]);
}

function fullBox(type, version, flags, ...parts) {
  return box(type, u8(version), new Uint8Array([(flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]), ...parts);
}

const IDENTITY_MATRIX = concat([
  u32(0x00010000), u32(0), u32(0),
  u32(0), u32(0x00010000), u32(0),
  u32(0), u32(0), u32(0x40000000),
]);

/** MPEG-4 서술자 길이(7비트 가변 길이) */
function descriptor(tag, body) {
  const bytes = [];
  let size = body.length;
  do {
    bytes.unshift(size & 0x7f);
    size >>= 7;
  } while (size > 0);
  for (let i = 0; i < bytes.length - 1; i++) bytes[i] |= 0x80;
  return concat([u8(tag), new Uint8Array(bytes), body]);
}

/** 같은 값이 이어지면 묶어서 stts 항목 수를 줄인다. */
function runLength(values) {
  const entries = [];
  for (const value of values) {
    const last = entries.at(-1);
    if (last && last.delta === value) last.count++;
    else entries.push({ count: 1, delta: value });
  }
  return entries;
}

function sttsBox(deltas) {
  const entries = runLength(deltas);
  return fullBox('stts', 0, 0, u32(entries.length), ...entries.flatMap((e) => [u32(e.count), u32(e.delta)]));
}

function stszBox(sizes) {
  return fullBox('stsz', 0, 0, u32(0), u32(sizes.length), ...sizes.map(u32));
}

function co64Box(offsets) {
  return fullBox('co64', 0, 0, u32(offsets.length), ...offsets.map(u64));
}

function stscBox() {
  return fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
}

function dinfBox() {
  return box('dinf', box('dref', u32(0), u32(1), fullBox('url ', 0, 1)));
}

function avcSampleEntry(width, height, description) {
  return box(
    'avc1',
    new Uint8Array(6), u16(1),
    u16(0), u16(0), u32(0), u32(0), u32(0),
    u16(width), u16(height),
    u32(0x00480000), u32(0x00480000),
    u32(0), u16(1),
    new Uint8Array(32),
    u16(0x0018), new Uint8Array([0xff, 0xff]),
    box('avcC', description)
  );
}

function esdsBox(description) {
  const decoderSpecific = descriptor(0x05, description);
  const decoderConfig = descriptor(0x04, concat([
    u8(0x40), // MPEG-4 오디오
    u8(0x15), // 오디오 스트림
    new Uint8Array([0, 0, 0]), // 버퍼 크기
    u32(0), u32(0), // 최대·평균 비트레이트(0 = 알 수 없음)
    decoderSpecific,
  ]));
  const slConfig = descriptor(0x06, u8(0x02));
  const es = descriptor(0x03, concat([u16(1), u8(0), decoderConfig, slConfig]));
  return fullBox('esds', 0, 0, es);
}

function aacSampleEntry(sampleRate, channels, description) {
  return box(
    'mp4a',
    new Uint8Array(6), u16(1),
    u32(0), u32(0),
    u16(channels), u16(16),
    u16(0), u16(0),
    u32(Math.min(65535, sampleRate) << 16),
    esdsBox(description)
  );
}

function elstBox({ movieDuration, mediaTime, timescale }) {
  // 표시 순서를 맞추느라 앞에 붙은 여유분을 재생에서 잘라 낸다.
  const duration = Math.max(0, Math.round(movieDuration - (mediaTime * MOVIE_TIMESCALE) / timescale));
  return box('edts', fullBox('elst', 0, 0, u32(1), u32(duration), i32(Math.round(mediaTime)), u16(1), u16(0)));
}

function trakBox({ id, timescale, duration, movieDuration, handler, name, mediaHeader, sampleEntry, table, width, height, volume, mediaTime = 0 }) {
  const tkhd = fullBox(
    'tkhd', 0, 0x000007,
    u32(0), u32(0), u32(id), u32(0), u32(Math.round(movieDuration)),
    u32(0), u32(0),
    u16(0), u16(0), u16(volume), u16(0),
    IDENTITY_MATRIX,
    u32((width || 0) << 16), u32((height || 0) << 16)
  );
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(Math.round(duration)), u16(0x55c4), u16(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), ascii(handler), new Uint8Array(12), ascii(`${name}\0`));
  const stbl = box('stbl', box('stsd', u32(0), u32(1), sampleEntry), ...table);
  const minf = box('minf', mediaHeader, dinfBox(), stbl);
  const parts = [tkhd];
  if (mediaTime > 0) parts.push(elstBox({ movieDuration, mediaTime, timescale }));
  parts.push(box('mdia', mdhd, hdlr, minf));
  return box('trak', ...parts);
}

export class Mp4Muxer {
  /**
   * @param {{width:number,height:number,fps:number}} options 영상 크기와 기본 프레임 수
   */
  constructor({ width, height, fps = 30 }) {
    this.width = width;
    this.height = height;
    this.fps = fps > 0 ? fps : 30;
    this.videoDescription = null;
    this.videoSamples = [];
    this.audio = null;
    this.audioSamples = [];
  }

  /** VideoEncoder가 처음 알려 준 avcC(SPS/PPS) */
  setVideoDescription(description) {
    this.videoDescription = new Uint8Array(description);
  }

  /** @param {{data:Uint8Array, timestamp:number, type:string}} chunk timestamp 단위는 마이크로초 */
  addVideoChunk({ data, timestamp, type }) {
    this.videoSamples.push({
      data: new Uint8Array(data),
      pts: Math.round((timestamp * MOVIE_TIMESCALE) / 1e6),
      micro: timestamp,
      key: type === 'key',
    });
  }

  setAudioConfig({ sampleRate, channels, description }) {
    this.audio = { sampleRate, channels, description: new Uint8Array(description) };
  }

  addAudioChunk({ data, timestamp }) {
    this.audioSamples.push({ data: new Uint8Array(data), micro: timestamp });
  }

  hasAudio() {
    return Boolean(this.audio && this.audioSamples.length);
  }

  buildVideoTable(offsets) {
    const samples = this.videoSamples;
    const frameDuration = Math.max(1, Math.round(MOVIE_TIMESCALE / this.fps));
    const first = samples[0].pts;
    const rising = samples.every((sample, index) => index === 0 || sample.pts > samples[index - 1].pts);

    const table = [];
    let mediaTime = 0;
    let duration;

    if (rising) {
      // 표시 순서와 디코딩 순서가 같다. 시작 시각만 0으로 맞춘다.
      const deltas = samples.map((sample, index) =>
        index < samples.length - 1 ? samples[index + 1].pts - sample.pts : frameDuration);
      table.push(sttsBox(deltas));
      duration = deltas.reduce((sum, value) => sum + value, 0);
    } else {
      // B프레임이 섞여 표시 순서가 뒤바뀐다.
      // 디코딩 순서는 일정 간격으로 두고, 표시 시각과의 차이를 ctts에 적는다.
      // 앞쪽에 생기는 여유분(mediaTime)은 편집 목록으로 잘라 내 첫 화면이 0초에 나오게 한다.
      const shifted = samples.map((sample) => sample.pts - first);
      let delay = 0;
      shifted.forEach((pts, index) => {
        delay = Math.max(delay, index * frameDuration - pts);
      });
      mediaTime = delay;
      table.push(sttsBox(samples.map(() => frameDuration)));
      const composition = shifted.map((pts, index) => pts + delay - index * frameDuration);
      table.push(fullBox('ctts', 0, 0, u32(composition.length), ...composition.flatMap((value) => [u32(1), u32(value)])));
      duration = samples.length * frameDuration + delay;
    }

    const keys = [];
    samples.forEach((sample, index) => {
      if (sample.key) keys.push(index + 1);
    });
    if (keys.length && keys.length < samples.length) {
      table.push(fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32)));
    }
    table.push(stscBox(), stszBox(samples.map((sample) => sample.data.length)), co64Box(offsets));

    return { table, duration, mediaTime };
  }

  buildAudioTable(offsets) {
    const { sampleRate } = this.audio;
    const deltas = this.audioSamples.map((sample, index) => {
      const next = this.audioSamples[index + 1];
      if (!next) return AAC_FRAME_SAMPLES;
      const delta = Math.round(((next.micro - sample.micro) * sampleRate) / 1e6);
      return delta > 0 ? delta : AAC_FRAME_SAMPLES;
    });
    const table = [
      sttsBox(deltas),
      stscBox(),
      stszBox(this.audioSamples.map((sample) => sample.data.length)),
      co64Box(offsets),
    ];
    return { table, duration: deltas.reduce((sum, value) => sum + value, 0) };
  }

  /** @returns {Uint8Array} 완성된 MP4 바이트 */
  finalize() {
    if (!this.videoSamples.length) throw new Error('영상 프레임이 하나도 없습니다.');
    if (!this.videoDescription) throw new Error('영상 코덱 정보(avcC)가 없습니다.');

    // 재생하기 좋게 영상·소리 조각을 시간 순서로 섞어서 저장한다.
    const ordered = [
      ...this.videoSamples.map((sample, index) => ({ kind: 'video', index, micro: sample.micro, data: sample.data })),
      ...this.audioSamples.map((sample, index) => ({ kind: 'audio', index, micro: sample.micro, data: sample.data })),
    ].sort((a, b) => a.micro - b.micro || (a.kind === 'video' ? -1 : 1));

    const ftyp = box('ftyp', ascii('isom'), u32(0x200), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41'));
    const mdatHeader = 16; // 64비트 크기 표기를 쓰므로 머리말이 16바이트다

    const build = (dataStart) => {
      const videoOffsets = new Array(this.videoSamples.length);
      const audioOffsets = new Array(this.audioSamples.length);
      let at = dataStart;
      for (const sample of ordered) {
        if (sample.kind === 'video') videoOffsets[sample.index] = at;
        else audioOffsets[sample.index] = at;
        at += sample.data.length;
      }

      const video = this.buildVideoTable(videoOffsets);
      const videoMovieDuration = video.duration; // 영상 트랙 타임스케일이 곧 무비 타임스케일이다
      const traks = [
        trakBox({
          id: 1,
          timescale: MOVIE_TIMESCALE,
          duration: video.duration,
          movieDuration: videoMovieDuration,
          handler: 'vide',
          name: 'VideoHandler',
          mediaHeader: fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0)),
          sampleEntry: avcSampleEntry(this.width, this.height, this.videoDescription),
          table: video.table,
          width: this.width,
          height: this.height,
          volume: 0,
          mediaTime: video.mediaTime,
        }),
      ];

      let movieDuration = videoMovieDuration;
      if (this.hasAudio()) {
        const audio = this.buildAudioTable(audioOffsets);
        const audioMovieDuration = Math.round((audio.duration * MOVIE_TIMESCALE) / this.audio.sampleRate);
        movieDuration = Math.max(movieDuration, audioMovieDuration);
        traks.push(trakBox({
          id: 2,
          timescale: this.audio.sampleRate,
          duration: audio.duration,
          movieDuration: audioMovieDuration,
          handler: 'soun',
          name: 'SoundHandler',
          mediaHeader: fullBox('smhd', 0, 0, u16(0), u16(0)),
          sampleEntry: aacSampleEntry(this.audio.sampleRate, this.audio.channels, this.audio.description),
          table: audio.table,
          width: 0,
          height: 0,
          volume: 0x0100,
        }));
      }

      const mvhd = fullBox(
        'mvhd', 0, 0,
        u32(0), u32(0), u32(MOVIE_TIMESCALE), u32(Math.round(movieDuration)),
        u32(0x00010000), u16(0x0100), u16(0), u32(0), u32(0),
        IDENTITY_MATRIX,
        u32(0), u32(0), u32(0), u32(0), u32(0), u32(0),
        u32(traks.length + 1)
      );
      return box('moov', mvhd, ...traks);
    };

    // moov 길이는 조각 위치와 무관하므로, 한 번 만들어 길이를 재고 실제 위치로 다시 만든다.
    const probe = build(0);
    const moov = build(ftyp.length + probe.length + mdatHeader);
    if (moov.length !== probe.length) throw new Error('moov 길이 계산이 어긋났습니다.');

    let payloadLength = 0;
    for (const sample of ordered) payloadLength += sample.data.length;
    const mdat = concat([u32(1), ascii('mdat'), u64(payloadLength + mdatHeader)]);

    const file = new Uint8Array(ftyp.length + moov.length + mdatHeader + payloadLength);
    let at = 0;
    file.set(ftyp, at); at += ftyp.length;
    file.set(moov, at); at += moov.length;
    file.set(mdat, at); at += mdat.length;
    for (const sample of ordered) {
      file.set(sample.data, at);
      at += sample.data.length;
    }
    return file;
  }
}

/** 테스트·디버깅용: 최상위 상자 이름과 크기를 훑는다. */
export function listBoxes(bytes, start = 0, end = bytes.length) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxes = [];
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    let headerSize = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      headerSize = 16;
    }
    if (size < headerSize || at + size > end) break;
    boxes.push({ type, size, start: at, headerSize });
    at += size;
  }
  return boxes;
}
