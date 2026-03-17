import path from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";
import { HumanMessage } from "@langchain/core/messages";
import { z } from "zod";

import { createStaticCatalogProvider } from "./catalog.js";
import { WATCH_CONFIG } from "./config.js";
import { createWatchGraph } from "./graph.js";
import { TimeoutError, executeWithPolicy } from "./lib/async-policy.js";
import { pickRequiredFields } from "./lib/state-utils.js";
import { chatRequestSchema } from "./schemas.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const indexFilePath = path.resolve(__dirname, "..", "index.html");

/**
 * HTTP 계층은 그래프와 분리해 둬야 이후 REST API가 늘어나도 요청 검증/오류 형식은 여기서 통일할 수 있다.
 * provider를 인자로 주입하면 카탈로그 API 구현체 교체 시에도 이 파일의 라우팅 구조는 그대로 유지된다.
 *
 * @param {{ catalogProvider?: import("./catalog.js").CatalogProvider }} [options]
 * @returns {import("express").Express}
 */
export function createWatchApp(options = {}) {
  const catalogProvider = options.catalogProvider ?? createStaticCatalogProvider();
  const graph = createWatchGraph({
    catalogProvider
  });
  const app = express();

  app.use(express.json());

  app.get("/", (_request, response) => {
    response.sendFile(indexFilePath);
  });

  app.get("/meta", async (_request, response) => {
    try {
      const meta = await catalogProvider.getMeta();
      response.json(meta);
    } catch (error) {
      response.status(500).json({
        error: formatServerError(error)
      });
    }
  });

  app.post("/chat", async (request, response) => {
    try {
      const body = chatRequestSchema.parse(request.body);
      const result = await executeWithPolicy(
        ({ signal }) =>
          graph.invoke(
            {
              messages: [new HumanMessage(body.message)]
            },
            {
              configurable: {
                thread_id: body.thread_id
              },
              signal
            }
          ),
        {
          operationName: "graph.invoke",
          timeoutMs: WATCH_CONFIG.graphInvokeTimeoutMs,
          attempts: 1
        }
      );

      response.json({
        thread_id: body.thread_id,
        kind: result.reportKind,
        reply: result.assistantReply,
        ready: result.isReady,
        missing_fields: result.missingFields,
        fields: pickRequiredFields(result),
        report: result.reportKind === "report" ? result.reportPayload : null,
        grounding: result.catalogContext
      });
    } catch (error) {
      const statusCode = isZodError(error) ? 400 : 500;
      response.status(statusCode).json({
        error: formatServerError(error)
      });
    }
  });

  return app;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function formatServerError(error) {
  if (isZodError(error)) {
    return error.issues[0]?.message ?? "요청 형식이 올바르지 않습니다.";
  }

  if (error instanceof TimeoutError) {
    return `요청 처리 시간이 제한(${error.timeoutMs}ms)을 초과했습니다. 잠시 후 다시 시도하세요.`;
  }

  const originalMessage =
    typeof error?.message === "string" ? error.message : "알 수 없는 서버 오류가 발생했습니다.";

  if (
    /ECONNREFUSED|fetch failed|model .* not found|not found, try pulling it first|404/i.test(
      originalMessage
    )
  ) {
    return [
      `Ollama(${WATCH_CONFIG.ollamaBaseUrl}) 또는 모델(${WATCH_CONFIG.modelName})을 사용할 수 없습니다.`,
      "Ollama 서버 실행 여부와 `ollama pull qwen3.5:latest` 완료 여부를 확인하세요."
    ].join(" ");
  }

  if (/timeout|timed out/i.test(originalMessage)) {
    return "외부 분석 서비스 응답이 지연되고 있습니다. 잠시 후 다시 시도하세요.";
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
