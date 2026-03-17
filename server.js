import path from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";
import { AIMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";
import {
  Annotation,
  END,
  MemorySaver,
  START,
  StateGraph,
  addMessages
} from "@langchain/langgraph";
import { ChatOllama } from "@langchain/ollama";
import { z } from "zod";

const PORT = Number(process.env.PORT ?? 3000);
const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434";
const MODEL_NAME = "qwen3.5:latest";
const REQUIRED_FIELDS = ["Product", "Defect", "Firmware", "Dump", "Slot"];
const MAX_RECENT_TURNS = 6;
const ANSI_GRAY = "\u001b[90m";
const ANSI_RESET = "\u001b[0m";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const chatRequestSchema = z.object({
  thread_id: z.string().trim().min(1, "thread_id는 비어 있을 수 없습니다."),
  message: z.string().trim().min(1, "message는 비어 있을 수 없습니다.")
});

const optionalNullableFieldSchema = z
  .union([z.string().trim().min(1), z.number().finite()])
  .nullable()
  .optional();

const extractedFieldsSchema = z.object({
  Product: optionalNullableFieldSchema,
  Defect: optionalNullableFieldSchema,
  Firmware: optionalNullableFieldSchema,
  Dump: optionalNullableFieldSchema,
  Slot: optionalNullableFieldSchema
});

const reportSchema = z.object({
  title: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  probable_causes: z.array(z.string().trim().min(1)).min(1).max(5),
  recommended_actions: z.array(z.string().trim().min(1)).min(1).max(5)
});

/**
 * LangGraph의 각 state 키는 누적 규칙이 필요하다.
 * 이 POC는 "이번 턴에 명시적으로 계산된 값만 덮어쓰고, 미계산(undefined)은 직전 값을 유지"해야 하므로
 * 공통 reducer를 만들어 필드/응답/리포트에 동일한 일관성을 강제한다.
 *
 * @param {unknown} defaultValue
 * @returns {ReturnType<typeof Annotation>}
 */
function createStickyAnnotation(defaultValue) {
  return Annotation({
    reducer: (currentValue, nextValue) =>
      nextValue === undefined
        ? (currentValue ?? cloneDefaultValue(defaultValue))
        : nextValue,
    default: () => cloneDefaultValue(defaultValue)
  });
}

const WatchGraphState = Annotation.Root({
  messages: Annotation({
    reducer: addMessages,
    default: () => []
  }),
  Product: createStickyAnnotation(null),
  Defect: createStickyAnnotation(null),
  Firmware: createStickyAnnotation(null),
  Dump: createStickyAnnotation(null),
  Slot: createStickyAnnotation(null),
  missingFields: createStickyAnnotation([]),
  isReady: createStickyAnnotation(false),
  assistantReply: createStickyAnnotation(""),
  reportKind: createStickyAnnotation("ask_info"),
  reportPayload: createStickyAnnotation(null)
});

const extractorLlm = new ChatOllama({
  baseUrl: OLLAMA_BASE_URL,
  model: MODEL_NAME,
  temperature: 0,
  think: false
});

const analystLlm = new ChatOllama({
  baseUrl: OLLAMA_BASE_URL,
  model: MODEL_NAME,
  temperature: 0.2,
  think: true,
  numPredict: 768
});

const extractorChain = extractorLlm.withStructuredOutput(extractedFieldsSchema, {
  name: "watch_field_extractor"
});

const graph = buildGraph().compile({
  checkpointer: new MemorySaver()
});

const app = express();

app.use(express.json());

app.get("/", (_request, response) => {
  response.sendFile(path.join(__dirname, "index.html"));
});

app.post("/chat", async (request, response) => {
  try {
    const body = chatRequestSchema.parse(request.body);
    const result = await graph.invoke(
      {
        messages: [new HumanMessage(body.message)]
      },
      {
        configurable: {
          thread_id: body.thread_id
        }
      }
    );

    response.json({
      thread_id: body.thread_id,
      kind: result.reportKind,
      reply: result.assistantReply,
      ready: result.isReady,
      missing_fields: result.missingFields,
      fields: pickRequiredFields(result),
      report: result.reportKind === "report" ? result.reportPayload : null
    });
  } catch (error) {
    const statusCode = isZodError(error) ? 400 : 500;
    response.status(statusCode).json({
      error: formatServerError(error)
    });
  }
});

app.listen(PORT, () => {
  console.log(`WATCH POC 서버가 http://localhost:${PORT} 에서 실행 중입니다.`);
  console.log(`Ollama 엔드포인트: ${OLLAMA_BASE_URL}`);
  console.log(`모델: ${MODEL_NAME}`);
});

/**
 * 그래프는 상태 수집 흐름을 단일 경로로 유지한다.
 * extractor와 validator를 항상 통과시켜 누적 state를 먼저 정리하고,
 * 그 결과로 ask_info 또는 analyst를 분기하면 조건 판단이 단순해지고 디버깅도 쉬워진다.
 *
 * @returns {StateGraph}
 */
function buildGraph() {
  const workflow = new StateGraph(WatchGraphState);

  workflow.addNode("extractor", extractorNode);
  workflow.addNode("validator", validatorNode);
  workflow.addNode("ask_info", askInfoNode);
  workflow.addNode("analyst", analystNode);

  workflow.addEdge(START, "extractor");
  workflow.addEdge("extractor", "validator");
  workflow.addConditionalEdges("validator", (state) =>
    state.isReady ? "analyst" : "ask_info"
  );
  workflow.addEdge("ask_info", END);
  workflow.addEdge("analyst", END);

  return workflow;
}

/**
 * extractor는 사용자가 한 번에 모든 값을 주지 않아도 계속 누적될 수 있게 설계한다.
 * 그래서 최신 메시지뿐 아니라 직전까지 저장된 5개 필드와 최근 대화 6턴을 함께 주고,
 * 모델이 새 값이라고 확신한 키만 partial JSON으로 반환하도록 강하게 제한한다.
 *
 * @param {typeof WatchGraphState.State} state
 * @returns {Promise<Record<string, string | null>>}
 */
async function extractorNode(state) {
  const currentFields = pickRequiredFields(state);
  const latestUserMessage = getLatestUserMessage(state.messages);

  const extracted = await extractorChain.invoke([
    new SystemMessage(
      [
        "당신은 WATCH SSD 불량 분석 POC의 필수 정보 추출기다.",
        "반드시 Product, Defect, Firmware, Dump, Slot 다섯 필드만 고려한다.",
        "명시되었거나 문맥상 매우 강하게 확정되는 값만 채운다.",
        "모르는 필드는 null 또는 생략으로 둔다.",
        "기존 값을 임의로 바꾸지 않는다.",
        "반드시 JSON 스키마에 맞는 값만 반환한다."
      ].join("\n")
    ),
    new HumanMessage(
      JSON.stringify(
        {
          latest_user_message: latestUserMessage,
          current_fields: currentFields,
          recent_conversation: buildRecentConversation(state.messages)
        },
        null,
        2
      )
    )
  ]);

  return mergeFieldUpdates(currentFields, extracted);
}

/**
 * validator는 모든 턴에서 동일한 기준으로 누락 여부를 계산해야 한다.
 * 여기서 console.table을 찍어두면 서버 운영 중에도 "모델이 무엇을 기억하고 있는지"를
 * 즉시 확인할 수 있어서, 메모리 버그와 추출 품질 저하를 빨리 잡아낼 수 있다.
 *
 * @param {typeof WatchGraphState.State} state
 * @returns {{ missingFields: string[], isReady: boolean }}
 */
function validatorNode(state) {
  const fields = pickRequiredFields(state);
  const missingFields = REQUIRED_FIELDS.filter((fieldName) => !hasValue(fields[fieldName]));

  console.table(
    REQUIRED_FIELDS.map((fieldName) => ({
      필드: fieldName,
      값: fields[fieldName] ?? "(비어 있음)",
      상태: missingFields.includes(fieldName) ? "누락" : "완료"
    }))
  );

  return {
    missingFields,
    isReady: missingFields.length === 0
  };
}

/**
 * ask_info는 의도적으로 템플릿 기반으로 고정한다.
 * 누락 필드 안내는 사람이 읽는 안정성이 중요하고, 여기서 모델을 다시 호출하면
 * "강한 차단 문구"가 흔들릴 수 있어서 제품 요구사항을 만족시키기 어렵다.
 *
 * @param {typeof WatchGraphState.State} state
 * @returns {{ assistantReply: string, reportKind: "ask_info", reportPayload: null, messages: AIMessage[] }}
 */
function askInfoNode(state) {
  const latestUserMessage = getLatestUserMessage(state.messages);
  const missingFields = state.missingFields ?? [];
  const joinedMissingFields = missingFields.join(", ");
  const isRushRequest = detectAnalysisRush(latestUserMessage);

  const lines = [];

  if (isRushRequest) {
    lines.push(`필수 정보(${joinedMissingFields})가 부족하여 분석을 시작할 수 없습니다.`);
    lines.push("누락된 항목을 먼저 채워야 분석 리포트를 생성할 수 있습니다.");
  } else if (missingFields.length === 1) {
    lines.push(`${missingFields[0]} 정보가 누락되었습니다. 아래 항목을 알려주세요.`);
  } else {
    lines.push(`${joinedMissingFields} 정보가 누락되었습니다. 아래 항목을 알려주세요.`);
  }

  for (const fieldName of missingFields) {
    lines.push(`- ${buildFieldPrompt(fieldName)}`);
  }

  const assistantReply = lines.join("\n");

  return {
    assistantReply,
    reportKind: "ask_info",
    reportPayload: null,
    messages: [new AIMessage(assistantReply)]
  };
}

/**
 * analyst는 reasoning을 서버 콘솔에만 흘리고, 사용자에게는 정리된 리포트만 돌려준다.
 * 이렇게 분리해야 개발자는 모델의 내부 추론 품질을 확인할 수 있고,
 * 동시에 프런트엔드는 안정적인 JSON 기반 카드 UI를 유지할 수 있다.
 *
 * @param {typeof WatchGraphState.State} state
 * @returns {Promise<{ assistantReply: string, reportKind: "report", reportPayload: z.infer<typeof reportSchema>, messages: AIMessage[] }>}
 */
async function analystNode(state) {
  const fields = pickRequiredFields(state);
  const reasoningPrinter = createReasoningPrinter();
  const contentChunks = [];
  let resolvedReport = null;

  const stream = await analystLlm.stream([
    new SystemMessage(
      [
        "당신은 SSD 불량 분석 플랫폼 WATCH의 선임 분석 에이전트다.",
        "반드시 한국어로 답한다.",
        "내부 reasoning은 가능한 짧고 핵심만 유지한다.",
        "반드시 JSON만 반환한다.",
        'JSON 키는 정확히 "title", "summary", "probable_causes", "recommended_actions" 네 개만 사용한다.',
        "probable_causes와 recommended_actions는 각각 3개의 문자열 배열로 작성한다.",
        "요약은 현재 입력 정보만 기반으로 한 가상의 POC 리포트여야 한다.",
        "마크다운, 코드블록, 설명 문장 없이 JSON 객체 하나만 반환한다."
      ].join("\n")
    ),
    new HumanMessage(
      JSON.stringify(
        {
          fields,
          recent_conversation: buildRecentConversation(state.messages)
        },
        null,
        2
      )
    )
  ]);

  for await (const chunk of stream) {
    const reasoningText = normalizeText(chunk?.additional_kwargs?.reasoning_content);
    const visibleText = reasoningPrinter.consume(reasoningText, stringifyMessageContent(chunk?.content));

    if (visibleText) {
      contentChunks.push(visibleText);
      resolvedReport = parseReportFromModel(contentChunks.join(""));

      /**
       * qwen 계열은 JSON을 다 생성한 뒤에도 불필요한 후속 출력을 이어가는 경우가 있다.
       * JSON 객체가 완성된 시점에 스트림 소비를 끝내면 UI 응답 지연을 줄이면서도
       * reasoning 로그 요구사항은 이미 충족되므로, 여기서 조기 종료한다.
       */
      if (resolvedReport) {
        break;
      }
    }
  }

  const trailingVisibleText = reasoningPrinter.flush();
  if (trailingVisibleText) {
    contentChunks.push(trailingVisibleText);
  }

  const rawResponse = contentChunks.join("").trim();
  const report =
    resolvedReport ?? parseReportFromModel(rawResponse) ?? buildFallbackReport(fields);
  const assistantReply = formatReportReply(report, fields);

  return {
    assistantReply,
    reportKind: "report",
    reportPayload: report,
    messages: [new AIMessage(assistantReply)]
  };
}

/**
 * field 병합은 "새 값이 비어 있지 않을 때만 반영"이 핵심이다.
 * 사용자가 일부만 추가로 보낸 턴에서 기존 값이 사라지면 세션 메모리의 의미가 없으므로,
 * null/빈 문자열/undefined는 모두 무시하고 기존 값을 유지한다.
 *
 * @param {Record<string, string | null>} currentFields
 * @param {Record<string, unknown>} extracted
 * @returns {Record<string, string | null>}
 */
function mergeFieldUpdates(currentFields, extracted) {
  const nextFields = { ...currentFields };

  for (const fieldName of REQUIRED_FIELDS) {
    const nextValue = normalizeFieldValue(extracted?.[fieldName]);

    if (nextValue) {
      nextFields[fieldName] = nextValue;
    }
  }

  return nextFields;
}

/**
 * @param {typeof WatchGraphState.State | Record<string, unknown>} source
 * @returns {{ Product: string | null, Defect: string | null, Firmware: string | null, Dump: string | null, Slot: string | null }}
 */
function pickRequiredFields(source) {
  return {
    Product: normalizeText(source?.Product),
    Defect: normalizeText(source?.Defect),
    Firmware: normalizeText(source?.Firmware),
    Dump: normalizeText(source?.Dump),
    Slot: normalizeText(source?.Slot)
  };
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeText(value) {
  if (typeof value !== "string") {
    return null;
  }

  const trimmedValue = value.trim();
  return trimmedValue.length > 0 ? trimmedValue : null;
}

/**
 * 추출 결과는 숫자/문자열이 섞일 수 있다.
 * 내부 state를 문자열 하나로 통일해 두면 이후 validator, 응답 직렬화, 프런트 표시 로직이 모두 단순해진다.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeFieldValue(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return normalizeText(value);
}

/**
 * 기본값이 배열/객체인 state는 같은 참조를 재사용하면 이후 reducer가 예기치 않게 공유 상태를 만들 수 있다.
 * 이 POC는 불변 업데이트를 지키지만, 체크포인터 직렬화 전후 동작을 더 안전하게 유지하려고 기본값 시점마다 복제본을 만든다.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function cloneDefaultValue(value) {
  if (Array.isArray(value)) {
    return [...value];
  }

  if (value && typeof value === "object") {
    return { ...value };
  }

  return value;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function hasValue(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * @param {unknown[]} messages
 * @returns {string}
 */
function getLatestUserMessage(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const role = getMessageRole(message);

    if (role === "user") {
      return stringifyMessageContent(message?.content);
    }
  }

  return "";
}

/**
 * 최근 대화를 줄여서 모델에 주는 이유는 두 가지다.
 * 첫째, 불필요한 토큰 낭비를 줄여 응답 지연을 막는다.
 * 둘째, 오래된 잡담보다 최신 필드 보정 맥락이 더 중요하므로 최근 턴만 주는 편이 추출 정확도가 높다.
 *
 * @param {unknown[]} messages
 * @returns {{ role: string, content: string }[]}
 */
function buildRecentConversation(messages) {
  return messages
    .slice(-MAX_RECENT_TURNS * 2)
    .map((message) => ({
      role: getMessageRole(message),
      content: stringifyMessageContent(message?.content)
    }))
    .filter((item) => item.content.length > 0);
}

/**
 * @param {unknown} message
 * @returns {"user" | "assistant" | "system"}
 */
function getMessageRole(message) {
  if (typeof message?._getType === "function") {
    const typeName = message._getType();

    if (typeName === "human" || typeName === "generic") {
      return "user";
    }

    if (typeName === "system") {
      return "system";
    }
  }

  if (message instanceof HumanMessage) {
    return "user";
  }

  if (message instanceof SystemMessage) {
    return "system";
  }

  return "assistant";
}

/**
 * @param {unknown} content
 * @returns {string}
 */
function stringifyMessageContent(content) {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }

        if (typeof item?.text === "string") {
          return item.text;
        }

        return "";
      })
      .join("");
  }

  return "";
}

/**
 * @param {string} latestUserMessage
 * @returns {boolean}
 */
function detectAnalysisRush(latestUserMessage) {
  return /(분석|결과|리포트).*(시작|줘|주세요|바로|빨리|즉시)|빨리.*(분석|결과|리포트)|지금.*(분석|결과|리포트)/u.test(
    latestUserMessage
  );
}

/**
 * @param {string} fieldName
 * @returns {string}
 */
function buildFieldPrompt(fieldName) {
  const prompts = {
    Product: "Product 모델명을 알려주세요.",
    Defect: "Defect 증상을 알려주세요.",
    Firmware: "Firmware 버전을 알려주세요.",
    Dump: "Dump 파일명 또는 경로를 알려주세요.",
    Slot: "Slot 번호를 알려주세요."
  };

  return prompts[fieldName] ?? `${fieldName} 값을 알려주세요.`;
}

/**
 * reasoning 출력은 모델마다 두 형태가 섞일 수 있다.
 * Ollama가 `reasoning_content`를 별도 필드로 주면 그 값을 즉시 회색으로 찍고,
 * 그렇지 않고 `<think>` 블록을 본문에 섞어 보내면 보조 파서가 본문과 추론을 분리한다.
 *
 * @returns {{ consume: (reasoningText: string | null, visibleCandidate: string) => string, flush: () => string }}
 */
function createReasoningPrinter() {
  let pendingContent = "";
  let insideThinkBlock = false;
  let hasPrintedReasoning = false;

  return {
    consume(reasoningText, visibleCandidate) {
      if (reasoningText) {
        hasPrintedReasoning = true;
        process.stdout.write(`${ANSI_GRAY}${reasoningText}${ANSI_RESET}`);
      }

      pendingContent += visibleCandidate;
      let visibleOutput = "";

      while (pendingContent.length > 0) {
        if (insideThinkBlock) {
          const endIndex = pendingContent.indexOf("</think>");

          if (endIndex === -1) {
            const safeLength = Math.max(0, pendingContent.length - "</think>".length);

            if (safeLength > 0) {
              hasPrintedReasoning = true;
              process.stdout.write(
                `${ANSI_GRAY}${pendingContent.slice(0, safeLength)}${ANSI_RESET}`
              );
              pendingContent = pendingContent.slice(safeLength);
            }

            break;
          }

          if (endIndex > 0) {
            hasPrintedReasoning = true;
            process.stdout.write(`${ANSI_GRAY}${pendingContent.slice(0, endIndex)}${ANSI_RESET}`);
          }

          pendingContent = pendingContent.slice(endIndex + "</think>".length);
          insideThinkBlock = false;
          continue;
        }

        const startIndex = pendingContent.indexOf("<think>");

        if (startIndex === -1) {
          const safeLength = Math.max(0, pendingContent.length - "<think>".length);

          if (safeLength > 0) {
            visibleOutput += pendingContent.slice(0, safeLength);
            pendingContent = pendingContent.slice(safeLength);
          }

          break;
        }

        if (startIndex > 0) {
          visibleOutput += pendingContent.slice(0, startIndex);
        }

        pendingContent = pendingContent.slice(startIndex + "<think>".length);
        insideThinkBlock = true;
      }

      return visibleOutput;
    },
    flush() {
      let visibleOutput = "";

      if (pendingContent.length > 0) {
        if (insideThinkBlock) {
          hasPrintedReasoning = true;
          process.stdout.write(`${ANSI_GRAY}${pendingContent}${ANSI_RESET}`);
        } else {
          visibleOutput = pendingContent;
        }
      }

      if (hasPrintedReasoning) {
        process.stdout.write("\n");
      }

      pendingContent = "";
      insideThinkBlock = false;
      hasPrintedReasoning = false;

      return visibleOutput;
    }
  };
}

/**
 * 모델 출력은 JSON만 요구해도 fence나 설명 문장이 섞일 수 있다.
 * 그래서 첫 번째 `{`와 마지막 `}` 사이만 잘라 재검증하고,
 * 그래도 실패하면 fallback 리포트로 내려가 UI 안정성을 유지한다.
 *
 * @param {string} rawResponse
 * @returns {z.infer<typeof reportSchema> | null}
 */
function parseReportFromModel(rawResponse) {
  const cleanedText = rawResponse.replaceAll("```json", "").replaceAll("```", "").trim();
  const startIndex = cleanedText.indexOf("{");
  const endIndex = cleanedText.lastIndexOf("}");

  if (startIndex === -1 || endIndex === -1 || endIndex <= startIndex) {
    return null;
  }

  try {
    const parsed = JSON.parse(cleanedText.slice(startIndex, endIndex + 1));
    return reportSchema.parse(parsed);
  } catch {
    return null;
  }
}

/**
 * @param {{ Product: string | null, Defect: string | null, Firmware: string | null, Dump: string | null, Slot: string | null }} fields
 * @returns {z.infer<typeof reportSchema>}
 */
function buildFallbackReport(fields) {
  return {
    title: `${fields.Product ?? "미확인 제품"} 가상 분석 리포트`,
    summary: [
      `${fields.Product ?? "제품 미상"}에서 ${fields.Defect ?? "불량 미상"} 증상이 보고되었습니다.`,
      `현재 기준 Firmware는 ${fields.Firmware ?? "미확인"}이고, Dump는 ${fields.Dump ?? "미확인"}이며, Slot은 ${fields.Slot ?? "미확인"}입니다.`,
      "POC 단계이므로 실제 장비 판정이 아닌 가상 원인 가설과 점검 순서를 제공합니다."
    ].join(" "),
    probable_causes: [
      `${fields.Defect ?? "현재 증상"}과 연관된 펌웨어 상태 불일치 가능성이 있습니다.`,
      `${fields.Dump ?? "현재 덤프"}에서 수집된 정보가 특정 Slot(${fields.Slot ?? "미확인"})의 이상 징후를 반영했을 수 있습니다.`,
      "증상 재현 조건과 로그 수집 시점이 맞지 않아 원인 신호가 일부만 관측되었을 가능성이 있습니다."
    ],
    recommended_actions: [
      `Slot ${fields.Slot ?? "미확인"} 기준의 원시 로그와 추가 메타데이터를 재수집하세요.`,
      `Firmware ${fields.Firmware ?? "미확인"}의 변경 이력과 동일 Product 장비의 비교 로그를 확인하세요.`,
      "재현 절차를 고정한 뒤 동일 증상을 2회 이상 반복 수집해 원인 후보를 좁히세요."
    ]
  };
}

/**
 * @param {z.infer<typeof reportSchema>} report
 * @param {{ Product: string | null, Defect: string | null, Firmware: string | null, Dump: string | null, Slot: string | null }} fields
 * @returns {string}
 */
function formatReportReply(report, fields) {
  return [
    `[분석 리포트] ${report.title}`,
    `- Product: ${fields.Product ?? "미확인"}`,
    `- Defect: ${fields.Defect ?? "미확인"}`,
    `- Firmware: ${fields.Firmware ?? "미확인"}`,
    `- Dump: ${fields.Dump ?? "미확인"}`,
    `- Slot: ${fields.Slot ?? "미확인"}`,
    "",
    "요약",
    report.summary,
    "",
    "가능 원인",
    ...report.probable_causes.map((item, index) => `${index + 1}. ${item}`),
    "",
    "권고 조치",
    ...report.recommended_actions.map((item, index) => `${index + 1}. ${item}`)
  ].join("\n");
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function formatServerError(error) {
  if (isZodError(error)) {
    return error.issues[0]?.message ?? "요청 형식이 올바르지 않습니다.";
  }

  const originalMessage =
    typeof error?.message === "string" ? error.message : "알 수 없는 서버 오류가 발생했습니다.";

  if (
    /ECONNREFUSED|fetch failed|model .* not found|not found, try pulling it first|404/i.test(
      originalMessage
    )
  ) {
    return [
      `Ollama(${OLLAMA_BASE_URL}) 또는 모델(${MODEL_NAME})을 사용할 수 없습니다.`,
      "Ollama 서버 실행 여부와 `ollama pull qwen3.5:latest` 완료 여부를 확인하세요."
    ].join(" ");
  }

  return `서버 처리 중 오류가 발생했습니다: ${originalMessage}`;
}

/**
 * @param {unknown} error
 * @returns {error is z.ZodError}
 */
function isZodError(error) {
  return error instanceof z.ZodError;
}
