/**
 * @param {string | undefined} value
 * @param {number} fallback
 * @returns {number}
 */
function toPositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export const WATCH_CONFIG = Object.freeze({
  port: toPositiveInteger(process.env.PORT, 3000),
  ollamaBaseUrl: process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434",
  modelName: "qwen3.5:latest",
  requiredFields: ["Product", "Defect", "Firmware", "Dump", "Slot"],
  maxRecentTurns: 6,
  analystMaxPredict: 768,
  graphInvokeTimeoutMs: toPositiveInteger(process.env.GRAPH_INVOKE_TIMEOUT_MS, 60000),
  catalogTimeoutMs: toPositiveInteger(process.env.CATALOG_TIMEOUT_MS, 3000),
  extractorTimeoutMs: toPositiveInteger(process.env.EXTRACTOR_TIMEOUT_MS, 12000),
  analystTimeoutMs: toPositiveInteger(process.env.ANALYST_TIMEOUT_MS, 45000),
  llmRetryAttempts: toPositiveInteger(process.env.LLM_RETRY_ATTEMPTS, 2),
  llmRetryDelayMs: toPositiveInteger(process.env.LLM_RETRY_DELAY_MS, 250)
});
