import { AIMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";
import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import { ChatOllama } from "@langchain/ollama";

import { createStaticCatalogProvider, formatGroundingForPrompt } from "./catalog.js";
import { WATCH_CONFIG } from "./config.js";
import {
  executeWithPolicy,
  isRetryableError
} from "./lib/async-policy.js";
import {
  buildFieldPrompt,
  buildRecentConversation,
  detectAnalysisRush,
  getLatestUserMessage,
  stringifyMessageContent
} from "./lib/chat-utils.js";
import { createReasoningPrinter } from "./lib/reasoning.js";
import {
  hasValue,
  mergeFieldUpdates,
  normalizeText,
  pickRequiredFields
} from "./lib/state-utils.js";
import { extractedFieldsSchema, reportSchema } from "./schemas.js";
import { WatchGraphState } from "./state.js";

/**
 * 그래프는 여전히 작지만, 이제는 단순 수집기가 아니라 "근거를 계산하는 상태 기계"다.
 * `grounder`를 따로 두면 질문 노드와 분석 노드가 같은 카탈로그 판단을 재사용할 수 있어서
 * 이후 DB/API 기반 근거 계층으로 바꿀 때도 교체 지점이 명확해진다.
 *
 * @param {{ catalogProvider?: import("./catalog.js").CatalogProvider }} [options]
 * @returns {import("@langchain/langgraph").CompiledStateGraph}
 */
export function createWatchGraph(options = {}) {
  const catalogProvider = options.catalogProvider ?? createStaticCatalogProvider();
  const extractorLlm = new ChatOllama({
    baseUrl: WATCH_CONFIG.ollamaBaseUrl,
    model: WATCH_CONFIG.modelName,
    temperature: 0,
    think: false
  });

  const analystLlm = new ChatOllama({
    baseUrl: WATCH_CONFIG.ollamaBaseUrl,
    model: WATCH_CONFIG.modelName,
    temperature: 0.2,
    think: true,
    numPredict: WATCH_CONFIG.analystMaxPredict
  });

  const extractorChain = extractorLlm.withStructuredOutput(extractedFieldsSchema, {
    name: "watch_field_extractor"
  });

  const workflow = new StateGraph(WatchGraphState);

  workflow.addNode("extractor", async (state) => {
    const currentFields = pickRequiredFields(state);
    const latestUserMessage = getLatestUserMessage(state.messages);
    const extracted = await executeWithPolicy(
      async ({ signal }) =>
        extractorChain.invoke(
          [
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
          ],
          {
            signal
          }
        ),
      {
        operationName: "extractor.invoke",
        timeoutMs: WATCH_CONFIG.extractorTimeoutMs,
        attempts: WATCH_CONFIG.llmRetryAttempts,
        retryDelayMs: WATCH_CONFIG.llmRetryDelayMs,
        shouldRetry: isRetryableError
      }
    );

    return mergeFieldUpdates(currentFields, extracted);
  });

  workflow.addNode("validator", (state) => {
    const fields = pickRequiredFields(state);
    const missingFields = WATCH_CONFIG.requiredFields.filter(
      (fieldName) => !hasValue(fields[fieldName])
    );

    console.table(
      WATCH_CONFIG.requiredFields.map((fieldName) => ({
        필드: fieldName,
        값: fields[fieldName] ?? "(비어 있음)",
        상태: missingFields.includes(fieldName) ? "누락" : "완료"
      }))
    );

    return {
      missingFields,
      isReady: missingFields.length === 0
    };
  });

  workflow.addNode("grounder", async (state) => {
    const fields = pickRequiredFields(state);
    const catalogContext = await executeWithPolicy(
      async () => catalogProvider.resolveGrounding(fields),
      {
        operationName: "catalog.resolveGrounding",
        timeoutMs: WATCH_CONFIG.catalogTimeoutMs,
        attempts: WATCH_CONFIG.llmRetryAttempts,
        retryDelayMs: WATCH_CONFIG.llmRetryDelayMs,
        shouldRetry: isRetryableError
      }
    );

    return {
      catalogContext
    };
  });

  workflow.addNode("ask_info", (state) => {
    const latestUserMessage = getLatestUserMessage(state.messages);
    const missingFields = state.missingFields ?? [];
    const joinedMissingFields = missingFields.join(", ");
    const isRushRequest = detectAnalysisRush(latestUserMessage);
    const grounding = state.catalogContext ?? null;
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
      const hint = buildGroundedMissingHint(fieldName, grounding);

      if (hint) {
        lines.push(`  참고: ${hint}`);
      }
    }

    for (const limitation of grounding?.limitations ?? []) {
      lines.push(`- 참고 제약: ${limitation}`);
    }

    const assistantReply = lines.join("\n");

    return {
      assistantReply,
      reportKind: "ask_info",
      reportPayload: null,
      messages: [new AIMessage(assistantReply)]
    };
  });

  workflow.addNode("analyst", async (state) => {
    const fields = pickRequiredFields(state);
    const grounding = state.catalogContext ?? null;
    const analysisResult = await executeWithPolicy(
      async ({ signal }) => {
        const reasoningPrinter = createReasoningPrinter();
        const contentChunks = [];
        let resolvedReport = null;

        const stream = await analystLlm.stream(
          [
            new SystemMessage(
              [
                "당신은 SSD 불량 분석 플랫폼 WATCH의 선임 분석 에이전트다.",
                "반드시 한국어로 답한다.",
                "내부 reasoning은 가능한 짧고 핵심만 유지한다.",
                "반드시 JSON만 반환한다.",
                'JSON 키는 정확히 "title", "summary", "probable_causes", "recommended_actions" 네 개만 사용한다.',
                "probable_causes와 recommended_actions는 각각 3개의 문자열 배열로 작성한다.",
                "요약은 현재 입력 정보와 제공된 카탈로그 근거만 기반으로 작성한다.",
                "카탈로그에 없는 내용은 사실처럼 단정하지 말고 제한 사항으로 드러내라.",
                "마크다운, 코드블록, 설명 문장 없이 JSON 객체 하나만 반환한다."
              ].join("\n")
            ),
            new HumanMessage(
              JSON.stringify(
                {
                  fields,
                  recent_conversation: buildRecentConversation(state.messages),
                  grounding_context: JSON.parse(formatGroundingForPrompt(grounding))
                },
                null,
                2
              )
            )
          ],
          {
            signal
          }
        );

        for await (const chunk of stream) {
          const reasoningText = normalizeText(chunk?.additional_kwargs?.reasoning_content);
          const visibleText = reasoningPrinter.consume(
            reasoningText,
            stringifyMessageContent(chunk?.content)
          );

          if (visibleText) {
            contentChunks.push(visibleText);
            resolvedReport = parseReportFromModel(contentChunks.join(""));

            /**
             * qwen 계열은 JSON을 완성한 뒤에도 후속 출력을 이어가는 경우가 있다.
             * 필요한 객체가 확보된 시점에 스트림을 끊어야 UI 대기 시간을 줄이면서도
             * 콘솔 reasoning 로그 요구사항은 그대로 충족할 수 있다.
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
          resolvedReport ??
          parseReportFromModel(rawResponse) ??
          buildFallbackReport(fields, grounding);
        const assistantReply = formatReportReply(report, fields, grounding);

        return {
          report,
          assistantReply
        };
      },
      {
        operationName: "analyst.stream",
        timeoutMs: WATCH_CONFIG.analystTimeoutMs,
        attempts: WATCH_CONFIG.llmRetryAttempts,
        retryDelayMs: WATCH_CONFIG.llmRetryDelayMs,
        shouldRetry: isRetryableError
      }
    );

    return {
      assistantReply: analysisResult.assistantReply,
      reportKind: "report",
      reportPayload: analysisResult.report,
      messages: [new AIMessage(analysisResult.assistantReply)]
    };
  });

  workflow.addEdge(START, "extractor");
  workflow.addEdge("extractor", "validator");
  workflow.addEdge("validator", "grounder");
  workflow.addConditionalEdges("grounder", (state) =>
    state.isReady ? "analyst" : "ask_info"
  );
  workflow.addEdge("ask_info", END);
  workflow.addEdge("analyst", END);

  return workflow.compile({
    checkpointer: new MemorySaver()
  });
}

/**
 * 모델 출력은 JSON만 요구해도 fence나 설명 문장이 섞일 수 있다.
 * 그래서 첫 번째 `{`와 마지막 `}` 사이만 잘라 재검증하고,
 * 그래도 실패하면 fallback 리포트로 내려가 UI 안정성을 유지한다.
 *
 * @param {string} rawResponse
 * @returns {import("zod").infer<typeof reportSchema> | null}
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
 * LLM이 응답을 망쳐도 클라이언트 계약을 깨면 안 된다.
 * fallback도 카탈로그 기반 내용을 최대한 재사용해야 "항상 같은 기준으로 답한다"는 인상을 유지할 수 있다.
 *
 * @param {{ Product: string | null, Defect: string | null, Firmware: string | null, Dump: string | null, Slot: string | null }} fields
 * @param {Record<string, any> | null} grounding
 * @returns {import("zod").infer<typeof reportSchema>}
 */
function buildFallbackReport(fields, grounding) {
  const probableCauses =
    Array.isArray(grounding?.defect?.probableCauses) && grounding.defect.probableCauses.length > 0
      ? grounding.defect.probableCauses.slice(0, 3)
      : [
          `${fields.Defect ?? "현재 증상"}과 연관된 펌웨어 상태 불일치 가능성이 있습니다.`,
          `${fields.Dump ?? "현재 덤프"}에서 수집된 정보가 특정 Slot(${fields.Slot ?? "미확인"})의 이상 징후를 반영했을 수 있습니다.`,
          "증상 재현 조건과 로그 수집 시점이 맞지 않아 원인 신호가 일부만 관측되었을 가능성이 있습니다."
        ];
  const recommendedActions =
    Array.isArray(grounding?.defect?.recommendedActions) &&
    grounding.defect.recommendedActions.length > 0
      ? grounding.defect.recommendedActions.slice(0, 3)
      : [
          `Slot ${fields.Slot ?? "미확인"} 기준의 원시 로그와 추가 메타데이터를 재수집하세요.`,
          `Firmware ${fields.Firmware ?? "미확인"}의 변경 이력과 동일 Product 장비의 비교 로그를 확인하세요.`,
          "재현 절차를 고정한 뒤 동일 증상을 2회 이상 반복 수집해 원인 후보를 좁히세요."
        ];
  const basis =
    Array.isArray(grounding?.basis) && grounding.basis.length > 0
      ? grounding.basis.join(" ")
      : "카탈로그 직접 매칭이 부족해 자유 입력 기준으로만 가설을 정리했습니다.";

  return {
    title: `${fields.Product ?? "미확인 제품"} 분석 리포트`,
    summary: [
      `${fields.Product ?? "제품 미상"}에서 ${fields.Defect ?? "불량 미상"} 증상이 보고되었습니다.`,
      `현재 기준 Firmware는 ${fields.Firmware ?? "미확인"}이고, Dump는 ${fields.Dump ?? "미확인"}이며, Slot은 ${fields.Slot ?? "미확인"}입니다.`,
      `기준 근거는 ${basis}`
    ].join(" "),
    probable_causes: probableCauses,
    recommended_actions: recommendedActions
  };
}

/**
 * 텍스트 응답은 카드형 UI 밖에서도 바로 읽혀야 하므로,
 * 리포트 요약과 함께 근거 수준과 제약을 명시적으로 포함한다.
 *
 * @param {import("zod").infer<typeof reportSchema>} report
 * @param {{ Product: string | null, Defect: string | null, Firmware: string | null, Dump: string | null, Slot: string | null }} fields
 * @param {Record<string, any> | null} grounding
 * @returns {string}
 */
function formatReportReply(report, fields, grounding) {
  return [
    `[분석 리포트] ${report.title}`,
    `- Product: ${fields.Product ?? "미확인"}`,
    `- Defect: ${fields.Defect ?? "미확인"}`,
    `- Firmware: ${fields.Firmware ?? "미확인"}`,
    `- Dump: ${fields.Dump ?? "미확인"}`,
    `- Slot: ${fields.Slot ?? "미확인"}`,
    `- 근거 수준: ${formatConfidenceLabel(grounding?.confidence)}`,
    "",
    "요약",
    report.summary,
    ...(Array.isArray(grounding?.basis) && grounding.basis.length > 0
      ? ["", "근거", ...grounding.basis.map((item, index) => `${index + 1}. ${item}`)]
      : []),
    ...(Array.isArray(grounding?.limitations) && grounding.limitations.length > 0
      ? [
          "",
          "제약",
          ...grounding.limitations.map((item, index) => `${index + 1}. ${item}`)
        ]
      : []),
    "",
    "가능 원인",
    ...report.probable_causes.map((item, index) => `${index + 1}. ${item}`),
    "",
    "권고 조치",
    ...report.recommended_actions.map((item, index) => `${index + 1}. ${item}`)
  ].join("\n");
}

/**
 * 누락 질문에서 "왜 그 필드가 필요한지"를 바로 붙이면 사용자가 다음 턴에 더 정확한 값을 준다.
 * 그래서 카탈로그와 매칭된 경우에만 한 줄 힌트를 덧붙여 질문을 의미 있는 분석 단계처럼 보이게 만든다.
 *
 * @param {string} fieldName
 * @param {Record<string, any> | null} grounding
 * @returns {string}
 */
function buildGroundedMissingHint(fieldName, grounding) {
  if (fieldName === "Firmware" && grounding?.product?.matched) {
    return grounding.firmware?.detail ?? "";
  }

  if (fieldName === "Dump" && grounding?.defect?.matched) {
    return grounding.defect.statusChecks?.[0] ?? "";
  }

  if (fieldName === "Slot" && grounding?.product?.matched) {
    return grounding.slot?.detail ?? "";
  }

  if (fieldName === "Defect" && grounding?.product?.matched) {
    return `${grounding.product.label} 기준 대표 증상 축을 붙이면 원인 후보를 더 빠르게 줄일 수 있다.`;
  }

  if (fieldName === "Product" && grounding?.defect?.matched) {
    return `${grounding.defect.label} 증상은 제품군별 점검 순서가 달라 Product 식별이 우선이다.`;
  }

  return "";
}

/**
 * @param {"reference-backed" | "partial-reference" | "free-text" | undefined} confidence
 * @returns {string}
 */
function formatConfidenceLabel(confidence) {
  if (confidence === "reference-backed") {
    return "카탈로그 매칭";
  }

  if (confidence === "partial-reference") {
    return "부분 매칭";
  }

  return "자유 입력 기반";
}
