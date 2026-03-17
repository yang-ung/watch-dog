const ANSI_GRAY = "\u001b[90m";
const ANSI_RESET = "\u001b[0m";

/**
 * reasoning 출력은 모델마다 두 형태가 섞일 수 있다.
 * Ollama가 `reasoning_content`를 별도 필드로 주면 그 값을 즉시 회색으로 찍고,
 * 그렇지 않고 `<think>` 블록을 본문에 섞어 보내면 보조 파서가 본문과 추론을 분리한다.
 *
 * @returns {{ consume: (reasoningText: string | null, visibleCandidate: string) => string, flush: () => string }}
 */
export function createReasoningPrinter() {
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
