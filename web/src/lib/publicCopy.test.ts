import { describe, expect, test } from "vitest";
import type { Broker } from "../api/generated/Broker";
import type { KiwoomLinkProblem } from "../api/generated/KiwoomLinkProblem";
import type { TradingCapabilities } from "../api/generated/contract/profile/TradingCapabilities";
import * as keyOwnerCopy from "../features/direct-feed/keyOwnerCopy";
import * as directFeedCopy from "../vault-client/directFeedCopy";
import * as todayOnlyNotice from "../features/journal-page/TodayOnlyNotice";
import * as ruleText from "../features/journal-page/rules/ruleText";
import * as orderAccount from "../features/order/orderAccount";
import * as orderCapabilities from "../orders/order/orderCapabilities";
import * as orderStatusText from "../features/order/statusText";
import * as unresolvedText from "../features/order/unresolvedText";
import * as alertText from "../features/price-alerts/alertText";
import * as etfAlertText from "../features/price-alerts/etfAlertText";
import * as indicatorAlertText from "../features/price-alerts/indicatorAlertText";
import * as relayLimitsCopy from "../features/relay-limits/copy";
import * as linkText from "../features/status/linkText";
import * as sunsetCopy from "../features/sunset/copy";
import * as targetText from "../features/system-settings/targetText";
import { BROKERS } from "./brokers";
import {
  collectExportedStrings,
  findCopyModuleRegistryGaps,
  findDuplicateForbiddenDefinitions,
  findForbiddenPublicCopy,
  findPublicCopyViolations,
  FORBIDDEN_PUBLIC_COPY,
  FORBIDDEN_PUBLIC_COPY_TERMS,
} from "./publicCopy";

const CANONICAL_FORBIDDEN_PATH = "/src/lib/publicCopy.ts";

const ALL_RAW_SOURCES = import.meta.glob<string>(
  ["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/api/generated/**"],
  { query: "?raw", import: "default", eager: true },
);

const DISCOVERED_COPY_MODULE_PATHS = Object.keys(
  import.meta.glob(
    [
      "/src/**/copy.ts",
      "/src/**/*Copy.ts",
      "/src/**/*Text.ts",
      "/src/**/*Guides.ts",
      "/src/**/*Portal.ts",
      "!/src/**/*.test.{ts,tsx}",
      "!/src/api/generated/**",
      "!/src/lib/publicCopy.ts",
    ],
  ),
);

const EXPORTED_TEXT_ARRAY_MODULE_PATHS = Object.entries(ALL_RAW_SOURCES)
  .filter(([, text]) => /export const [A-Z0-9_]+_TEXTS\b/.test(text))
  .map(([path]) => path);

const CHECKED_PUBLIC_COPY_MODULES: Readonly<Record<string, Record<string, unknown>>> = {
  "/src/vault-client/directFeedCopy.ts": directFeedCopy,
  "/src/features/direct-feed/keyOwnerCopy.ts": keyOwnerCopy,
  "/src/features/order/unresolvedText.ts": unresolvedText,
  "/src/features/journal-page/TodayOnlyNotice.tsx": todayOnlyNotice,
  "/src/features/journal-page/rules/ruleText.ts": ruleText,
  "/src/features/order/orderAccount.ts": orderAccount,
  "/src/features/price-alerts/alertText.ts": alertText,
  "/src/features/price-alerts/etfAlertText.ts": etfAlertText,
  "/src/features/price-alerts/indicatorAlertText.ts": indicatorAlertText,
  "/src/orders/order/orderCapabilities.ts": orderCapabilities,
  "/src/features/sunset/copy.ts": sunsetCopy,
  "/src/features/relay-limits/copy.ts": relayLimitsCopy,
  "/src/features/order/statusText.ts": orderStatusText,
  "/src/features/status/linkText.ts": linkText,
  "/src/features/system-settings/targetText.ts": targetText,
};

const BROKER_SELECTION_AND_KEY_SETUP_ALLOWLIST: Readonly<Record<string, string>> = {
  "/src/lib/brokerGuides.ts": "broker_picker_and_key_issue_guide",
  "/src/lib/kiwoomPortal.ts": "broker_portal_key_setup_steps",
  "/src/lib/brokers.ts": "broker_picker_catalog",
  "/src/features/system-settings/kisAccount.ts": "key_settings_account_shape_hint",
  "/src/features/system-settings/kiwoomPanel.ts": "key_settings_broker_panel_notice",
  "/src/features/system-settings/kiwoomUsage.ts": "key_settings_broker_usage_notice",
};

const NON_COPY_TEXT_HELPER_ALLOWLIST: Readonly<Record<string, string>> = {
  "/src/features/backtest-page/codeText.ts": "python_strategy_source_helper",
  "/src/features/backtest-page/failureText.ts": "rate_limit_retry_formatter",
  "/src/features/backtest-page/report/wonText.ts": "won_amount_formatter",
  "/src/features/etf-page/desktop/etfText.ts": "etf_number_and_date_formatter",
  "/src/features/home/reasonText.ts": "news_reason_phrase_cleaner",
};

const ALL_BROKERS: readonly Broker[] = ["kiwoom", "kis"];
const FULL_CAPABILITIES: TradingCapabilities = BROKERS.kiwoom.trading;
const KRX_ONLY_CAPABILITIES: TradingCapabilities = { ...FULL_CAPABILITIES, venues: ["krx"] };
const SOR_ONLY_CAPABILITIES: TradingCapabilities = { ...FULL_CAPABILITIES, venues: ["sor"], prices: ["limit"], amend: "none" };

const ALL_LINK_PROBLEMS: readonly KiwoomLinkProblem[] = [
  "authBlocked8050",
  "keyNeedsCheck",
  "issueIntervalWait",
  "authUncertain",
  "network",
  "tokenFileUnusable",
  "pathStopped",
  "keyFileUnusable",
  "upstreamNotAnswering",
];

function orderCapabilityNotices(): readonly string[] {
  const notices: string[] = [orderCapabilities.AMEND_UNSUPPORTED_TEXT];
  for (const broker of ALL_BROKERS) {
    for (const [capabilities, wanted] of [
      [KRX_ONLY_CAPABILITIES, "combined"],
      [KRX_ONLY_CAPABILITIES, "nxt"],
      [SOR_ONLY_CAPABILITIES, "krx"],
    ] as const) {
      const choice = orderCapabilities.settleRoute(capabilities, wanted, false, broker);
      if (choice.notice !== null) notices.push(choice.notice);
    }
  }
  return notices;
}

function linkStatusTexts(): readonly string[] {
  const texts: string[] = [linkText.LINK_FAILED_TEXT];
  for (const state of ["noKey", "disconnected", "connecting", "connected"] as const) {
    const line = linkText.linkUserText({ state, problem: null });
    if (line !== null) texts.push(line);
  }
  for (const problem of ALL_LINK_PROBLEMS) {
    const line = linkText.linkUserText({ state: "failed", problem });
    if (line !== null) texts.push(line);
  }
  return texts;
}

describe("공개 문구 금지어 규칙", () => {
  test("증권사 이름·오류 코드·점검·장애·게이트웨이를 잡는다", () => {
    for (const sample of [
      "이 계좌(키움)는 지원하지 않습니다",
      "이 계좌(한투)는 지원하지 않습니다",
      "한국투자 응답 없음",
      "오류 8005",
      "오류 8050",
      "오류 1904",
      "정기 점검 중",
      "시스템 장애 발생",
      "게이트웨이에 연결할 수 없습니다",
      "수집기 응답 없음",
      "수집 끊김",
    ]) {
      expect(findForbiddenPublicCopy(sample), sample).not.toBeNull();
    }
    expect(findForbiddenPublicCopy("이 계좌는 SOR 경로를 지원하지 않아 KRX로 바꿨습니다")).toBeNull();
    expect(findForbiddenPublicCopy("이 키를 다른 곳에서 쓰고 있습니다(다른 기기)")).toBeNull();
  });

  test("등록 목록에 빠진 새 문구 모듈과 낡은 허용 목록을 잡아낸다", () => {
    const allSources = new Set(["/src/features/a/copy.ts", "/src/features/b/copy.ts"]);
    const gaps = findCopyModuleRegistryGaps(
      ["/src/features/a/copy.ts", "/src/features/b/copy.ts"],
      allSources,
      new Set(["/src/features/a/copy.ts", "/src/features/gone/copy.ts"]),
      new Set(["/src/features/stale/copy.ts"]),
    );
    expect(gaps).toEqual({
      unregistered: ["/src/features/b/copy.ts"],
      missingChecked: ["/src/features/gone/copy.ts"],
      missingAllowlisted: ["/src/features/stale/copy.ts"],
      overlap: [],
    });
  });

  test("금지어 정규식 중복 정의를 잡아낸다", () => {
    const duplicates = findDuplicateForbiddenDefinitions(
      [
        { path: CANONICAL_FORBIDDEN_PATH, text: "export const FORBIDDEN_PUBLIC_COPY = /키움|한투|점검/;" },
        { path: "/src/features/dup/copy.ts", text: "export const FORBIDDEN_WORDS = /키움|한투|한국투자|점검/;" },
      ],
      CANONICAL_FORBIDDEN_PATH,
    );
    expect(duplicates).toEqual(["/src/features/dup/copy.ts"]);
  });
});

describe("공개 화면 문구 전체 검사", () => {
  test("화면 소스 어디에도 수집이라는 말이 없다", () => {
    const paths = Object.entries(ALL_RAW_SOURCES).filter(([, text]) => text.includes("수집")).map(([path]) => path);
    expect(paths).toEqual([]);
  });

  test("금지어 목록의 정의는 publicCopy 한 곳뿐이다", () => {
    expect(directFeedCopy.FORBIDDEN_WORDS).toBe(FORBIDDEN_PUBLIC_COPY);
    expect(sunsetCopy.SUNSET_FORBIDDEN_WORDS).toBe(FORBIDDEN_PUBLIC_COPY);
    const sources = Object.entries(ALL_RAW_SOURCES).map(([path, text]) => ({ path, text }));
    expect(findDuplicateForbiddenDefinitions(sources, CANONICAL_FORBIDDEN_PATH)).toEqual([]);
  });

  test("발견된 모든 문구 모듈은 검사 대상 또는 설정·마법사 허용 목록에 등록돼 있다", () => {
    const discovered = [...new Set([...DISCOVERED_COPY_MODULE_PATHS, ...EXPORTED_TEXT_ARRAY_MODULE_PATHS])];
    const allowlisted = new Set([
      ...Object.keys(BROKER_SELECTION_AND_KEY_SETUP_ALLOWLIST),
      ...Object.keys(NON_COPY_TEXT_HELPER_ALLOWLIST),
    ]);
    const gaps = findCopyModuleRegistryGaps(
      discovered,
      new Set(Object.keys(ALL_RAW_SOURCES)),
      new Set(Object.keys(CHECKED_PUBLIC_COPY_MODULES)),
      allowlisted,
    );
    expect(gaps).toEqual({ unregistered: [], missingChecked: [], missingAllowlisted: [], overlap: [] });
  });

  test("등록된 모든 공개 문구 모듈의 내보낸 문자열 상수에 금지어가 없다", () => {
    const kiwoomSeatTexts = new Set(directFeedCopy.KIWOOM_SEAT_TEXTS);
    const nonKiwoomForbidden = new RegExp(FORBIDDEN_PUBLIC_COPY_TERMS.filter((term) => term !== "키움").join("|"));
    const groups = Object.entries(CHECKED_PUBLIC_COPY_MODULES).map(
      ([path, mod]): readonly [string, readonly string[]] => [
        path,
        path === "/src/vault-client/directFeedCopy.ts"
          ? collectExportedStrings(mod).filter((text) => !kiwoomSeatTexts.has(text))
          : collectExportedStrings(mod),
      ],
    );
    for (const [path, texts] of groups) {
      expect(texts.length, path).toBeGreaterThan(0);
    }
    expect(findPublicCopyViolations(groups)).toEqual([]);
    for (const text of directFeedCopy.KIWOOM_SEAT_TEXTS) {
      expect(text, text).not.toMatch(nonKiwoomForbidden);
    }
  });

  test("직결·주문·퇴역·중계 안내 문구 묶음 전체에 금지어가 없다", () => {
    const groups: readonly (readonly [string, readonly string[]])[] = [
      ["직결 키·자리·IP", directFeedCopy.DIRECT_TEXTS],
      ["결과 모름", [...unresolvedText.UNRESOLVED_TEXTS, unresolvedText.acceptedText("0001234")]],
      ["오늘만 안내", [todayOnlyNotice.TODAY_ONLY_TEXT, todayOnlyNotice.BACK_TO_TODAY_TEXT, todayOnlyNotice.PAST_UNAVAILABLE_DETAIL_TEXT, todayOnlyNotice.pastLimitText("2026-08-21")]],
      ["주문 잠금", [orderAccount.ORDER_LOCK_TEXT, orderAccount.FALLBACK_NOTICE, orderAccount.MANAGE_ACCOUNTS_TEXT]],
      ["주문 가능 여부 안내", orderCapabilityNotices()],
      ["앱 전용 주문 퇴역 안내", [sunsetCopy.SUNSET_TITLE, sunsetCopy.SUNSET_TEXT, sunsetCopy.SUNSET_CONFIRM_ACTION]],
      [
        "중계 한도",
        [
          relayLimitsCopy.relayChipText(2),
          ...relayLimitsCopy.relayExplanationLines(100),
          relayLimitsCopy.RELAY_REGISTER_PROMPT,
          relayLimitsCopy.RELAY_REGISTER_ACTION,
          relayLimitsCopy.NOT_REALTIME_TEXT,
          relayLimitsCopy.RELAY_LIMITED_LABEL,
          relayLimitsCopy.notRealtimeLine(null, null),
          relayLimitsCopy.notRealtimeLine("not_collected", 2),
          relayLimitsCopy.notRealtimeLine("over_quota", 100),
          relayLimitsCopy.notRealtimeLine("over_quota", null),
        ],
      ],
      ["시세 연결 안내", linkStatusTexts()],
    ];
    for (const [group, texts] of groups) {
      expect(texts.length, group).toBeGreaterThan(0);
    }
    expect(findPublicCopyViolations(groups)).toEqual([]);
  });

  test("F11a 회귀: 주문 경로 안내에 키움·한투 이름이 들어가지 않는다", () => {
    for (const broker of ALL_BROKERS) {
      const routeNotice = orderCapabilities.settleRoute(KRX_ONLY_CAPABILITIES, "combined", false, broker).notice;
      expect(routeNotice).toBe("이 계좌는 SOR 경로를 지원하지 않아 KRX로 바꿨습니다");
      expect(findForbiddenPublicCopy(routeNotice!)).toBeNull();
    }
  });
});
