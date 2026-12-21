import { describe, expect, test } from "vitest";

const BROKER_NAME_LITERAL = /키움|한투|한국투자/;
const BROKER_NAME_ACCESS = /(?:BROKERS\[[^\]]+\]|BROKER_GUIDE(?:\[[^\]]+\])?|BROKER_NAMES(?:\[[^\]]+\])?|\bguide)\??\.(?:name|shortName|keyLabelPrefix)\b|\{[^{}]*\b(?:shortName|keyLabelPrefix)\b[^{}]*\}\s*=\s*(?:BROKERS|BROKER_GUIDE|BROKER_NAMES)|\bWIZARD_BROKER_NAME\b/;

const SOURCES = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/api/generated/**", "!/src/test/**"], { query: "?raw", import: "default", eager: true });

const NAMED_ON_PURPOSE: Readonly<Record<string, string>> = {
  "/src/lib/brokerGuides.ts": "key_issue_guide",
  "/src/lib/brokerNames.ts": "key_issue_guide",
  "/src/lib/kiwoomPortal.ts": "key_issue_guide",
  "/src/vault-client/keyFlow.ts": "key_wizard",
  "/src/lib/brokers.ts": "broker_picker",
  "/src/features/system-settings/KiwoomKeyFields.tsx": "key_entry",
  "/src/features/system-settings/KiwoomIpHelp.tsx": "key_issue_guide",
  "/src/features/system-settings/kisAccount.ts": "key_entry",
  "/src/lib/publicCopy.ts": "forbidden_word_pattern",
  "/src/api/outage/upstreamOutage.ts": "vendor_text_filter",
  "/src/features/system-settings/kiwoomKeys.ts": "server_message_match",
  "/src/features/search/commands.ts": "hidden_search_keyword",
  "/src/vault-client/directFeedCopy.ts": "direct_seats_kiwoom_only",
};

const NAMES_THE_CHOSEN_BROKER: Readonly<Record<string, string>> = {
  "/src/vault-client/keyFlow.ts": "key_wizard",
  "/src/features/key-wizard/BrokerPickerCard.tsx": "broker_picker",
  "/src/features/key-wizard/IpRegisterCard.tsx": "key_wizard",
  "/src/features/setup-wizard/SetupWizard.tsx": "key_wizard",
  "/src/public-mode/PublicSetupWizard.tsx": "key_wizard",
  "/src/vault/main.ts": "key_entry",
  "/src/lib/keyShape.ts": "account_name_tag",
  "/src/features/direct-feed/AccountLane.tsx": "account_lane_link_label",
  "/src/features/direct-feed/AccountAddDetail.tsx": "key_issue_guide",
  "/src/features/direct-feed/BrokerGroup.tsx": "key_settings_group_heading",
  "/src/features/direct-feed/BrokerIpPanel.tsx": "key_issue_guide",
  "/src/features/direct-feed/IpRegisterSteps.tsx": "key_issue_guide",
  "/src/features/direct-feed/PortalLinks.tsx": "key_issue_guide",
  "/src/features/system-settings/AddKeyPanel.tsx": "broker_picker",
  "/src/features/system-settings/KiwoomAccountList.tsx": "key_settings_group_heading",
  "/src/features/system-settings/kiwoomKeys.ts": "account_name_tag",
  "/src/features/system-settings/kiwoomPanel.ts": "key_settings_connect_button",
};

const filesMatching = (pattern: RegExp): string[] =>
  Object.entries(SOURCES)
    .filter(([, text]) => pattern.test(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")))
    .map(([path]) => path)
    .sort();

describe("키 설정 화면 밖의 증권사 이름", () => {
  test("문자열에 증권사 이름을 적은 파일은 허용 목록뿐이다", () => {
    expect(filesMatching(BROKER_NAME_LITERAL)).toEqual(Object.keys(NAMED_ON_PURPOSE).sort());
  });

  test("증권사 이름표를 꺼내 쓰는 파일은 허용 목록뿐이다", () => {
    expect(filesMatching(BROKER_NAME_ACCESS)).toEqual(Object.keys(NAMES_THE_CHOSEN_BROKER).sort());
  });
});
