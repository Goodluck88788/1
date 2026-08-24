// 화면 조작과 전체 처리 흐름.
// 무거운 계산은 워커(worker.js)에서, 압축은 WebCodecs에서 한다. 여기서는 순서만 잡는다.

import { FrameReader, detectFps, fitSize, loadVideo, resolveDuration } from './lib/frames.js';
import { VideoWriter, attachAudio, checkSupport, suggestBitrate } from './lib/encode.js';

const $ = (id) => document.getElementById(id);

const el = {
  unsupported: $('unsupported'),
  pickPanel: $('pickPanel'),
  drop: $('drop'),
  file: $('file'),
  editorPanel: $('editorPanel'),
  editorNotice: $('editorNotice'),
  preview: $('preview'),
  overlay: $('overlay'),
  stageBadge: $('stageBadge'),
  scrub: $('scrub'),
  previewBtn: $('previewBtn'),
  compareBtn: $('compareBtn'),
  meta: $('meta'),
  regionTools: $('regionTools'),
  presetBottom: $('presetBottom'),
  presetTop: $('presetTop'),
  clearRegions: $('clearRegions'),
  sensitivity: $('sensitivity'),
  sensitivityValue: $('sensitivityValue'),
  stroke: $('stroke'),
  strokeValue: $('strokeValue'),
  grow: $('grow'),
  growValue: $('growValue'),
  window: $('window'),
  windowValue: $('windowValue'),
  size: $('size'),
  quality: $('quality'),
  keepAudio: $('keepAudio'),
  startBtn: $('startBtn'),
  resetBtn: $('resetBtn'),
  progressPanel: $('progressPanel'),
  progressFill: $('progressFill'),
  progressText: $('progressText'),
  cancelBtn: $('cancelBtn'),
  resultPanel: $('resultPanel'),
  resultVideo: $('resultVideo'),
  resultMeta: $('resultMeta'),
  downloadLink: $('downloadLink'),
  againBtn: $('againBtn'),
  resultWarnings: $('resultWarnings'),
};

const state = {
  file: null,
  video: null,
  url: null,
  resultUrl: null,
  fps: 30,
  duration: 0,
  frameCount: 0,
  natural: { width: 0, height: 0 },
  output: { width: 0, height: 0 },
  reader: null,
  rects: [],
  preview: null,
  showingOriginal: false,
  worker: null,
  running: false,
  cancelled: false,
};

const previewContext = el.preview.getContext('2d');
const overlayContext = el.overlay.getContext('2d');

/* ---------------------------------------------------------------- 공통 도구 */

function show(node, visible) {
  node.hidden = !visible;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  return `${String(minutes).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function formatSize(bytes) {
  if (bytes > 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)}GB`;
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

function notice(node, message, kind = '') {
  if (!message) {
    show(node, false);
    node.textContent = '';
    return;
  }
  node.className = `notice${kind ? ` ${kind}` : ''}`;
  node.textContent = message;
  show(node, true);
}

/* ------------------------------------------------------------------- 설정 */

function currentOptions() {
  const mode = document.querySelector('input[name="mode"]:checked').value;
  const stroke = Number(el.stroke.value);
  return {
    mode,
    sensitivity: Number(el.sensitivity.value) / 100,
    strokeRadius: stroke > 0 ? stroke : 0,
    grow: Number(el.grow.value),
    window: Number(el.window.value),
    motionTolerance: 10,
    rects: state.rects,
  };
}

function refreshLabels() {
  const sensitivity = Number(el.sensitivity.value);
  el.sensitivityValue.textContent = sensitivity >= 75 ? '예민' : sensitivity >= 40 ? '보통' : '둔감';
  const stroke = Number(el.stroke.value);
  el.strokeValue.textContent = stroke > 0 ? `${stroke}px` : '자동';
  el.growValue.textContent = `${el.grow.value}px`;
  el.windowValue.textContent = `±${el.window.value}`;

  const mode = document.querySelector('input[name="mode"]:checked').value;
  show(el.regionTools, mode !== 'auto');
  el.overlay.style.cursor = mode === 'auto' ? 'default' : 'crosshair';
}

/* -------------------------------------------------------------- 워커 다루기 */

function ensureWorker() {
  if (!state.worker) {
    state.worker = new Worker('/clean/worker.js', { type: 'module' });
  }
  return state.worker;
}

/** 워커에 한 번 물어보고 원하는 답을 받을 때까지 기다린다. */
function ask(worker, message, transfer, wanted) {
  return new Promise((resolve, reject) => {
    const collected = [];
    const onMessage = (event) => {
      const data = event.data;
      if (data.type === 'error') {
        stop();
        reject(new Error(data.message));
        return;
      }
      if (data.type === 'ack') collected.push(...data.frames);
      if (data.type === wanted) {
        stop();
        resolve({ ...data, collected });
      }
    };
    const onError = (event) => {
      stop();
      reject(new Error(event.message || '처리 중 문제가 생겼습니다.'));
    };
    const stop = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage(message, transfer || []);
  });
}

async function initWorker() {
  const worker = ensureWorker();
  await ask(worker, {
    type: 'init',
    width: state.output.width,
    height: state.output.height,
    options: currentOptions(),
  }, [], 'ready');
  return worker;
}

/* ------------------------------------------------------------- 영상 불러오기 */

async function useFile(file) {
  cleanup();
  state.file = file;
  el.startBtn.disabled = true;
  el.previewBtn.disabled = true;
  notice(el.resultWarnings, '');
  notice(el.editorNotice, '');
  show(el.resultPanel, false);

  const { video, url } = await loadVideo(file);
  state.video = video;
  state.url = url;
  state.natural = { width: video.videoWidth, height: video.videoHeight };

  el.meta.textContent = '영상 정보를 확인하는 중…';
  show(el.editorPanel, true);
  show(el.pickPanel, false);

  state.duration = await resolveDuration(video);
  state.fps = await detectFps(video);
  if (!(state.duration > 0)) {
    throw new Error('영상 길이를 읽지 못했습니다. mp4로 변환한 뒤 다시 시도해 보세요.');
  }
  applyOutputSize();
  state.frameCount = Math.max(1, Math.round(state.duration * state.fps));

  el.previewBtn.disabled = false;
  el.startBtn.disabled = false;
  updateMeta();
  await drawOriginalAt(Math.min(state.duration * 0.1, Math.max(0, state.duration - 0.1)));
}

function applyOutputSize() {
  const max = Number(el.size.value);
  state.output = fitSize(state.natural.width, state.natural.height, max);
  el.preview.width = state.output.width;
  el.preview.height = state.output.height;
  el.overlay.width = state.output.width;
  el.overlay.height = state.output.height;
  state.reader = new FrameReader(state.video, state.output.width, state.output.height);
  state.preview = null;
  show(el.compareBtn, false);
}

function updateMeta() {
  const { natural, output, fps, duration, frameCount } = state;
  const resized = natural.width !== output.width || natural.height !== output.height;
  const parts = [
    `${natural.width}×${natural.height}`,
    resized ? `→ ${output.width}×${output.height}` : '',
    `${fps}fps`,
    `${formatTime(duration)}`,
    `${frameCount.toLocaleString('ko-KR')}프레임`,
    `${formatSize(state.file.size)}`,
  ].filter(Boolean);
  let text = parts.join(' · ');
  if (frameCount > 5400) text += ' — 길이가 길어 시간이 꽤 걸립니다.';
  el.meta.textContent = text;
}

function scrubTime() {
  return (Number(el.scrub.value) / 100) * Math.max(0, state.duration - 0.05);
}

async function drawOriginalAt(time) {
  if (!state.reader) return;
  const image = await state.reader.atTime(time);
  previewContext.putImageData(image, 0, 0);
  state.preview = null;
  state.showingOriginal = false;
  el.stageBadge.textContent = '원본';
  show(el.compareBtn, false);
  drawOverlay();
  return image;
}

/* ------------------------------------------------------------ 영역 그리기 */

function drawOverlay() {
  const { width, height } = state.output;
  overlayContext.clearRect(0, 0, width, height);

  if (state.preview?.mask && !state.showingOriginal) {
    const mask = state.preview.mask;
    const tint = overlayContext.createImageData(width, height);
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p]) continue;
      const i = p << 2;
      tint.data[i] = 255;
      tint.data[i + 1] = 90;
      tint.data[i + 2] = 60;
      tint.data[i + 3] = 90;
    }
    overlayContext.putImageData(tint, 0, 0);
  }

  const mode = document.querySelector('input[name="mode"]:checked').value;
  if (mode === 'auto') return;

  overlayContext.lineWidth = Math.max(2, Math.round(width / 400));
  overlayContext.strokeStyle = '#ff6b5e';
  overlayContext.fillStyle = 'rgba(255, 107, 94, 0.16)';
  for (const rect of state.rects) {
    const x = rect.x * width;
    const y = rect.y * height;
    const w = rect.w * width;
    const h = rect.h * height;
    overlayContext.fillRect(x, y, w, h);
    overlayContext.strokeRect(x, y, w, h);
  }
  if (dragRect) {
    overlayContext.setLineDash([8, 6]);
    overlayContext.strokeRect(dragRect.x * width, dragRect.y * height, dragRect.w * width, dragRect.h * height);
    overlayContext.setLineDash([]);
  }
}

let dragStart = null;
let dragRect = null;

function pointerPosition(event) {
  const bounds = el.overlay.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
    y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
  };
}

function normalizeRect(a, b) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

el.overlay.addEventListener('pointerdown', (event) => {
  if (document.querySelector('input[name="mode"]:checked').value === 'auto') return;
  el.overlay.setPointerCapture(event.pointerId);
  dragStart = pointerPosition(event);
  dragRect = null;
});

el.overlay.addEventListener('pointermove', (event) => {
  if (!dragStart) return;
  dragRect = normalizeRect(dragStart, pointerPosition(event));
  drawOverlay();
});

el.overlay.addEventListener('pointerup', (event) => {
  if (!dragStart) return;
  const end = pointerPosition(event);
  const rect = normalizeRect(dragStart, end);
  dragStart = null;
  dragRect = null;

  if (rect.w < 0.02 || rect.h < 0.015) {
    // 끌지 않고 눌렀을 때는 그 자리의 영역을 지운다.
    const at = state.rects.findIndex((item) =>
      end.x >= item.x && end.x <= item.x + item.w && end.y >= item.y && end.y <= item.y + item.h);
    if (at >= 0) state.rects.splice(at, 1);
  } else {
    state.rects.push(rect);
  }
  drawOverlay();
});

/* --------------------------------------------------------------- 미리보기 */

async function runPreview() {
  const mode = document.querySelector('input[name="mode"]:checked').value;
  if (mode !== 'auto' && !state.rects.length) {
    notice(el.editorNotice, '먼저 화면 위에서 지울 영역을 드래그해 주세요.', 'error');
    return;
  }

  el.previewBtn.disabled = true;
  el.previewBtn.textContent = '처리 중…';
  try {
    const original = await state.reader.atTime(scrubTime());
    const worker = await initWorker();
    const copy = new Uint8ClampedArray(original.data);
    const answer = await ask(worker, { type: 'preview', buffer: copy.buffer }, [copy.buffer], 'preview');

    const cleaned = new ImageData(new Uint8ClampedArray(answer.buffer), state.output.width, state.output.height);
    state.preview = { original, cleaned, mask: new Uint8Array(answer.mask) };
    state.showingOriginal = false;
    previewContext.putImageData(cleaned, 0, 0);
    el.stageBadge.textContent = '지운 결과';
    show(el.compareBtn, true);
    el.compareBtn.textContent = '원본과 비교';
    drawOverlay();

    const ratio = (answer.maskedPixels / (state.output.width * state.output.height)) * 100;
    notice(
      el.editorNotice,
      answer.maskedPixels
        ? `이 장면에서 화면의 ${ratio.toFixed(1)}%를 지웠습니다. 붉게 표시된 곳이 지운 자리입니다.`
        : '이 장면에서는 지울 글자를 찾지 못했습니다. 감도를 올리거나 영역을 지정해 보세요.'
    );
  } catch (error) {
    notice(el.editorNotice, `미리보기에 실패했습니다: ${error.message}`, 'error');
  } finally {
    el.previewBtn.disabled = false;
    el.previewBtn.textContent = '이 장면으로 미리보기';
  }
}

function toggleCompare() {
  if (!state.preview) return;
  state.showingOriginal = !state.showingOriginal;
  previewContext.putImageData(state.showingOriginal ? state.preview.original : state.preview.cleaned, 0, 0);
  el.stageBadge.textContent = state.showingOriginal ? '원본' : '지운 결과';
  el.compareBtn.textContent = state.showingOriginal ? '지운 결과 보기' : '원본과 비교';
  drawOverlay();
}

/* ------------------------------------------------------------ 전체 처리하기 */

async function run() {
  const mode = document.querySelector('input[name="mode"]:checked').value;
  if (mode !== 'auto' && !state.rects.length) {
    notice(el.editorNotice, '먼저 화면 위에서 지울 영역을 드래그해 주세요.', 'error');
    return;
  }

  state.running = true;
  state.cancelled = false;
  show(el.progressPanel, true);
  show(el.resultPanel, false);
  show(el.resultVideo, false);
  notice(el.editorNotice, '');
  el.startBtn.disabled = true;
  el.previewBtn.disabled = true;
  el.progressFill.style.width = '0%';
  el.progressText.textContent = '준비 중…';

  const warnings = [];
  let writer = null;

  try {
    const worker = await initWorker();
    const { width, height } = state.output;
    writer = await VideoWriter.create({
      width,
      height,
      fps: state.fps,
      bitrate: suggestBitrate(width, height, state.fps, Number(el.quality.value)),
    });

    const started = performance.now();
    let written = 0;

    const writeAll = async (frames) => {
      for (const frame of frames) {
        await writer.add({ data: new Uint8ClampedArray(frame.buffer) }, frame.index);
        written++;
      }
    };

    for (let index = 0; index < state.frameCount; index++) {
      if (state.cancelled) break;
      const image = await state.reader.at(index, state.fps);
      const buffer = image.data.buffer;
      const answer = await ask(worker, { type: 'push', index, buffer }, [buffer], 'ack');
      await writeAll(answer.collected);

      const done = index + 1;
      const ratio = done / state.frameCount;
      const elapsed = (performance.now() - started) / 1000;
      const left = ratio > 0.01 ? (elapsed / ratio) * (1 - ratio) : NaN;
      el.progressFill.style.width = `${(ratio * 100).toFixed(1)}%`;
      el.progressText.textContent =
        `${done.toLocaleString('ko-KR')} / ${state.frameCount.toLocaleString('ko-KR')} 프레임 · ` +
        `${(ratio * 100).toFixed(0)}% · 남은 시간 약 ${formatTime(left)}`;
    }

    if (state.cancelled) throw new Error('중단했습니다.');

    el.progressText.textContent = '마무리하는 중…';
    const tail = await ask(worker, { type: 'flush' }, [], 'done');
    await writeAll(tail.collected);

    if (el.keepAudio.checked) {
      el.progressText.textContent = '소리를 옮기는 중…';
      const audio = await attachAudio(writer.muxer, state.file);
      if (!audio.added && audio.reason) warnings.push(audio.reason);
    }

    el.progressText.textContent = '파일을 만드는 중…';
    const bytes = await writer.finish();
    writer = null;

    const blob = new Blob([bytes], { type: 'video/mp4' });
    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
    state.resultUrl = URL.createObjectURL(blob);

    el.resultVideo.src = state.resultUrl;
    show(el.resultVideo, true);
    el.downloadLink.href = state.resultUrl;
    el.downloadLink.download = state.file.name.replace(/\.[^.]+$/, '') + '-정리.mp4';
    el.resultMeta.textContent =
      `${state.output.width}×${state.output.height} · ${written.toLocaleString('ko-KR')}프레임 · ` +
      `${formatSize(blob.size)} · 처리 시간 ${formatTime((performance.now() - started) / 1000)}`;

    const stats = tail.stats;
    if (stats && stats.maskedPixels === 0) {
      warnings.push('지울 글자를 찾지 못해 화면이 그대로입니다. 감도를 올리거나 영역을 지정해 보세요.');
    } else if (stats && stats.temporalPixels / stats.maskedPixels < 0.2) {
      warnings.push('앞뒤 프레임에서 배경을 거의 찾지 못해 주변 색으로 메웠습니다. 배경이 멈춰 있는 영상에서는 자국이 남을 수 있습니다.');
    }
    notice(el.resultWarnings, warnings.join(' '));
    show(el.resultPanel, true);
  } catch (error) {
    notice(el.resultWarnings, state.cancelled ? '처리를 중단했습니다.' : `처리에 실패했습니다: ${error.message}`, 'error');
    show(el.resultPanel, true);
  } finally {
    if (writer) {
      try { writer.encoder.close(); } catch { /* 이미 닫혔으면 넘어간다 */ }
    }
    if (state.cancelled && state.worker) {
      state.worker.terminate();
      state.worker = null;
    }
    state.running = false;
    show(el.progressPanel, false);
    el.startBtn.disabled = false;
    el.previewBtn.disabled = false;
  }
}

/* --------------------------------------------------------------- 뒷정리 */

function cleanup() {
  if (state.url) {
    URL.revokeObjectURL(state.url);
    state.url = null;
  }
  if (state.video) {
    state.video.removeAttribute('src');
    state.video.load();
    state.video = null;
  }
  if (state.worker) {
    state.worker.terminate();
    state.worker = null;
  }
  state.preview = null;
  state.reader = null;
}

/* ----------------------------------------------------------------- 연결 */

el.file.addEventListener('change', () => {
  const file = el.file.files?.[0];
  if (file) useFile(file).catch((error) => {
    notice(el.editorNotice, error.message, 'error');
    show(el.editorPanel, true);
    show(el.pickPanel, true);
  });
});

['dragenter', 'dragover'].forEach((type) => el.drop.addEventListener(type, (event) => {
  event.preventDefault();
  el.drop.classList.add('over');
}));
['dragleave', 'drop'].forEach((type) => el.drop.addEventListener(type, (event) => {
  event.preventDefault();
  el.drop.classList.remove('over');
}));
el.drop.addEventListener('drop', (event) => {
  const file = event.dataTransfer?.files?.[0];
  if (file) useFile(file).catch((error) => notice(el.editorNotice, error.message, 'error'));
});

el.scrub.addEventListener('change', () => {
  drawOriginalAt(scrubTime()).catch(() => {});
});

el.previewBtn.addEventListener('click', runPreview);
el.compareBtn.addEventListener('click', toggleCompare);
el.startBtn.addEventListener('click', run);
el.cancelBtn.addEventListener('click', () => {
  state.cancelled = true;
  el.progressText.textContent = '중단하는 중…';
});

el.resetBtn.addEventListener('click', () => {
  cleanup();
  state.rects = [];
  el.file.value = '';
  show(el.editorPanel, false);
  show(el.resultPanel, false);
  show(el.pickPanel, true);
});

el.againBtn.addEventListener('click', () => {
  show(el.resultPanel, false);
  el.editorPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

el.presetBottom.addEventListener('click', () => {
  state.rects.push({ x: 0.04, y: 0.74, w: 0.92, h: 0.22 });
  drawOverlay();
});
el.presetTop.addEventListener('click', () => {
  state.rects.push({ x: 0.04, y: 0.04, w: 0.92, h: 0.2 });
  drawOverlay();
});
el.clearRegions.addEventListener('click', () => {
  state.rects = [];
  drawOverlay();
});

for (const input of [el.sensitivity, el.stroke, el.grow, el.window]) {
  input.addEventListener('input', refreshLabels);
}
for (const input of document.querySelectorAll('input[name="mode"]')) {
  input.addEventListener('change', () => {
    refreshLabels();
    drawOverlay();
  });
}
el.size.addEventListener('change', () => {
  if (!state.video) return;
  applyOutputSize();
  updateMeta();
  drawOriginalAt(scrubTime()).catch(() => {});
});

window.addEventListener('beforeunload', (event) => {
  if (!state.running) return;
  event.preventDefault();
  event.returnValue = '';
});

/* --------------------------------------------------------------- 시작 */

refreshLabels();
const support = checkSupport();
if (!support.ok) {
  notice(
    el.unsupported,
    '이 브라우저에서는 영상 저장을 지원하지 않습니다(WebCodecs 필요). ' +
    '크롬·엣지 최신 버전이나 사파리 17 이상에서 열어 주세요.',
    'error'
  );
  el.file.disabled = true;
}
