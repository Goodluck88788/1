// 화면 동작: 입력 → /api/document 호출 → 문서 렌더링 · 내보내기

const $ = (id) => document.getElementById(id);

const form = $('form');
const statusEl = $('status');
const errorEl = $('error');
const warningsEl = $('warnings');
const resultEl = $('result');
const views = {
  document: $('documentView'),
  markdown: $('markdownView'),
  raw: $('rawView'),
};

let current = null;

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}

function setBusy(busy, message = '') {
  $('submit').disabled = busy;
  statusEl.hidden = !busy;
  statusEl.textContent = message;
}

function showError(message) {
  errorEl.hidden = !message;
  errorEl.textContent = message || '';
}

function showWarnings(list) {
  if (!list?.length) {
    warningsEl.hidden = true;
    warningsEl.innerHTML = '';
    return;
  }
  warningsEl.hidden = false;
  const items = list.map((item) => {
    const li = document.createElement('li');
    li.textContent = item;
    return li;
  });
  const ul = document.createElement('ul');
  ul.append(...items);
  warningsEl.replaceChildren(ul);
}

function timestampLink(seconds, videoId) {
  const label = formatTime(seconds);
  if (!videoId) {
    const span = document.createElement('span');
    span.className = 'stamp';
    span.textContent = label;
    return span;
  }
  const link = document.createElement('a');
  link.className = 'stamp';
  link.href = `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(seconds)}s`;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = label;
  link.title = '이 부분부터 영상 보기';
  return link;
}

function renderDocument(data) {
  const { document: doc, meta } = data;
  const root = views.document;
  root.replaceChildren();

  const title = document.createElement('h1');
  title.className = 'doc-title';
  title.textContent = doc.title;
  root.append(title);

  const source = document.createElement('p');
  source.className = 'hint';
  const parts = [meta.author, meta.duration ? `길이 ${formatTime(meta.duration)}` : '', doc.trackName].filter(Boolean);
  source.textContent = parts.join(' · ');
  root.append(source);

  if (doc.summary) {
    const heading = document.createElement('h3');
    heading.textContent = '요약';
    const summary = document.createElement('p');
    summary.className = 'summary';
    summary.textContent = doc.summary;
    root.append(heading, summary);
  }

  if (doc.keywords?.length) {
    const list = document.createElement('ul');
    list.className = 'keywords';
    for (const keyword of doc.keywords) {
      const item = document.createElement('li');
      item.textContent = keyword;
      list.append(item);
    }
    root.append(list);
  }

  const showStamps = $('includeTimestamps').checked;

  for (const section of doc.sections) {
    const heading = document.createElement('h2');
    heading.textContent = section.heading;
    root.append(heading);

    for (const paragraph of section.paragraphs) {
      const p = document.createElement('p');
      if (showStamps) p.append(timestampLink(paragraph.start, meta.videoId));
      p.append(document.createTextNode(paragraph.text));
      root.append(p);
    }
  }

  views.markdown.textContent = data.markdown;
  views.raw.textContent = data.rawTranscript?.text || '';

  const thumb = $('thumb');
  if (meta.thumbnail) {
    thumb.src = meta.thumbnail;
    thumb.hidden = false;
  } else {
    thumb.hidden = true;
  }
  $('metaTitle').textContent = meta.title || doc.title;
  $('metaSub').textContent = [meta.author, meta.url].filter(Boolean).join(' · ');
  $('metaStats').textContent =
    `자막 ${data.stats.segments.toLocaleString()}조각 · 문장 ${data.stats.sentences.toLocaleString()}개 · ` +
    `${data.stats.characters.toLocaleString()}자 · ${data.engine === 'ai' ? 'AI 다듬기 적용' : '규칙 기반 변환'}`;

  resultEl.hidden = false;
}

function activeText() {
  if (!current) return '';
  const view = document.querySelector('.tab.is-active')?.dataset.view || 'document';
  if (view === 'markdown') return current.markdown;
  if (view === 'raw') return current.rawTranscript?.text || '';
  return current.text;
}

function download(filename, content) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFilename(title) {
  return (title || '문서').replace(/[\\/:*?"<>|]/g, '').slice(0, 60).trim() || '문서';
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('');
  showWarnings([]);

  const url = $('url').value.trim();
  const transcript = $('transcript').value.trim();
  if (!url && !transcript) {
    showError('유튜브 주소를 입력하거나 자막을 붙여넣어 주세요.');
    return;
  }

  const payload = {
    url,
    transcript,
    options: {
      dropFillers: $('dropFillers').checked,
      convertEndings: $('convertEndings').checked,
      strict: $('strict').checked,
      includeTimestamps: $('includeTimestamps').checked,
      useAI: $('useAI').checked,
      sectionMinutes: Number($('sectionMinutes').value),
      paragraphSentences: Number($('paragraphSentences').value),
      lang: $('lang').value,
    },
  };

  setBusy(true, payload.options.useAI ? 'AI로 다듬는 중입니다. 영상 길이에 따라 1~2분 걸릴 수 있습니다…' : '자막을 가져와 정리하는 중입니다…');
  try {
    const response = await fetch('/api/document', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '요청에 실패했습니다.');

    current = data;
    renderDocument(data);
    showWarnings(data.warnings);
    resultEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    current = null;
    resultEl.hidden = true;
    showError(error.message);
  } finally {
    setBusy(false);
  }
});

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((item) => item.classList.toggle('is-active', item === tab));
    for (const [name, element] of Object.entries(views)) element.hidden = name !== tab.dataset.view;
  });
});

$('copyBtn').addEventListener('click', async () => {
  const text = activeText();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    setBusy(false);
    statusEl.hidden = false;
    statusEl.textContent = '클립보드에 복사했습니다.';
    setTimeout(() => { statusEl.hidden = true; }, 2000);
  } catch {
    showError('복사에 실패했습니다. 텍스트를 직접 선택해 복사해 주세요.');
  }
});

$('mdBtn').addEventListener('click', () => {
  if (current) download(`${safeFilename(current.document.title)}.md`, current.markdown);
});
$('txtBtn').addEventListener('click', () => {
  if (current) download(`${safeFilename(current.document.title)}.txt`, current.text);
});
$('printBtn').addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((item) => item.classList.toggle('is-active', item.dataset.view === 'document'));
  for (const [name, element] of Object.entries(views)) element.hidden = name !== 'document';
  window.print();
});

// AI 다듬기 사용 가능 여부를 서버에 물어본다.
(async () => {
  try {
    const config = await fetch('/api/config').then((response) => response.json());
    const hint = $('aiHint');
    if (config.ai) {
      hint.textContent = `${config.model}로 문장을 다시 씁니다`;
    } else {
      hint.textContent = 'ANTHROPIC_API_KEY를 설정하면 사용할 수 있습니다';
      $('useAI').disabled = true;
    }
  } catch {
    $('aiHint').textContent = '상태를 확인하지 못했습니다';
  }
})();
