import assert from 'node:assert/strict';
import test from 'node:test';

import { Mp4Muxer, listBoxes } from '../public/clean/lib/mp4.js';

const CONTAINERS = new Set(['moov', 'trak', 'edts', 'mdia', 'minf', 'stbl', 'dinf', 'stsd', 'avc1', 'mp4a']);

/** 'moov/trak/mdia' 처럼 경로로 상자를 찾는다. stsd 안쪽은 항목 개수(8바이트)를 건너뛴다. */
function findBox(bytes, path, start = 0, end = bytes.length) {
  const [head, ...rest] = path.split('/');
  for (const box of listBoxes(bytes, start, end)) {
    if (box.type !== head) continue;
    let inner = box.start + box.headerSize;
    if (head === 'stsd') inner += 8;
    if (head === 'avc1') inner += 78;
    if (head === 'mp4a') inner += 28;
    if (!rest.length) return { ...box, inner, innerEnd: box.start + box.size };
    if (!CONTAINERS.has(head)) return null;
    const found = findBox(bytes, rest.join('/'), inner, box.start + box.size);
    if (found) return found;
  }
  return null;
}

function readTable(bytes, box) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { view, at: box.start + box.headerSize + 4 };
}

function makeMuxer({ frames = 5, audio = true, fps = 30 } = {}) {
  const muxer = new Mp4Muxer({ width: 320, height: 240, fps });
  muxer.setVideoDescription(new Uint8Array([1, 0x42, 0xe0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xe0, 0x1f, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80]));

  const payloads = [];
  for (let i = 0; i < frames; i++) {
    const data = new Uint8Array(20 + i).fill(i + 1);
    payloads.push(data);
    muxer.addVideoChunk({ data, timestamp: Math.round((i * 1e6) / fps), type: i === 0 ? 'key' : 'delta' });
  }
  if (audio) {
    muxer.setAudioConfig({ sampleRate: 48000, channels: 2, description: new Uint8Array([0x11, 0x90]) });
    for (let i = 0; i < frames; i++) {
      muxer.addAudioChunk({ data: new Uint8Array(9).fill(200 + i), timestamp: Math.round((i * 1024 * 1e6) / 48000) });
    }
  }
  return { muxer, payloads };
}

test('MP4는 ftyp / moov / mdat 순서로 만들어진다', () => {
  const { muxer } = makeMuxer();
  const file = muxer.finalize();
  const boxes = listBoxes(file);
  assert.deepEqual(boxes.map((box) => box.type), ['ftyp', 'moov', 'mdat']);
  assert.equal(boxes.at(-1).start + boxes.at(-1).size, file.length, 'mdat 크기가 파일 끝과 맞아야 한다');
});

test('영상·소리 트랙과 코덱 정보가 들어간다', () => {
  const { muxer } = makeMuxer();
  const file = muxer.finalize();
  const traks = listBoxes(file, findBox(file, 'moov').inner, findBox(file, 'moov').innerEnd)
    .filter((box) => box.type === 'trak');
  assert.equal(traks.length, 2);
  assert.ok(findBox(file, 'moov/trak/mdia/minf/stbl/stsd/avc1/avcC'), 'avcC가 있어야 한다');
  assert.ok(findBox(file, 'moov/trak/mdia/minf/stbl/stsd/mp4a/esds'), 'esds가 있어야 한다');
});

test('소리가 없으면 영상 트랙만 만든다', () => {
  const { muxer } = makeMuxer({ audio: false });
  const file = muxer.finalize();
  const moov = findBox(file, 'moov');
  const traks = listBoxes(file, moov.inner, moov.innerEnd).filter((box) => box.type === 'trak');
  assert.equal(traks.length, 1);
});

test('co64 위치와 stsz 크기가 실제 데이터와 맞는다', () => {
  const { muxer, payloads } = makeMuxer({ audio: false });
  const file = muxer.finalize();

  const stsz = findBox(file, 'moov/trak/mdia/minf/stbl/stsz');
  const co64 = findBox(file, 'moov/trak/mdia/minf/stbl/co64');
  assert.ok(stsz && co64);

  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const sizeCount = view.getUint32(stsz.start + 8 + 8);
  assert.equal(sizeCount, payloads.length);

  for (let i = 0; i < payloads.length; i++) {
    const size = view.getUint32(stsz.start + 8 + 12 + i * 4);
    const offset = Number(view.getBigUint64(co64.start + 8 + 8 + i * 8));
    assert.equal(size, payloads[i].length, `${i}번 프레임 크기`);
    assert.deepEqual(file.slice(offset, offset + size), payloads[i], `${i}번 프레임 위치`);
  }
});

test('키프레임 목록(stss)을 남긴다', () => {
  const { muxer } = makeMuxer({ audio: false, frames: 4 });
  const file = muxer.finalize();
  const stss = findBox(file, 'moov/trak/mdia/minf/stbl/stss');
  assert.ok(stss, 'stss가 있어야 한다');
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  assert.equal(view.getUint32(stss.start + 8 + 4), 1);
  assert.equal(view.getUint32(stss.start + 8 + 8), 1, '첫 프레임이 키프레임이다');
});

test('30fps 영상의 재생 길이가 프레임 수와 맞는다', () => {
  const frames = 30;
  const { muxer } = makeMuxer({ audio: false, frames, fps: 30 });
  const file = muxer.finalize();
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const mvhd = findBox(file, 'moov/mvhd');
  const timescale = view.getUint32(mvhd.start + 8 + 12);
  const duration = view.getUint32(mvhd.start + 8 + 16);
  assert.equal(timescale, 90000);
  assert.equal(duration / timescale, frames / 30);
});

test('영상 프레임이 없으면 오류를 낸다', () => {
  const muxer = new Mp4Muxer({ width: 16, height: 16, fps: 30 });
  assert.throws(() => muxer.finalize(), /프레임/);
});

test('다른 파서(mp4box)로 열어도 트랙 정보가 그대로 읽힌다', async (t) => {
  let createFile;
  try {
    ({ createFile } = await import('mp4box'));
  } catch {
    t.skip('mp4box가 설치되어 있지 않습니다(개발용 의존성).');
    return;
  }
  const { muxer } = makeMuxer({ frames: 30, audio: true, fps: 30 });
  const bytes = muxer.finalize();

  const info = await new Promise((resolve, reject) => {
    const file = createFile();
    file.onError = (message) => reject(new Error(String(message)));
    file.onReady = resolve;
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    buffer.fileStart = 0;
    file.appendBuffer(buffer);
    file.flush();
    setTimeout(() => reject(new Error('mp4box가 파일을 읽지 못했습니다.')), 5000);
  });

  assert.equal(info.duration / info.timescale, 1);
  const video = info.tracks.find((track) => track.type === 'video');
  const audio = info.tracks.find((track) => track.type === 'audio');

  assert.equal(video.codec, 'avc1.42e01f');
  assert.equal(video.nb_samples, 30);
  assert.equal(video.video.width, 320);
  assert.equal(video.video.height, 240);

  assert.equal(audio.codec, 'mp4a.40.2');
  assert.equal(audio.audio.sample_rate, 48000);
  assert.equal(audio.audio.channel_count, 2);
});

test('표시 순서가 뒤바뀐 프레임(B프레임)도 제자리에 놓는다', () => {
  const fps = 30;
  const step = Math.round(90000 / fps);
  // 디코딩 순서 I P B B P B B — 표시 시각이 오르내린다.
  const order = [0, 3, 1, 2, 6, 4, 5];
  const muxer = new Mp4Muxer({ width: 320, height: 240, fps });
  muxer.setVideoDescription(new Uint8Array([1, 0x42, 0xe0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xe0, 0x1f, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80]));
  order.forEach((slot, index) => {
    muxer.addVideoChunk({
      data: new Uint8Array(10).fill(index + 1),
      timestamp: Math.round((slot * 1e6) / fps),
      type: index === 0 ? 'key' : 'delta',
    });
  });

  const file = muxer.finalize();
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);

  const ctts = findBox(file, 'moov/trak/mdia/minf/stbl/ctts');
  assert.ok(ctts, '표시 시각 차이를 적은 ctts가 있어야 한다');

  const elst = findBox(file, 'moov/trak/edts/elst');
  assert.ok(elst, '앞쪽 여유분을 잘라 낼 편집 목록이 있어야 한다');
  const mediaTime = view.getInt32(elst.start + 8 + 4 + 4 + 4);

  // 편집 목록을 반영한 첫 프레임 표시 시각이 0이어야 한다.
  const firstOffset = view.getUint32(ctts.start + 8 + 4 + 4 + 4);
  assert.equal(firstOffset - mediaTime, 0, '첫 화면이 0초에 나와야 한다');

  // 모든 프레임의 표시 시각이 원래 순서대로 복원되어야 한다.
  const shown = order.map((_, index) => {
    const offset = view.getUint32(ctts.start + 16 + index * 8 + 4);
    return index * step + offset - mediaTime;
  });
  assert.deepEqual(shown, order.map((slot) => slot * step));
});
