import { WATCH_CONFIG } from "./config.js";
import { normalizeText } from "./lib/state-utils.js";

/**
 * 이 카탈로그는 실제 운영 DB가 들어오기 전까지 질문과 리포트의 기준면 역할을 한다.
 * 제품/불량 정의를 먼저 고정해 두면, LLM이 자유 텍스트만 보고 과도하게 일반화하는 문제를 줄일 수 있다.
 */
export const WATCH_CATALOG = Object.freeze({
  products: [
    {
      id: "pm9a3",
      label: "PM9A3",
      vendor: "Samsung",
      family: "Datacenter NVMe",
      aliases: ["pm9a3", "삼성 pm9a3"],
      firmwareBaselines: ["GDC7302Q", "GDC7402Q", "1B2QKXG7"],
      supportedSlots: ["0", "1", "2", "3", "4", "5", "6", "7"],
      supportedDefects: ["read_fail", "slow_response", "unsafe_shutdown"],
      notes: [
        "엔터프라이즈 서버에서는 Slot 국소성 비교가 중요하다.",
        "Firmware 편차가 재현성에 영향을 주므로 버전 확인이 우선이다."
      ]
    },
    {
      id: "pm983",
      label: "PM983",
      vendor: "Samsung",
      family: "PCIe Gen3 NVMe",
      aliases: ["pm983", "삼성 pm983"],
      firmwareBaselines: ["EDA7302Q", "EDA7602Q"],
      supportedSlots: ["0", "1", "2", "3"],
      supportedDefects: ["read_fail", "link_down", "unsafe_shutdown"],
      notes: [
        "구형 플랫폼과 함께 쓰이는 경우 Link 상태 점검 비중이 크다.",
        "호스트 BIOS/백플레인 조합 영향이 크므로 경로 비교가 필요하다."
      ]
    },
    {
      id: "cm6",
      label: "CM6",
      vendor: "Kioxia",
      family: "Datacenter NVMe",
      aliases: ["cm6", "kioxia cm6"],
      firmwareBaselines: ["0109", "0112"],
      supportedSlots: ["0", "1", "2", "3", "4", "5", "6", "7"],
      supportedDefects: ["slow_response", "link_down", "read_fail"],
      notes: [
        "고부하 구간에서는 응답 지연과 경로 이상을 함께 봐야 한다.",
        "호스트 부하와 latency 분포를 같이 보지 않으면 원인 축소가 느리다."
      ]
    },
    {
      id: "p5510",
      label: "P5510",
      vendor: "Solidigm",
      family: "PCIe Gen4 NVMe",
      aliases: ["p5510", "intel p5510", "solidigm p5510"],
      firmwareBaselines: ["VDV10131", "VDV10152"],
      supportedSlots: ["0", "1", "2", "3", "4", "5", "6", "7"],
      supportedDefects: ["slow_response", "metadata_corruption", "unsafe_shutdown"],
      notes: [
        "메타데이터 손상 의심 시 dump 확보 시점이 매우 중요하다.",
        "전원 이벤트와 Firmware 조합을 같이 봐야 재현성이 잡힌다."
      ]
    }
  ],
  defects: [
    {
      id: "read_fail",
      label: "Read Fail",
      aliases: ["read fail", "read error", "읽기 실패", "읽기 에러", "unc read"],
      summary: "Host read 요청 실패 또는 미디어/ECC 관련 오류가 함께 관측되는 증상",
      statusChecks: [
        "미디어 오류 카운터와 ECC 관련 지표를 먼저 확인한다.",
        "동일 Slot에서 재현되는지와 다른 Slot로 이동 시 증상이 유지되는지 비교한다.",
        "Firmware 버전 차이로 재현성 편차가 있는지 확인한다."
      ],
      probableCauses: [
        "펌웨어 라인 편차 또는 알려진 read path 이슈",
        "특정 Slot 또는 백플레인 경로 이상",
        "덤프 수집 시점과 오류 시점 불일치"
      ],
      recommendedActions: [
        "같은 Product와 Firmware 조합의 정상 장비 로그와 비교한다.",
        "문제 Slot 고정 후 재현 로그를 2회 이상 재수집한다.",
        "덤프에서 미디어 신호와 경로 신호를 우선 분리한다."
      ]
    },
    {
      id: "slow_response",
      label: "Slow Response",
      aliases: ["slow response", "latency spike", "응답 지연", "느림", "지연"],
      summary: "명시적 오류 없이 latency 급증 또는 timeout 전조가 관측되는 증상",
      statusChecks: [
        "평시 대비 latency 분포와 급등 구간을 확인한다.",
        "Firmware baseline과 비교해 알려진 지연 이슈 라인인지 확인한다.",
        "호스트 부하, 온도, 큐 깊이와 함께 dump를 본다."
      ],
      probableCauses: [
        "부하 조건과 펌웨어 조합에서 발생하는 지연 편차",
        "링크 재시도 또는 일시적 path degradation",
        "덤프 수집 시점과 사용자가 체감한 지연 시점의 차이"
      ],
      recommendedActions: [
        "지연 구간 전후 30초 범위 로그를 함께 수집한다.",
        "동일 모델, 동일 Firmware 장비와 latency 분포를 비교한다.",
        "부하 조건을 고정한 재현 테스트를 수행한다."
      ]
    },
    {
      id: "unsafe_shutdown",
      label: "Unsafe Shutdown",
      aliases: ["unsafe shutdown", "power loss", "전원 차단", "비정상 종료"],
      summary: "비정상 전원 이벤트 이후 SMART 또는 로그 이상 징후가 남는 증상",
      statusChecks: [
        "전원 이벤트 직후 dump인지 여부를 확인한다.",
        "메타데이터 무결성 손상 여부를 함께 본다.",
        "동일 장비군에서 Firmware 차이로 회복 동작이 달라지는지 확인한다."
      ],
      probableCauses: [
        "전원 이벤트 이후 복구 경로 진입",
        "메타데이터 재구성 중 타이밍 이슈",
        "재기동 후 로그 보존 범위 한계"
      ],
      recommendedActions: [
        "전원 이벤트 직후와 안정화 후 dump를 모두 확보한다.",
        "재부팅 횟수와 시간축을 기록해 비교한다.",
        "동일 Firmware 장비군에서 회복 여부를 교차 검증한다."
      ]
    },
    {
      id: "link_down",
      label: "Link Down",
      aliases: ["link down", "pcie down", "링크 다운", "링크 끊김"],
      summary: "호스트와의 링크 유지 실패 또는 재협상 반복이 관측되는 증상",
      statusChecks: [
        "특정 Slot에만 국소적인지 확인한다.",
        "백플레인 또는 보드 교체 후 증상 위치가 이동하는지 확인한다.",
        "Firmware보다 먼저 경로 물리 계층을 의심한다."
      ],
      probableCauses: [
        "백플레인 또는 보드 경로 문제",
        "특정 Slot 접촉 불량",
        "드물게 펌웨어/호스트 조합 이슈"
      ],
      recommendedActions: [
        "Slot 교차 장착으로 증상 이동 여부를 본다.",
        "호스트 로그와 장치 로그의 타임라인을 맞춘다.",
        "링크 협상 속도와 재시도 횟수를 기록한다."
      ]
    },
    {
      id: "metadata_corruption",
      label: "Metadata Corruption",
      aliases: ["metadata corruption", "metadata error", "메타데이터 손상", "mapping error"],
      summary: "주소 변환 테이블 또는 메타데이터 영역 손상 의심 증상",
      statusChecks: [
        "문제 dump가 손상 직후 수집된 것인지 확인한다.",
        "Unsafe Shutdown 이력과 함께 비교한다.",
        "재현 후 동일 블록 또는 동일 워크로드에서 반복되는지 확인한다."
      ],
      probableCauses: [
        "전원 이벤트 이후 메타데이터 복구 실패",
        "특정 Firmware 라인의 mapping handling 이슈",
        "dump 수집 시점 차이로 근거가 약화된 상태"
      ],
      recommendedActions: [
        "재현 직후 dump를 우선 확보한다.",
        "Firmware 버전과 전원 이벤트 이력을 함께 묶어 비교한다.",
        "동일 워크로드 재현성을 확인한다."
      ]
    }
  ]
});

/**
 * @typedef {{
 *   required_fields: string[],
 *   products: { label: string, vendor: string, family: string, firmware_baselines: string[] }[],
 *   defects: { label: string, summary: string, status_checks: string[] }[]
 * }} CatalogMeta
 */

/**
 * @param {{ Product: string | null, Defect: string | null, Firmware: string | null, Dump: string | null, Slot: string | null }} fields
 * @returns {{
 *   confidence: "reference-backed" | "partial-reference" | "free-text",
 *   product: { value: string | null, matched: boolean, label: string | null, detail: string, notes: string[] | null },
 *   defect: { value: string | null, matched: boolean, label: string | null, detail: string, summary: string | null, statusChecks: string[], probableCauses: string[], recommendedActions: string[] },
 *   firmware: { value: string | null, status: string, detail: string },
 *   dump: { value: string | null, status: string, detail: string },
 *   slot: { value: string | null, status: string, detail: string },
 *   basis: string[],
 *   limitations: string[]
 * }}
 */
export function buildGroundingContext(fields) {
  const matchedProduct = findProduct(fields.Product);
  const matchedDefect = findDefect(fields.Defect);
  const defectSupportedByProduct =
    Boolean(matchedProduct && matchedDefect) &&
    matchedProduct.supportedDefects.includes(matchedDefect.id);
  const productDetail = buildProductDetail(fields.Product, matchedProduct);
  const defectDetail = buildDefectDetail(fields.Defect, matchedDefect);
  const firmware = buildFirmwareDetail(fields.Firmware, matchedProduct);
  const dump = buildDumpDetail(fields.Dump);
  const slot = buildSlotDetail(fields.Slot, matchedProduct);
  const basis = [];
  const limitations = [];

  if (matchedProduct) {
    basis.push(
      `${matchedProduct.label}를 ${matchedProduct.vendor} ${matchedProduct.family} 기준 제품으로 매칭했다.`
    );
  } else if (normalizeText(fields.Product)) {
    limitations.push(
      `Product "${fields.Product}"는 로컬 카탈로그에 직접 매칭되지 않아 자유 입력으로 유지했다.`
    );
  }

  if (matchedDefect) {
    basis.push(`${matchedDefect.label} 증상 기준 점검 축과 권고 조치를 응답 근거에 포함한다.`);
  } else if (normalizeText(fields.Defect)) {
    limitations.push(
      `Defect "${fields.Defect}"는 기준 불량 분류와 직접 매칭되지 않아 일반 분석으로 처리한다.`
    );
  }

  if (matchedProduct && matchedDefect && !defectSupportedByProduct) {
    limitations.push(
      `${matchedProduct.label} 카탈로그에서 ${matchedDefect.label} 증상은 기본 지원 불량 축이 아니므로 교차 검증이 필요하다.`
    );
  }

  if (firmware.status === "aligned") {
    basis.push(firmware.detail);
  } else if (firmware.status === "review") {
    limitations.push(firmware.detail);
  }

  if (slot.status === "supported") {
    basis.push(slot.detail);
  } else if (slot.status === "review") {
    limitations.push(slot.detail);
  }

  if (dump.status === "captured") {
    basis.push(dump.detail);
  }

  return {
    confidence:
      matchedProduct && matchedDefect && defectSupportedByProduct
        ? "reference-backed"
        : matchedProduct || matchedDefect
          ? "partial-reference"
          : "free-text",
    product: {
      value: fields.Product,
      matched: Boolean(matchedProduct),
      label: matchedProduct?.label ?? normalizeText(fields.Product),
      detail: productDetail,
      notes: matchedProduct ? [...matchedProduct.notes] : null
    },
    defect: {
      value: fields.Defect,
      matched: Boolean(matchedDefect),
      label: matchedDefect?.label ?? normalizeText(fields.Defect),
      detail: defectDetail,
      summary: matchedDefect?.summary ?? null,
      statusChecks: matchedDefect ? [...matchedDefect.statusChecks] : [],
      probableCauses: matchedDefect ? [...matchedDefect.probableCauses] : [],
      recommendedActions: matchedDefect ? [...matchedDefect.recommendedActions] : []
    },
    firmware,
    dump,
    slot,
    basis,
    limitations
  };
}

/**
 * UI가 기준 데이터를 보여줄 때 전체 카탈로그 원본 구조까지 알 필요는 없다.
 * 그래서 응답은 간결한 preview 형태로 평탄화해 `/meta`에서 내려준다.
 *
 * @returns {CatalogMeta}
 */
export function buildCatalogMeta() {
  return {
    required_fields: [...WATCH_CONFIG.requiredFields],
    products: WATCH_CATALOG.products.map((product) => ({
      label: product.label,
      vendor: product.vendor,
      family: product.family,
      firmware_baselines: [...product.firmwareBaselines]
    })),
    defects: WATCH_CATALOG.defects.map((defect) => ({
      label: defect.label,
      summary: defect.summary,
      status_checks: defect.statusChecks.slice(0, 2)
    }))
  };
}

/**
 * @param {ReturnType<typeof buildGroundingContext> | null | undefined} grounding
 * @returns {string}
 */
export function formatGroundingForPrompt(grounding) {
  return JSON.stringify(grounding ?? {}, null, 2);
}

/**
 * @typedef {{
 *   getMeta: () => Promise<CatalogMeta> | CatalogMeta,
 *   resolveGrounding: (fields: { Product: string | null, Defect: string | null, Firmware: string | null, Dump: string | null, Slot: string | null }) => Promise<ReturnType<typeof buildGroundingContext>> | ReturnType<typeof buildGroundingContext>
 * }} CatalogProvider
 */

/**
 * 실제 API가 붙더라도 `app`/`graph`가 구현체를 직접 알 필요가 없도록,
 * provider 형태로 경계를 고정해 두면 정적 카탈로그에서 외부 API로의 전환 비용이 줄어든다.
 *
 * @returns {CatalogProvider}
 */
export function createStaticCatalogProvider() {
  return {
    getMeta() {
      return buildCatalogMeta();
    },
    resolveGrounding(fields) {
      return buildGroundingContext(fields);
    }
  };
}

/**
 * @param {string | null} value
 * @returns {typeof WATCH_CATALOG.products[number] | null}
 */
export function findProduct(value) {
  return findByAliases(WATCH_CATALOG.products, value);
}

/**
 * @param {string | null} value
 * @returns {typeof WATCH_CATALOG.defects[number] | null}
 */
export function findDefect(value) {
  return findByAliases(WATCH_CATALOG.defects, value);
}

/**
 * @param {Array<{ aliases: string[], label: string }>} items
 * @param {string | null} value
 * @returns {typeof items[number] | null}
 */
function findByAliases(items, value) {
  const normalizedValue = normalizeCatalogKey(value);

  if (!normalizedValue) {
    return null;
  }

  let bestMatch = null;
  let bestScore = 0;

  for (const item of items) {
    const aliasKeys = [item.label, ...item.aliases].map(normalizeCatalogKey).filter(Boolean);

    for (const aliasKey of aliasKeys) {
      const score =
        aliasKey === normalizedValue
          ? 3
          : normalizedValue.includes(aliasKey) || aliasKey.includes(normalizedValue)
            ? 2
            : 0;

      if (score > bestScore) {
        bestScore = score;
        bestMatch = item;
      }
    }
  }

  return bestMatch;
}

/**
 * @param {string | null} value
 * @returns {string}
 */
function normalizeCatalogKey(value) {
  return (
    normalizeText(value)
      ?.toLowerCase()
      .replaceAll(/[^a-z0-9가-힣]/g, "") ?? ""
  );
}

/**
 * @param {string | null} inputValue
 * @param {typeof WATCH_CATALOG.products[number] | null} matchedProduct
 * @returns {string}
 */
function buildProductDetail(inputValue, matchedProduct) {
  if (!normalizeText(inputValue)) {
    return "Product 값이 아직 없다.";
  }

  if (matchedProduct) {
    return `${matchedProduct.label} 카탈로그 매칭 완료. 지원 불량 축과 Firmware 기준을 함께 사용할 수 있다.`;
  }

  return "Product는 입력되었지만 로컬 기준 데이터와 직접 매칭되지 않았다.";
}

/**
 * @param {string | null} inputValue
 * @param {typeof WATCH_CATALOG.defects[number] | null} matchedDefect
 * @returns {string}
 */
function buildDefectDetail(inputValue, matchedDefect) {
  if (!normalizeText(inputValue)) {
    return "Defect 값이 아직 없다.";
  }

  if (matchedDefect) {
    return `${matchedDefect.label} 증상 기준 점검 항목과 원인 후보를 사용할 수 있다.`;
  }

  return "Defect는 입력되었지만 로컬 불량 분류와 직접 매칭되지 않았다.";
}

/**
 * @param {string | null} value
 * @param {typeof WATCH_CATALOG.products[number] | null} matchedProduct
 * @returns {{ value: string | null, status: string, detail: string }}
 */
function buildFirmwareDetail(value, matchedProduct) {
  const normalizedValue = normalizeText(value);

  if (!normalizedValue) {
    return {
      value: null,
      status: "pending",
      detail: "Firmware 정보가 아직 없어 펌웨어 라인 비교를 수행할 수 없다."
    };
  }

  if (!matchedProduct) {
    return {
      value: normalizedValue,
      status: "provided",
      detail: `Firmware ${normalizedValue}는 받았지만 Product 기준이 없어 baseline 비교는 보류했다.`
    };
  }

  if (matchedProduct.firmwareBaselines.includes(normalizedValue)) {
    return {
      value: normalizedValue,
      status: "aligned",
      detail: `Firmware ${normalizedValue}는 ${matchedProduct.label} 기준 baseline 목록과 일치한다.`
    };
  }

  return {
    value: normalizedValue,
    status: "review",
    detail: `Firmware ${normalizedValue}는 ${matchedProduct.label} 기준 baseline(${matchedProduct.firmwareBaselines.join(", ")})과 다르다.`
  };
}

/**
 * @param {string | null} value
 * @returns {{ value: string | null, status: string, detail: string }}
 */
function buildDumpDetail(value) {
  const normalizedValue = normalizeText(value);

  if (!normalizedValue) {
    return {
      value: null,
      status: "pending",
      detail: "Dump 정보가 아직 없어 실제 로그 근거를 확보하지 못했다."
    };
  }

  return {
    value: normalizedValue,
    status: "captured",
    detail: `Dump ${normalizedValue}가 확보된 상태로 간주하고, 분석은 이 dump가 존재한다는 전제 위에서 진행한다.`
  };
}

/**
 * @param {string | null} value
 * @param {typeof WATCH_CATALOG.products[number] | null} matchedProduct
 * @returns {{ value: string | null, status: string, detail: string }}
 */
function buildSlotDetail(value, matchedProduct) {
  const normalizedValue = normalizeText(value);

  if (!normalizedValue) {
    return {
      value: null,
      status: "pending",
      detail: "Slot 정보가 아직 없어 위치 기반 격리 판단을 할 수 없다."
    };
  }

  if (!matchedProduct) {
    return {
      value: normalizedValue,
      status: "provided",
      detail: `Slot ${normalizedValue}는 받았지만 Product 기준이 없어 지원 범위 비교는 보류했다.`
    };
  }

  if (matchedProduct.supportedSlots.includes(normalizedValue)) {
    return {
      value: normalizedValue,
      status: "supported",
      detail: `Slot ${normalizedValue}는 ${matchedProduct.label} 기준 지원 범위 안에 있다.`
    };
  }

  return {
    value: normalizedValue,
    status: "review",
    detail: `Slot ${normalizedValue}는 ${matchedProduct.label} 기준 일반 지원 범위(${matchedProduct.supportedSlots.join(", ")})와 다르다.`
  };
}
