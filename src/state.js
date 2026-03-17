import { Annotation, addMessages } from "@langchain/langgraph";
import { cloneDefaultValue } from "./lib/state-utils.js";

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

export const WatchGraphState = Annotation.Root({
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
  catalogContext: createStickyAnnotation(null),
  assistantReply: createStickyAnnotation(""),
  reportKind: createStickyAnnotation("ask_info"),
  reportPayload: createStickyAnnotation(null)
});
