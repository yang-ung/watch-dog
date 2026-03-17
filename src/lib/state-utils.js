import { WATCH_CONFIG } from "../config.js";

/**
 * 기본값이 배열/객체인 state는 같은 참조를 재사용하면 이후 reducer가 예기치 않게 공유 상태를 만들 수 있다.
 * 이 POC는 불변 업데이트를 지키지만, 체크포인터 직렬화 전후 동작을 더 안전하게 유지하려고 기본값 시점마다 복제본을 만든다.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
export function cloneDefaultValue(value) {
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
 * @returns {string | null}
 */
export function normalizeText(value) {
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
export function normalizeFieldValue(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return normalizeText(value);
}

/**
 * @param {typeof import("../state.js").WatchGraphState.State | Record<string, unknown>} source
 * @returns {{ Product: string | null, Defect: string | null, Firmware: string | null, Dump: string | null, Slot: string | null }}
 */
export function pickRequiredFields(source) {
  return {
    Product: normalizeText(source?.Product),
    Defect: normalizeText(source?.Defect),
    Firmware: normalizeText(source?.Firmware),
    Dump: normalizeText(source?.Dump),
    Slot: normalizeText(source?.Slot)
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
export function mergeFieldUpdates(currentFields, extracted) {
  const nextFields = { ...currentFields };

  for (const fieldName of WATCH_CONFIG.requiredFields) {
    const nextValue = normalizeFieldValue(extracted?.[fieldName]);

    if (nextValue) {
      nextFields[fieldName] = nextValue;
    }
  }

  return nextFields;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function hasValue(value) {
  return typeof value === "string" && value.trim().length > 0;
}
