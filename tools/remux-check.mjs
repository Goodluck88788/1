// MP4 muxer 검증 도구.
// 이미 있는 mp4 파일을 다른 파서(mp4box)로 뜯어낸 뒤 우리 muxer로 다시 묶는다.
// 두 파일을 디코딩한 결과가 같으면 컨테이너를 제대로 만든 것이다.
//
//   node tools/remux-check.mjs 원본.mp4 다시묶은.mp4
//   ffmpeg -i 원본.mp4 -i 다시묶은.mp4 -lavfi "[0:v][1:v]psnr" -f null -   # PSNR이 inf면 완전히 같다
import { readFileSync, writeFileSync } from 'node:fs';
import { createFile, DataStream } from 'mp4box';
import { Mp4Muxer } from '../public/clean/lib/mp4.js';

const [, , input, output] = process.argv;
const bytes = readFileSync(input);
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
buffer.fileStart = 0;

const boxBytes = (box) => {
  const stream = new DataStream();
  stream.endianness = DataStream.BIG_ENDIAN;
  box.write(stream);
  return new Uint8Array(stream.buffer).slice(8); // 상자 머리말 8바이트를 뺀 알맹이
};

const file = createFile();
const collected = { video: [], audio: [] };
let info = null;

file.onReady = (ready) => {
  info = ready;
  for (const track of ready.tracks) file.setExtractionOptions(track.id, null, { nbSamples: 100000 });
  file.start();
};
file.onSamples = (id, user, samples) => {
  const track = info.tracks.find((t) => t.id === id);
  collected[track.type === 'video' ? 'video' : 'audio'].push(...samples);
};
file.onError = (message) => { throw new Error(String(message)); };
file.appendBuffer(buffer);
file.flush();

const videoTrack = info.tracks.find((t) => t.type === 'video');
const audioTrack = info.tracks.find((t) => t.type === 'audio');
const videoEntry = file.getTrackById(videoTrack.id).mdia.minf.stbl.stsd.entries[0];
const fps = videoTrack.nb_samples / (videoTrack.duration / videoTrack.timescale);

const muxer = new Mp4Muxer({ width: videoTrack.video.width, height: videoTrack.video.height, fps });
muxer.setVideoDescription(boxBytes(videoEntry.avcC));
for (const sample of collected.video) {
  muxer.addVideoChunk({
    data: sample.data,
    timestamp: Math.round((sample.cts / sample.timescale) * 1e6),
    type: sample.is_sync ? 'key' : 'delta',
  });
}

if (audioTrack) {
  const audioEntry = file.getTrackById(audioTrack.id).mdia.minf.stbl.stsd.entries[0];
  const asc = audioEntry.esds.esd.descs[0].descs[0].data;
  muxer.setAudioConfig({
    sampleRate: audioTrack.audio.sample_rate,
    channels: audioTrack.audio.channel_count,
    description: asc,
  });
  for (const sample of collected.audio) {
    muxer.addAudioChunk({ data: sample.data, timestamp: Math.round((sample.cts / sample.timescale) * 1e6) });
  }
}

writeFileSync(output, Buffer.from(muxer.finalize()));
console.log(`영상 ${collected.video.length}조각, 소리 ${collected.audio.length}조각 → ${output} (fps ${fps.toFixed(3)})`);
