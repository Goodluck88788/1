// 유튜브에서 영상 정보와 자막을 가져온다.

const INNERTUBE_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const INNERTUBE_URL = `https://www.youtube.com/youtubei/v1/player?key=${INNERTUBE_KEY}&prettyPrint=false`;
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const CLIENTS = [
  { clientName: 'WEB', clientVersion: '2.20240726.00.00' },
  { clientName: 'ANDROID', clientVersion: '19.29.37', androidSdkVersion: 30 },
  { clientName: 'IOS', clientVersion: '19.29.1' },
  { clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0' },
];

export class TranscriptError extends Error {
  constructor(message, code = 'TRANSCRIPT_ERROR', status = 400) {
    super(message);
    this.name = 'TranscriptError';
    this.code = code;
    this.status = status;
  }
}

/** 유튜브 주소나 ID 문자열에서 영상 ID(11자)를 뽑아낸다. */
export function parseVideoId(input) {
  const value = String(input ?? '').trim();
  if (!value) return null;
  if (/^[\w-]{11}$/.test(value)) return value;

  let url;
  try {
    url = new URL(value.startsWith('http') ? value : `https://${value}`);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');
  const allowed = ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'music.youtube.com'];
  if (!allowed.includes(host)) return null;

  if (host === 'youtu.be') {
    const id = url.pathname.slice(1).split('/')[0];
    return /^[\w-]{11}$/.test(id) ? id : null;
  }

  const queryId = url.searchParams.get('v');
  if (queryId && /^[\w-]{11}$/.test(queryId)) return queryId;

  const match = url.pathname.match(/\/(shorts|embed|live|v)\/([\w-]{11})/);
  return match ? match[2] : null;
}

async function requestJson(url, init, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function requestText(url, init, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** InnerTube player API로 재생 정보를 받아 온다. */
async function fetchPlayerResponse(videoId, lang) {
  for (const client of CLIENTS) {
    const payload = {
      videoId,
      contentCheckOk: true,
      racyCheckOk: true,
      context: {
        client: { hl: lang, gl: 'KR', ...client },
      },
    };
    const data = await requestJson(INNERTUBE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept-Language': `${lang},en;q=0.8`,
        'User-Agent': DESKTOP_UA,
        Origin: 'https://www.youtube.com',
      },
      body: JSON.stringify(payload),
    });
    if (data?.captions?.playerCaptionsTracklistRenderer?.captionTracks?.length) return data;
    if (data?.videoDetails && !data.captions) continue;
  }
  return null;
}

/** InnerTube가 막히면 시청 페이지에서 직접 긁어 온다. */
async function fetchPlayerResponseFromWatchPage(videoId, lang) {
  const html = await requestText(`https://www.youtube.com/watch?v=${videoId}&hl=${lang}`, {
    headers: {
      'User-Agent': DESKTOP_UA,
      'Accept-Language': `${lang},en;q=0.8`,
      Cookie: 'CONSENT=YES+cb; SOCS=CAI',
    },
  });
  if (!html) return null;

  const marker = 'ytInitialPlayerResponse = ';
  const start = html.indexOf(marker);
  if (start < 0) return null;

  // 중괄호 짝을 세어 JSON 부분만 잘라 낸다.
  let depth = 0;
  let inString = false;
  let escaped = false;
  const from = start + marker.length;
  for (let i = from; i < html.length; i += 1) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(from, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function pickTrack(tracks, lang) {
  const normalized = (code) => String(code || '').toLowerCase().split('-')[0];
  const wanted = normalized(lang);
  return (
    tracks.find((track) => normalized(track.languageCode) === wanted && track.kind !== 'asr') ||
    tracks.find((track) => normalized(track.languageCode) === wanted) ||
    tracks.find((track) => track.kind !== 'asr') ||
    tracks[0]
  );
}

function decodeEntities(text) {
  return String(text)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function parseJson3(data) {
  const events = data?.events || [];
  const segments = [];
  for (const event of events) {
    if (!event.segs) continue;
    const text = event.segs.map((seg) => seg.utf8 || '').join('').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    segments.push({
      start: (event.tStartMs ?? 0) / 1000,
      duration: (event.dDurationMs ?? 0) / 1000,
      text,
    });
  }
  return segments;
}

function parseTimedTextXml(xml) {
  const segments = [];
  const pattern = /<text([^>]*)>([\s\S]*?)<\/text>/g;
  let match;
  while ((match = pattern.exec(xml)) !== null) {
    const attributes = match[1];
    const start = Number((attributes.match(/start="([\d.]+)"/) || [])[1] || 0);
    const duration = Number((attributes.match(/dur="([\d.]+)"/) || [])[1] || 0);
    const text = decodeEntities(decodeEntities(match[2].replace(/<[^>]+>/g, ' '))).replace(/\s+/g, ' ').trim();
    if (text) segments.push({ start, duration, text });
  }
  return segments;
}

async function fetchTrackSegments(track, translateTo) {
  const base = track.baseUrl.startsWith('http') ? track.baseUrl : `https://www.youtube.com${track.baseUrl}`;
  const url = new URL(base);
  url.searchParams.set('fmt', 'json3');
  if (translateTo) url.searchParams.set('tlang', translateTo);

  const headers = { 'User-Agent': DESKTOP_UA };
  const json = await requestJson(url.toString(), { headers });
  if (json) {
    const segments = parseJson3(json);
    if (segments.length) return segments;
  }

  url.searchParams.delete('fmt');
  const xml = await requestText(url.toString(), { headers });
  if (xml) {
    const segments = parseTimedTextXml(xml);
    if (segments.length) return segments;
  }
  return [];
}

/**
 * 영상 정보와 자막을 함께 가져온다.
 * @returns {{meta: object, segments: Array, track: object, tracks: Array}}
 */
export async function fetchTranscript(videoId, { lang = 'ko', translateTo = null } = {}) {
  let player = await fetchPlayerResponse(videoId, lang);
  if (!player?.captions) {
    player = (await fetchPlayerResponseFromWatchPage(videoId, lang)) || player;
  }

  if (!player) {
    throw new TranscriptError(
      '유튜브에서 영상 정보를 가져오지 못했습니다. 주소를 다시 확인하거나, 자막을 직접 붙여넣어 주세요.',
      'FETCH_FAILED',
      502
    );
  }

  const status = player.playabilityStatus?.status;
  if (status && !['OK', 'LIVE_STREAM_OFFLINE'].includes(status)) {
    const reason = player.playabilityStatus?.reason || '재생할 수 없는 영상입니다.';
    throw new TranscriptError(`영상을 열 수 없습니다: ${reason}`, 'NOT_PLAYABLE', 400);
  }

  const details = player.videoDetails || {};
  const meta = {
    videoId,
    title: details.title || '제목 없음',
    author: details.author || '',
    duration: Number(details.lengthSeconds || 0),
    thumbnail: details.thumbnail?.thumbnails?.slice(-1)[0]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    url: `https://www.youtube.com/watch?v=${videoId}`,
  };

  const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  if (!tracks.length) {
    throw new TranscriptError(
      '이 영상에는 사용할 수 있는 자막이 없습니다. 자동 자막이 꺼져 있거나 비공개일 수 있습니다. 자막을 직접 붙여넣어 주세요.',
      'NO_CAPTIONS',
      404
    );
  }

  const track = pickTrack(tracks, lang);
  const segments = await fetchTrackSegments(track, translateTo);
  if (!segments.length) {
    throw new TranscriptError(
      '자막 파일을 내려받지 못했습니다. 잠시 후 다시 시도하거나 자막을 직접 붙여넣어 주세요.',
      'EMPTY_TRANSCRIPT',
      502
    );
  }

  return {
    meta,
    segments,
    track: {
      language: track.languageCode,
      name: track.name?.simpleText || track.name?.runs?.[0]?.text || track.languageCode,
      auto: track.kind === 'asr',
    },
    tracks: tracks.map((item) => ({
      language: item.languageCode,
      name: item.name?.simpleText || item.name?.runs?.[0]?.text || item.languageCode,
      auto: item.kind === 'asr',
    })),
  };
}

/** 사용자가 직접 붙여넣은 자막 텍스트를 조각 배열로 바꾼다. SRT/VTT도 받는다. */
export function parsePastedTranscript(raw) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  const timePattern = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?/;
  const lines = text.split('\n');
  const segments = [];
  let pending = null;

  const toSeconds = (match) => {
    const [, hours, minutes, seconds, millis] = match;
    return (
      Number(hours || 0) * 3600 +
      Number(minutes || 0) * 60 +
      Number(seconds || 0) +
      Number(millis || 0) / 1000
    );
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^WEBVTT/i.test(trimmed) || /^\d+$/.test(trimmed)) continue;

    const range = trimmed.match(/^(.+?)\s*-->\s*(.+)$/);
    if (range) {
      const startMatch = range[1].match(timePattern);
      if (startMatch) {
        if (pending) segments.push(pending);
        pending = { start: toSeconds(startMatch), duration: 0, text: '' };
      }
      continue;
    }

    const leading = trimmed.match(new RegExp(`^\\[?(${timePattern.source})\\]?\\s+(.*)$`));
    if (leading) {
      if (pending) segments.push(pending);
      const startMatch = leading[1].match(timePattern);
      pending = { start: toSeconds(startMatch), duration: 0, text: leading[leading.length - 1] || '' };
      continue;
    }

    if (pending) pending.text = `${pending.text} ${trimmed}`.trim();
    else pending = { start: 0, duration: 0, text: trimmed };
  }
  if (pending) segments.push(pending);

  return segments.filter((segment) => segment.text.trim());
}
