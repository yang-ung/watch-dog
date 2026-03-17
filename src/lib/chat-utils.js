import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { WATCH_CONFIG } from "../config.js";

/**
 * @param {unknown} content
 * @returns {string}
 */
export function stringifyMessageContent(content) {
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
 * @param {unknown} message
 * @returns {"user" | "assistant" | "system"}
 */
export function getMessageRole(message) {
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
 * @param {unknown[]} messages
 * @returns {string}
 */
export function getLatestUserMessage(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];

    if (getMessageRole(message) === "user") {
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
export function buildRecentConversation(messages) {
  return messages
    .slice(-WATCH_CONFIG.maxRecentTurns * 2)
    .map((message) => ({
      role: getMessageRole(message),
      content: stringifyMessageContent(message?.content)
    }))
    .filter((item) => item.content.length > 0);
}

/**
 * @param {string} latestUserMessage
 * @returns {boolean}
 */
export function detectAnalysisRush(latestUserMessage) {
  return /(분석|결과|리포트).*(시작|줘|주세요|바로|빨리|즉시)|빨리.*(분석|결과|리포트)|지금.*(분석|결과|리포트)/u.test(
    latestUserMessage
  );
}

/**
 * @param {string} fieldName
 * @returns {string}
 */
export function buildFieldPrompt(fieldName) {
  const prompts = {
    Product: "Product 모델명을 알려주세요.",
    Defect: "Defect 증상을 알려주세요.",
    Firmware: "Firmware 버전을 알려주세요.",
    Dump: "Dump 파일명 또는 경로를 알려주세요.",
    Slot: "Slot 번호를 알려주세요."
  };

  return prompts[fieldName] ?? `${fieldName} 값을 알려주세요.`;
}
