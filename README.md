# WATCH POC

WATCH는 SSD 불량 분석 시나리오를 상태 중심 LangGraph 에이전트로 검증하는 POC다. 이 버전은 Express 서버 하나와 단일 `index.html`만 사용하며, `thread_id`별 세션 메모리를 `MemorySaver`로 유지한다.

## 화면 예시

![WATCH ask-info 화면](./watch-ask-info.png)

## 구성

- `server.js`: Express API, LangGraph 노드, Ollama 연동, reasoning 로그 출력
- `index.html`: 단일 파일 채팅 UI
- `package.json`: 실행 스크립트와 의존성 정의

## 핵심 설계

- 상태 필드: `Product`, `Defect`, `Firmware`, `Dump`, `Slot`
- 메모리 유지: `thread_id`별 `MemorySaver` 체크포인트
- 그래프 경로: `extractor -> validator -> ask_info | analyst`
- 언어 정책: 사용자 응답은 항상 한국어
- 구현 언어: 순수 JavaScript ESM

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
3. LangGraph는 `extractor -> validator -> ask_info|analyst` 순서로 실행된다.
4. `extractor`는 Product, Defect, Firmware, Dump, Slot 다섯 필드만 부분 업데이트한다.
5. `validator`는 누락 필드를 계산하고 매 턴 `console.table()`로 상태를 출력한다.
6. 누락 필드가 있으면 `ask_info`가 템플릿 응답을 반환한다.
7. 다섯 필드가 모두 있으면 `analyst`가 가상 분석 리포트를 생성한다.

## 내부 상태 모델

서버 내부 LangGraph state는 아래 키를 사용한다.

- `messages`: 최근 대화 이력
- `Product`, `Defect`, `Firmware`, `Dump`, `Slot`: 필수 수집 필드
- `missingFields`: 현재 누락 필드 배열
- `isReady`: 분석 가능 여부
- `assistantReply`: 이번 턴 최종 사용자 응답
- `reportKind`: `ask_info` 또는 `report`
- `reportPayload`: 분석 완료 시 구조화 리포트 객체

필드 병합 규칙은 "비어 있지 않은 새 값만 반영"이다. 사용자가 정보를 나눠 입력해도 기존 값은 유지되고, 새로 확인된 값만 업데이트된다.

## API 계약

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
  "report": null
}
```

분석 완료 시 `kind`는 `report`가 되고, `report` 객체에 제목/요약/가능 원인/권고 조치가 함께 내려간다.

## 노드별 역할

- `extractor`: 현재 메시지, 기존 5개 필드, 최근 대화 6턴을 함께 보고 부분 JSON만 추출한다.
- `validator`: 누락 필드와 `isReady`를 계산하고 매 턴 `console.table()`을 출력한다.
- `ask_info`: 누락 필드가 있으면 템플릿 응답을 만들고, 분석 재촉 시 고정 차단 문구를 우선 반환한다.
- `analyst`: 모든 필드가 있을 때만 실행되며, reasoning은 회색 로그로 서버 콘솔에만 남기고 클라이언트에는 구조화 리포트만 전달한다.

## 서버 콘솔

- `validator`는 매 턴마다 현재 필드 상태를 `console.table()`로 출력한다.
- `analyst`에서 발생한 reasoning은 회색 ANSI 색상으로 터미널에만 출력된다.
- reasoning은 사용자 응답 본문과 프런트엔드 카드에 포함되지 않는다.

## 오류 처리

- `thread_id`, `message`가 비어 있으면 400 응답을 반환한다.
- Ollama 서버 미기동, 모델 미설치, 연결 실패 시 한국어 오류 메시지를 반환한다.
- 분석 모델이 JSON을 어설프게 반환하더라도 서버는 가능한 범위에서 파싱을 시도하고, 실패하면 fallback 리포트로 응답 형식을 유지한다.

## 수동 검증 시나리오

1. 첫 턴에 `Product는 PM9A3`만 보내고 나머지 4개 필드를 요청하는지 확인한다.
2. 다음 턴에 `Defect는 read fail`, 다음 턴에 `Firmware는 1.0.0`, `Dump는 dump001.bin`, `Slot은 7`을 보내서 기존 값이 유지되는지 확인한다.
3. 새 세션에서 `분석 시작`만 보내서 `필수 정보(XX, YY)` 차단 문구가 나오는지 확인한다.
4. 다섯 필드를 모두 채운 뒤 분석 리포트 카드가 렌더링되는지 확인한다.
5. 새로고침 후 같은 `thread_id`에서 추가 질문을 보내도 이전 필드를 기억하는지 확인한다.
6. `새 세션` 버튼을 눌렀을 때 이전 맥락과 분리되는지 확인한다.
7. Ollama를 끄거나 모델을 제거한 상태에서 `/chat` 요청 시 한국어 오류가 표시되는지 확인한다.

## 제한 사항

- `MemorySaver` 기반이라 서버 프로세스가 재시작되면 세션 메모리는 초기화된다.
- 분석 리포트는 POC용 가상 결과이며 실제 SSD 장비 판정 결과가 아니다.
- 자동 테스트 파일은 포함하지 않았고, 위 수동 검증 절차를 완료 기준으로 사용한다.
