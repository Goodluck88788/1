// 브라우저에서 영상 파일을 프레임 단위로 꺼내는 모듈.
// 재생 중 화면을 훔치는 방식은 처리 속도가 재생 속도를 못 따라가면 프레임을 놓친다.
// 그래서 시각을 하나씩 지정해 seek 하며 확실하게 한 장씩 가져온다.

const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120];

/** 파일을 <video>에 물리고 크기·길이를 읽는다. */
export function loadVideo(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.src = url;

    const fail = () => {
      URL.revokeObjectURL(url);
      reject(new Error('이 영상은 브라우저가 열지 못했습니다. mp4(H.264) 파일로 바꿔서 다시 시도해 보세요.'));
    };
    video.addEventListener('error', fail, { once: true });
    video.addEventListener('loadedmetadata', () => {
      if (!video.videoWidth || !video.videoHeight) {
        fail();
        return;
      }
      resolve({ video, url });
    }, { once: true });
  });
}

/** 원하는 시각으로 이동하고 화면이 그 시각으로 바뀔 때까지 기다린다. */
export function seek(video, time) {
  const target = Math.max(0, Math.min(time, Math.max(0, video.duration - 1e-3)));
  if (Math.abs(video.currentTime - target) < 1e-4 && video.readyState >= 2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => {
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', failed);
      resolve();
    };
    const failed = () => {
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', failed);
      reject(new Error('영상을 읽는 중 문제가 생겼습니다.'));
    };
    video.addEventListener('seeked', done);
    video.addEventListener('error', failed);
    video.currentTime = target;
  });
}

/**
 * 재생 길이를 알아낸다.
 * 화면 녹화 파일(webm)처럼 길이가 기록되지 않은 영상은 duration이 Infinity로 나온다.
 * 이럴 때는 아주 뒤로 한 번 보내면 브라우저가 실제 길이를 계산해 준다.
 */
export function resolveDuration(video) {
  if (Number.isFinite(video.duration) && video.duration > 0) return Promise.resolve(video.duration);

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener('durationchange', check);
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      video.currentTime = 0;
      resolve(duration);
    };
    const check = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) finish();
    };
    const timer = setTimeout(finish, 4000);
    video.addEventListener('durationchange', check);
    video.currentTime = 1e7;
  });
}

/** 흔히 쓰는 프레임 수에 가까우면 그 값으로 맞춘다(29.97 같은 값을 살리기 위함). */
export function snapFps(value) {
  if (!Number.isFinite(value) || value <= 0) return 30;
  let best = value;
  let bestGap = Infinity;
  for (const candidate of COMMON_FPS) {
    const gap = Math.abs(candidate - value) / candidate;
    if (gap < bestGap) {
      bestGap = gap;
      best = candidate;
    }
  }
  return bestGap <= 0.03 ? best : Math.round(value * 1000) / 1000;
}

/** 잠깐 재생해 보고 프레임 간격을 재서 초당 프레임 수를 알아낸다. */
export async function detectFps(video, fallback = 30) {
  if (typeof video.requestVideoFrameCallback !== 'function') return fallback;

  return new Promise((resolve) => {
    const gaps = [];
    let previous = null;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      video.pause();
      clearTimeout(timer);
      if (gaps.length < 3) {
        resolve(fallback);
        return;
      }
      gaps.sort((a, b) => a - b);
      const middle = gaps[gaps.length >> 1];
      resolve(middle > 0 ? snapFps(1 / middle) : fallback);
    };

    const timer = setTimeout(finish, 4000);
    const step = (now, meta) => {
      if (previous !== null) {
        const gap = meta.mediaTime - previous;
        if (gap > 0.0005 && gap < 0.5) gaps.push(gap);
      }
      previous = meta.mediaTime;
      if (gaps.length >= 12) {
        finish();
        return;
      }
      video.requestVideoFrameCallback(step);
    };

    video.muted = true;
    video.currentTime = 0;
    video.play().then(() => video.requestVideoFrameCallback(step)).catch(finish);
  });
}

/** 지정한 크기로 프레임을 한 장씩 꺼내 준다. */
export class FrameReader {
  constructor(video, width, height) {
    this.video = video;
    this.width = width;
    this.height = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.context = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  }

  /** 프레임 번호에 해당하는 화면을 가져온다. 프레임 한가운데 시각을 찍어야 안정적이다. */
  async at(index, fps) {
    await seek(this.video, (index + 0.5) / fps);
    this.context.drawImage(this.video, 0, 0, this.width, this.height);
    return this.context.getImageData(0, 0, this.width, this.height);
  }

  async atTime(time) {
    await seek(this.video, time);
    this.context.drawImage(this.video, 0, 0, this.width, this.height);
    return this.context.getImageData(0, 0, this.width, this.height);
  }
}

/** 긴 변이 maxSize를 넘지 않도록 줄인 크기(짝수로 맞춘다 — H.264가 홀수 크기를 싫어한다). */
export function fitSize(width, height, maxSize) {
  const scale = maxSize > 0 ? Math.min(1, maxSize / Math.max(width, height)) : 1;
  const even = (value) => Math.max(2, Math.round(value * scale / 2) * 2);
  return { width: even(width), height: even(height) };
}
