# WATCH POC

WATCH는 SSD 불량 분석 시나리오를 상태 중심 LangGraph 에이전트로 검증하는 POC다. 이 버전은 Express 서버 하나와 단일 `index.html`만 사용하며, `thread_id`별 세션 메모리를 `MemorySaver`로 유지한다.

## 화면 예시

![WATCH grounded report 화면](./watch-grounded-report-viewport.png)

## 구성

- `server.js`: 서버 부트스트랩 엔트리포인트
- `index.html`: 단일 파일 채팅 UI
- `package.json`: 실행 스크립트와 의존성 정의
- `src/app.js`: Express 앱 생성과 HTTP 경계
- `src/catalog.js`: 제품/불량/상태 기준 카탈로그와 근거 계산
- `src/graph.js`: LangGraph 노드와 조건부 라우팅
- `src/state.js`: LangGraph state 정의
- `src/lib/async-policy.js`: 타임아웃/재시도 정책 실행기
- `src/lib/*`: 메시지/상태/reasoning 헬퍼
- `src/config.js`, `src/schemas.js`: 설정과 스키마 정의

## 핵심 설계

- 상태 필드: `Product`, `Defect`, `Firmware`, `Dump`, `Slot`
- 메모리 유지: `thread_id`별 `MemorySaver` 체크포인트
- 그래프 경로: `extractor -> validator -> grounder -> ask_info | analyst`
- 근거 계층: 로컬 제품/불량 카탈로그 기반 `grounding` 계산
- 언어 정책: 사용자 응답은 항상 한국어
- 구현 언어: 순수 JavaScript ESM
- UI 레이아웃: 사이드바 + 풀스크린 채팅 워크스페이스

## 사전 준비

1. Node.js 20 이상
2. Ollama 실행
3. 아래 모델 설치

```bash
ollama pull qwen3.5:latest
```

기본 Ollama 주소는 `http://127.0.0.1:11434`다. 다르면 `OLLAMA_BASE_URL` 환경변수로 바꾼다.

## 설치 및 실행

```bash
npm install
npm run start
```

개발 중 자동 재시작:

```bash
npm run dev
```

브라우저에서 `http://localhost:3000`으로 접속한다.

## 동작 방식

1. 클라이언트는 `localStorage`에 `watch_thread_id`를 저장한다.
2. `/chat` 요청마다 `thread_id`와 사용자 메시지를 보낸다.
3. LangGraph는 `extractor -> validator -> grounder -> ask_info|analyst` 순서로 실행된다.
4. `extractor`는 Product, Defect, Firmware, Dump, Slot 다섯 필드만 부분 업데이트한다.
5. `validator`는 누락 필드를 계산하고 매 턴 `console.table()`로 상태를 출력한다.
6. `grounder`는 현재 필드를 로컬 카탈로그와 대조해 제품 매칭, 불량 매칭, Firmware baseline, Slot 범위, Dump 확보 상태를 계산한다.
7. 누락 필드가 있으면 `ask_info`가 템플릿 응답과 함께 카탈로그 기반 힌트를 반환한다.
8. 다섯 필드가 모두 있으면 `analyst`가 카탈로그 근거를 포함한 분석 리포트를 생성한다.

## 레이아웃 원칙

- 채팅 화면은 `100vh` 기반 풀스크린 레이아웃으로 동작한다.
- 좌측 사이드바에는 thread 정보, 실시간 필드 상태, 분석 근거, 지원 카탈로그, 동작 규칙만 배치한다.
- 우측 워크스페이스는 헤더, 스크롤 가능한 대화 로그, 하단 입력창의 3행 구조다.
- 모바일에서는 사이드바가 상단 카드로 접히고 채팅 영역이 나머지 높이를 전부 사용한다.

## 내부 상태 모델

서버 내부 LangGraph state는 아래 키를 사용한다.

- `messages`: 최근 대화 이력
- `Product`, `Defect`, `Firmware`, `Dump`, `Slot`: 필수 수집 필드
- `missingFields`: 현재 누락 필드 배열
- `isReady`: 분석 가능 여부
- `catalogContext`: 제품/불량 카탈로그 매칭 결과와 분석 근거
- `assistantReply`: 이번 턴 최종 사용자 응답
- `reportKind`: `ask_info` 또는 `report`
- `reportPayload`: 분석 완료 시 구조화 리포트 객체

필드 병합 규칙은 "비어 있지 않은 새 값만 반영"이다. 사용자가 정보를 나눠 입력해도 기존 값은 유지되고, 새로 확인된 값만 업데이트된다.

## 모듈 경계

- `server.js`는 앱을 띄우는 진입점만 담당한다.
- `src/app.js`는 요청 검증, 응답 직렬화, 오류 형식과 provider 주입을 담당한다.
- `src/catalog.js`는 POC 기준 데이터, `grounding` 계산, 정적 provider 구현을 담당한다.
- `src/graph.js`는 실제 대화 상태 기계와 노드 동작을 담당한다.
- `src/state.js`는 LangGraph annotation state를 정의한다.
- `src/lib/async-policy.js`는 extractor/grounder/analyst와 HTTP 요청의 timeout/retry 정책을 통일한다.
- `src/lib/state-utils.js`는 필드 병합과 문자열 정규화 규칙을 담당한다.
- `src/lib/chat-utils.js`는 대화 메시지 해석과 누락 질문 메시지 생성을 담당한다.
- `src/lib/reasoning.js`는 `<think>`/`reasoning_content` 콘솔 분리를 담당한다.

## 실제 API 연동 준비 상태

- 카탈로그 접근 경계: `CatalogProvider` 인터페이스(`getMeta`, `resolveGrounding`)를 도입했다.
- 기본 구현체: `createStaticCatalogProvider()`는 로컬 카탈로그를 사용한다.
- 교체 방법: 외부 API 구현체를 만들어 `createWatchApp({ catalogProvider })`로 주입하면 된다.
- 안정성 정책: `graph.invoke`, `extractor`, `grounder`, `analyst`에 timeout 정책이 적용되어 무한 대기 리스크를 줄였다.
- 재시도 정책: 외부 의존 호출은 공통 정책(`executeWithPolicy`)으로 재시도/지연을 제어한다.
- 무결성 규칙: Product/Defect가 각각 매칭되더라도 해당 Product가 Defect를 지원하지 않으면 `confidence`는 `partial-reference`로 하향되고 제약 문구가 추가된다.

## 환경 변수(선택)

- `GRAPH_INVOKE_TIMEOUT_MS` (기본 `60000`)
- `CATALOG_TIMEOUT_MS` (기본 `3000`)
- `EXTRACTOR_TIMEOUT_MS` (기본 `12000`)
- `ANALYST_TIMEOUT_MS` (기본 `45000`)
- `LLM_RETRY_ATTEMPTS` (기본 `2`)
- `LLM_RETRY_DELAY_MS` (기본 `250`)

## API 계약

### `GET /meta`

지원 카탈로그 preview를 반환한다.

응답:

```json
{
  "required_fields": ["Product", "Defect", "Firmware", "Dump", "Slot"],
  "products": [
    {
      "label": "PM9A3",
      "vendor": "Samsung",
      "family": "Datacenter NVMe",
      "firmware_baselines": ["GDC7302Q", "GDC7402Q", "1B2QKXG7"]
    }
  ],
  "defects": [
    {
      "label": "Read Fail",
      "summary": "Host read 요청 실패 또는 미디어/ECC 관련 오류가 함께 관측되는 증상",
      "status_checks": [
        "미디어 오류 카운터와 ECC 관련 지표를 먼저 확인한다.",
        "동일 Slot에서 재현되는지와 다른 Slot로 이동 시 증상이 유지되는지 비교한다."
      ]
    }
  ]
}
```

### `POST /chat`

요청:

```json
{
  "thread_id": "9f7af0ec-0f0f-45be-a7f3-53fd58198b54",
  "message": "Product는 PM9A3이고 Defect는 read fail입니다."
}
```

응답:

```json
{
  "thread_id": "9f7af0ec-0f0f-45be-a7f3-53fd58198b54",
  "kind": "ask_info",
  "reply": "Firmware, Dump, Slot 정보가 누락되었습니다. 아래 항목을 알려주세요.\n- Firmware 버전을 알려주세요.\n- Dump 파일명 또는 경로를 알려주세요.\n- Slot 번호를 알려주세요.",
  "ready": false,
  "missing_fields": ["Firmware", "Dump", "Slot"],
  "fields": {
    "Product": "PM9A3",
    "Defect": "read fail",
    "Firmware": null,
    "Dump": null,
    "Slot": null
  },
  "report": null,
  "grounding": {
    "confidence": "reference-backed",
    "basis": [
      "PM9A3를 Samsung Datacenter NVMe 기준 제품으로 매칭했다.",
      "Read Fail 증상 기준 점검 축과 권고 조치를 응답 근거에 포함한다."
    ],
    "limitations": []
  }
}
```

분석 완료 시 `kind`는 `report`가 되고, `report` 객체와 `grounding` 객체가 함께 내려간다.

## 노드별 역할

- `extractor`: 현재 메시지, 기존 5개 필드, 최근 대화 6턴을 함께 보고 부분 JSON만 추출한다.
- `validator`: 누락 필드와 `isReady`를 계산하고 매 턴 `console.table()`을 출력한다.
- `grounder`: 현재 필드를 로컬 카탈로그와 대조해 `confidence`, `basis`, `limitations`, `statusChecks`를 계산한다.
- `ask_info`: 누락 필드가 있으면 템플릿 응답을 만들고, 카탈로그 매칭이 있으면 필드별 참고 힌트를 함께 붙인다.
- `analyst`: 모든 필드가 있을 때만 실행되며, 카탈로그 근거를 포함해 리포트를 생성한다. reasoning은 회색 로그로 서버 콘솔에만 남기고 클라이언트에는 구조화 리포트만 전달한다.

## 카탈로그 기준 데이터

- 제품 카탈로그: `PM9A3`, `PM983`, `CM6`, `P5510`
- 불량 카탈로그: `Read Fail`, `Slow Response`, `Unsafe Shutdown`, `Link Down`, `Metadata Corruption`
- 각 불량은 `summary`, `statusChecks`, `probableCauses`, `recommendedActions`를 가진다.
- 이 데이터는 실제 운영 지식 베이스가 아니라 POC 기준 데이터다. 목적은 응답의 근거를 고정하고, 이후 실제 DB/API로 교체할 경계를 만드는 것이다.

## 서버 콘솔

- `validator`는 매 턴마다 현재 필드 상태를 `console.table()`로 출력한다.
- `analyst`에서 발생한 reasoning은 회색 ANSI 색상으로 터미널에만 출력된다.
- reasoning은 사용자 응답 본문과 프런트엔드 카드에 포함되지 않는다.

## 오류 처리

- `thread_id`, `message`가 비어 있으면 400 응답을 반환한다.
- Ollama 서버 미기동, 모델 미설치, 연결 실패 시 한국어 오류 메시지를 반환한다.
- 분석 모델이 JSON을 어설프게 반환하더라도 서버는 가능한 범위에서 파싱을 시도하고, 실패하면 fallback 리포트로 응답 형식을 유지한다.
- Product 또는 Defect가 카탈로그와 매칭되지 않으면 `grounding.limitations`에 제약을 명시하고 자유 입력 기반으로 계속 진행한다.
- Product/Defect가 각각 매칭되더라도 제품 지원 불량 축에 없는 조합이면 `confidence`는 `partial-reference`로 처리한다.

## 수동 검증 시나리오

1. 첫 턴에 `Product는 PM9A3`만 보내고 나머지 4개 필드를 요청하는지 확인한다.
2. `Product는 PM9A3이고 Defect는 read fail`을 보내서 `grounding.confidence`가 `reference-backed`로 내려오는지 확인한다.
3. 다음 턴에 `Firmware는 1B2QKXG7`, `Dump는 dump001.bin`, `Slot은 7`을 보내서 기존 값이 유지되고 `basis`에 Firmware baseline, Slot 지원 범위, Dump 확보 상태가 추가되는지 확인한다.
4. 새 세션에서 `분석 시작`만 보내서 `필수 정보(XX, YY)` 차단 문구가 나오는지 확인한다.
5. 카탈로그에 없는 Product 또는 Defect를 보내서 `grounding.limitations`에 제약 문구가 생기는지 확인한다.
6. Product/Defect가 각각 매칭되지만 지원 조합이 아닌 입력(예: `PM983 + metadata corruption`)에서 `confidence`가 `partial-reference`로 내려가는지 확인한다.
7. 다섯 필드를 모두 채운 뒤 분석 리포트 카드가 렌더링되고, 사이드바의 실시간 필드/근거 패널이 갱신되는지 확인한다.
8. 새로고침 후 같은 `thread_id`에서 추가 질문을 보내도 이전 필드를 기억하는지 확인한다.
9. `새 세션` 버튼을 눌렀을 때 이전 맥락과 분리되는지 확인한다.
10. Ollama를 끄거나 모델을 제거한 상태에서 `/chat` 요청 시 한국어 오류가 표시되는지 확인한다.

## 제한 사항

- `MemorySaver` 기반이라 서버 프로세스가 재시작되면 세션 메모리는 초기화된다.
- 실제 dump 파일 파싱이나 외부 장비 API 연동은 아직 없어서, `Dump`는 확보 여부만 상태로 반영한다.
- 분석 리포트는 POC용 가상 결과이며 실제 SSD 장비 판정 결과가 아니다.
- 자동 테스트 파일은 포함하지 않았고, 위 수동 검증 절차를 완료 기준으로 사용한다.
