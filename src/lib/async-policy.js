/**
 * @typedef {{
 *   operationName: string,
 *   timeoutMs: number,
 *   attempts?: number,
 *   retryDelayMs?: number,
 *   shouldRetry?: (error: unknown) => boolean
 * }} AsyncPolicy
 */

export class TimeoutError extends Error {
  /**
   * @param {string} operationName
   * @param {number} timeoutMs
   */
  constructor(operationName, timeoutMs) {
    super(`${operationName} timed out after ${timeoutMs}ms`);
    this.name = "TimeoutError";
    this.operationName = operationName;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * 그래프 노드와 HTTP 계층에서 타임아웃/재시도를 중복 구현하면 정책이 쉽게 어긋난다.
 * 공통 실행기로 묶어두면 실제 외부 API 도입 후에도 설정값만 바꿔 동일한 실패 정책을 유지할 수 있다.
 *
 * @template T
 * @param {(context: { signal: AbortSignal, attempt: number }) => Promise<T>} task
 * @param {AsyncPolicy} policy
 * @returns {Promise<T>}
 */
export async function executeWithPolicy(task, policy) {
  const attempts = Math.max(1, policy.attempts ?? 1);
  const retryDelayMs = Math.max(0, policy.retryDelayMs ?? 0);
  const shouldRetry = policy.shouldRetry ?? (() => false);
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await executeAttempt(task, {
        operationName: policy.operationName,
        timeoutMs: policy.timeoutMs,
        attempt
      });
    } catch (error) {
      lastError = error;

      if (attempt >= attempts || !shouldRetry(error)) {
        throw error;
      }

      if (retryDelayMs > 0) {
        await sleep(retryDelayMs * attempt);
      }
    }
  }

  throw lastError;
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isRetryableError(error) {
  if (error instanceof TimeoutError) {
    return true;
  }

  const message = typeof error?.message === "string" ? error.message : "";
  return /timeout|timed out|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|429|503|temporarily unavailable|overloaded|socket|network/i.test(
    message
  );
}

/**
 * @template T
 * @param {(context: { signal: AbortSignal, attempt: number }) => Promise<T>} task
 * @param {{ operationName: string, timeoutMs: number, attempt: number }} options
 * @returns {Promise<T>}
 */
async function executeAttempt(task, options) {
  const controller = new AbortController();
  let timeoutHandle = null;

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      controller.abort();
      reject(new TimeoutError(options.operationName, options.timeoutMs));
    }, options.timeoutMs);
  });

  try {
    return await Promise.race([
      task({ signal: controller.signal, attempt: options.attempt }),
      timeoutPromise
    ]);
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

/**
 * @param {number} milliseconds
 * @returns {Promise<void>}
 */
function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}
