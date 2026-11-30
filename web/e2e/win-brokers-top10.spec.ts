import type { Page } from "@playwright/test";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, windowTabs } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TODAY = "20261109";
const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
test.use({ clockStart: "20261109093230" });

const entry = (code: string, name: string, qty: number) => ({ code, name, qty, qtyChange: 0 });
const brokerDay = (patch: Partial<BrokerDay>): BrokerDay => ({
  symbol: "005930",
  date: TODAY,
  source: "none",
  snapshots: [],
  gaps: [],
  live: true,
  cursor: "",
  reset: true,
  ...patch,
});

const TWELVE_BROKERS_SNAPSHOTS: readonly FeedBrokers[] = [
  {
    t: at("09:30:00"),
    buys: [
      entry("151", "키움", 1200),
      entry("033", "JP모간", 1000),
      entry("141", "삼성", 800),
      entry("161", "NH", 600),
      entry("171", "신한", 400),
    ],
    sells: [
      entry("152", "미래", 1100),
      entry("143", "한투", 900),
      entry("035", "모건스탠리", 700),
      entry("218", "KB", 500),
      entry("037", "메릴린치", 300),
    ],
  },
  {
    t: at("09:31:00"),
    buys: [
      entry("151", "키움", 1200),
      entry("033", "JP모간", 1000),
      entry("141", "삼성", 800),
      entry("161", "NH", 600),
      entry("181", "대신", 200),
    ],
    sells: [
      entry("152", "미래", 1100),
      entry("143", "한투", 900),
      entry("035", "모건스탠리", 700),
      entry("218", "KB", 500),
      entry("191", "하나", 100),
    ],
  },
];

const FOUR_BROKERS_SNAPSHOT: FeedBrokers = {
  t: at("09:30:00"),
  buys: [entry("151", "키움", 700), entry("152", "미래", 60)],
  sells: [entry("143", "한투", 500), entry("141", "삼성", 130)],
};

const window_ = (page: Page) => page.getByTestId("brokers-window");
const card = (page: Page, name: string) => window_(page).getByTestId("broker-card").and(page.locator(`[data-broker="${name}"]`));
const savedBrokers = (scenario: Scenario) => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "brokers");

async function openBrokersWithSnapshots(page: Page, scenario: Scenario, snapshots: readonly FeedBrokers[]) {
  scenario.on((url) => url.pathname === "/api/symbols/005930/brokers", (request) => {
    const after = new URL(request.url()).searchParams.get("after");
    if (after === null) {
      return { body: brokerDay({ source: "flow", snapshots: [...snapshots], cursor: "f:1:2" }) };
    }
    return { body: brokerDay({ source: "flow", cursor: "f:1:2", reset: false }) };
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^거래원 입체분석/ }).click();
  await expect(windowTabs(page).getByRole("tab", { name: /^거래원 입체분석/ })).toHaveCount(1);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("12곳 자료에서 상위 10장만 보이고 기타 합계·전체 보기·11위 건별 표·새로고침 기억이 동작한다", async ({ page, scenario }) => {
  await openBrokersWithSnapshots(page, scenario, TWELVE_BROKERS_SNAPSHOTS);
  const win = window_(page);

  await expect(win.getByTestId("broker-card")).toHaveCount(10);
  await expect(win.getByTestId("broker-outside-divider")).toHaveCount(0);
  await expect(win.getByTestId("broker-rest-summary")).toContainText("기타 2곳");
  await expect(win.getByTestId("broker-rest-summary")).toContainText("순 +100");
  await expect(win.getByTestId("broker-rest-summary")).toContainText("매수 1 · 매도 1");
  await expect(win.getByTestId("broker-top-share")).toContainText("상위 10 집중 96%");

  const toggle = win.getByTestId("broker-scope-toggle");
  await expect(toggle).toHaveText("전체 12곳");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  await toggle.click();
  await expect(win.getByTestId("broker-card")).toHaveCount(12);
  await expect(win.getByTestId("broker-outside-divider")).toHaveCount(1);
  await expect(win.getByTestId("broker-outside-divider")).toHaveText("상위 10 밖 · 2곳");
  await expect(card(page, "대신")).toHaveAttribute("data-outside", "");
  await expect(card(page, "하나")).toHaveAttribute("data-outside", "");
  await expect(toggle).toHaveText("상위 10만");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");

  await card(page, "대신").click();
  await expect(win.getByTestId("broker-detail")).toContainText("대신");

  await toggle.click();
  await expect(win.getByTestId("broker-card")).toHaveCount(10);
  await expect(win.getByTestId("broker-outside-divider")).toHaveCount(0);
  await expect(win.getByTestId("broker-detail")).toContainText("대신");

  await toggle.click();
  await expect(win.getByTestId("broker-card")).toHaveCount(12);
  await pollSaved(() => savedBrokers(scenario)).toMatchObject({ kind: "brokers", boardScope: "all" });

  await page.reload();
  await expect(win.getByTestId("broker-card")).toHaveCount(12);
  await expect(win.getByTestId("broker-outside-divider")).toHaveText("상위 10 밖 · 2곳");
  await expect(win.getByTestId("broker-scope-toggle")).toHaveAttribute("aria-pressed", "true");
  await expect(win.getByTestId("broker-scope-toggle")).toHaveText("상위 10만");
});

test("10곳 이하 자료에서는 기타 합계와 전체 보기 토글을 그리지 않는다", async ({ page, scenario }) => {
  await openBrokersWithSnapshots(page, scenario, [FOUR_BROKERS_SNAPSHOT]);
  const win = window_(page);

  await expect(win.getByTestId("broker-card")).toHaveCount(4);
  await expect(win.getByTestId("broker-rest-summary")).toHaveCount(0);
  await expect(win.getByTestId("broker-top-share")).toHaveCount(0);
  await expect(win.getByTestId("broker-scope-toggle")).toHaveCount(0);
  await expect(win.getByTestId("broker-outside-divider")).toHaveCount(0);
});
