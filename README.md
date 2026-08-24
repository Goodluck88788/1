# 유튜브 스크립트 → 문어체 문서

유튜브 영상 주소를 넣으면 자막을 가져와서 **구어체 말투를 문어체(-다체)로 바꾸고 문서 형식으로 정리**해 주는 웹앱입니다.

```
유튜브 주소 → 자막 추출 → 잡음/군말 정리 → 문장 분리 → 문어체 변환 → 문단·구간 구성 → 문서(화면 / 마크다운 / 텍스트 / PDF)
```

## 빠른 시작

```bash
npm install
npm start          # http://localhost:3000
```

AI 다듬기까지 쓰려면 키를 넣고 실행합니다. (선택)

```bash
cp .env.example .env      # ANTHROPIC_API_KEY 입력
ANTHROPIC_API_KEY=sk-ant-... npm start
```

## 기능

- **자막 자동 추출** — `watch?v=`, `youtu.be/`, `/shorts/`, `/embed/`, `/live/` 형태의 주소를 모두 인식합니다. 수동 자막이 있으면 수동 자막을, 없으면 자동 생성 자막을 사용합니다.
- **문어체 변환(규칙 기반, 키 없이 동작)**
  - 군말 정리: `어`, `음`, `그`, `뭐`, `이제`, `막` 등
  - 구어 어휘 교체: `근데 → 그런데`, `되게 → 매우`, `이런 거 → 이러한 것`, `왜냐면 → 왜냐하면`
  - 종결어미 변환: `~합니다/~해요/~죠/~거든요/~네요 → ~한다/~다`
  - 강한 정리(선택): `제가 → 필자는`, `진짜 → 매우`, `좀 → 다소`
- **AI 다듬기(선택)** — `ANTHROPIC_API_KEY`가 있으면 Claude가 문단을 다시 쓰고, 내용 기반 소제목·요약·키워드를 붙입니다. 실패한 구간은 규칙 기반 결과로 자동 대체합니다.
- **문서 구성** — 3분 단위 구간, 4문장 단위 문단, 각 문단 앞의 타임스탬프(클릭하면 그 지점부터 영상 재생).
- **내보내기** — 복사 · `.md` · `.txt` · 인쇄(PDF).
- **자막 직접 붙여넣기** — 자막을 못 가져오는 환경에서는 SRT / VTT / `00:12 문장` 형식을 직접 넣어 같은 문서를 만들 수 있습니다.

## 구조

| 파일 | 역할 |
| --- | --- |
| `server.js` | Express 서버, `/api/document`, `/api/config` |
| `src/youtube.js` | 영상 ID 파싱, 자막 추출(InnerTube → 시청 페이지 순서), 붙여넣은 자막 파싱 |
| `src/transcript.js` | 자막 잡음 제거, 중복 제거, 시각 대응표, 문장 분리 |
| `src/formalize.js` | 구어체 → 문어체 변환 규칙 |
| `src/hangul.js` | 한글 음절 분해/조합 (종결어미 변환용) |
| `src/document.js` | 문단·구간 구성, 마크다운/텍스트 변환 |
| `src/llm.js` | 선택적 Claude 다듬기 (`claude-opus-5`) |
| `public/` | 화면 (HTML/CSS/JS, 빌드 도구 없음) |

## API

`POST /api/document`

```jsonc
{
  "url": "https://www.youtube.com/watch?v=VIDEO_ID",
  "transcript": "",              // 값이 있으면 이 자막을 사용한다
  "options": {
    "dropFillers": true,         // 군말 제거
    "convertEndings": true,      // 종결어미 -다체 변환
    "strict": false,             // 1인칭·강조어까지 정리
    "includeTimestamps": true,
    "sectionMinutes": 3,         // 0이면 구간을 나누지 않는다
    "paragraphSentences": 4,
    "useAI": false,
    "lang": "ko"
  }
}
```

응답에는 `document`(구조화된 문서), `markdown`, `text`, `rawTranscript`, `stats`, `warnings`가 담깁니다.

`GET /api/config` — AI 다듬기 사용 가능 여부와 기본 옵션을 알려 줍니다.

## 테스트

```bash
npm test
```

## 알아 둘 점

- **자막이 없는 영상은 변환할 수 없습니다.** 자동 자막도 꺼져 있으면 추출이 실패하며, 이때는 자막 직접 붙여넣기를 사용하세요.
- **유튜브 접근이 막힌 환경**(사내 프록시, 네트워크 정책 등)에서는 자막 추출이 실패합니다. 서버가 유튜브에 직접 요청하기 때문입니다.
- **규칙 기반 변환은 완벽하지 않습니다.** 확신이 없는 어미는 일부러 원문 그대로 둡니다(예: `빨라요`). 더 자연스러운 결과가 필요하면 AI 다듬기를 켜세요.
- 자동 생성 자막에는 오탈자가 섞일 수 있으므로 중요한 문서는 검토 후 사용하세요.
