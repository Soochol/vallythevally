import { describe, expect, test } from "vitest";
import type { LeadingSectors } from "../../api/generated/LeadingSectors";
import type { MoveReasonListEntry } from "../../api/generated/MoveReasonListEntry";
import type { HomeThemeRow } from "./homeModel";
import { type AgendaSources, buildThemeAgenda } from "./themeStories";

const AT_10 = Date.parse("2026-12-30T10:00:00+09:00") / 1000;
const EOK_IN_MILLION = 100;

const entry = (name: string, changePct: number, eok: number, reason: string, extra: Partial<Extract<MoveReasonListEntry["primary"], { kind: "news" }>> = {}): MoveReasonListEntry => ({
  symbol: name,
  name,
  direction: changePct > 0 ? "up" : "down",
  changePct,
  changePctAt: AT_10,
  since: AT_10,
  tradedMillionWon: eok * EOK_IN_MILLION,
  primary: { kind: "news", reason, press: "이데일리", articleTime: "09:28:00", ...extra },
});

const theme = (id: string, rate: number, names: readonly string[]): HomeThemeRow => ({
  id,
  name: id,
  rate,
  stocks: names.map((name, index) => ({ code: name, name, price: 1_000, rate, amountWon: (9 - index) * 1e10, approximate: false })),
});

const leadingOf = (isShownDay: boolean): LeadingSectors => ({
  today: "2026-12-30",
  isToday: false,
  isShownDay,
  intraday: null,
  latest: {
    date: "2026-12-30",
    asOf: AT_10,
    sectors: [
      {
        name: "사이버보안",
        summary: "코드가 유출돼, 보안 투자가 늘 수 있습니다",
        article: { press: "가나일보", url: "https://news.example/1", date: "2026-12-30" },
        stars: {} as never,
        members: [
          { symbol: "가", name: "가", price: 1, changeRate: 10, highRate: 12, tradedMillionWon: 100 },
          { symbol: "나", name: "나", price: 1, changeRate: 20, highRate: 22, tradedMillionWon: 300 },
        ],
      },
    ],
  },
});

const agenda = (patch: Partial<AgendaSources>) => buildThemeAgenda({ leading: undefined, upReasons: [], downReasons: [], rising: [], falling: [], ...patch });
const outline = (built: ReturnType<typeof agenda>) => built.groups.map((group) => [group.title, ...group.stories.map((story) => story.name ?? story.reason)]);

describe("오늘의 테마 목차", () => {
  test("보여 줄 날의 주도섹터가 있으면 그 문장을 제목으로 쓰고, 겹치는 테마는 아래 줄에서 뺀다", () => {
    const built = agenda({ leading: leadingOf(true), upReasons: [entry("다", 9, 500, "수주 소식")], rising: [theme("보안", 5, ["나"]), theme("사이버보안", 5, ["바"]), theme("게임", 4, ["라"])], falling: [theme("철강", -3, ["마"])] });
    expect(outline(built)).toEqual([["주도섹터", "사이버보안"], ["내린 테마", "철강"]]);
    expect(built.groups[0]!.stories[0]).toMatchObject({ reason: "코드가 유출돼, 보안 투자가 늘 수 있습니다", rate: 17.5, sector: "사이버보안", articleMinute: null });
    expect(built.groups[0]!.stories[0]!.stocks.map((stock) => stock.name)).toEqual(["나", "가"]);
    expect([built.restTitle, ...built.rest.map((row) => row.id)]).toEqual(["그 밖에 오른 테마", "게임"]);
  });

  test("지난 주도섹터는 쓰지 않고, 같은 이유로 오른 종목을 하나로 묶는다", () => {
    const title = "[특징주] 제미나이 코드도 해킹…보안株, 장 초반 급등";
    const built = agenda({
      leading: leadingOf(false),
      upReasons: [
        entry("가", 10, 300, "제미나이 코드도 해킹", { articleTitle: title }),
        entry("나", 20, 100, "제미나이 코드도 해킹", { articleTitle: title, articleTime: "09:20:00" }),
        entry("다", 5, 100, "구글, 제미나이 4 모델 2종 코드 유출 소식"),
        entry("라", 5, 100, "구글, 제미나이 4 모델 2종 코드 유출 소식"),
        entry("마", 8, 900, "신약 기술이전"),
        entry("바", 8, 9, "거래가 적은 종목의 소식"),
        entry("사", 8, 900, "공급계약체결", { disclosure: true }),
      ],
      rising: [theme("보안", 9, ["가"]), theme("게임", 4, ["아"])],
    });
    expect(outline(built)).toEqual([["함께 움직인 이유", "제미나이 코드도 해킹"], ["한 종목의 이유", "신약 기술이전"]]);
    const shared = built.groups[0]!.stories[0]!;
    expect(shared.stocks.map((stock) => stock.name)).toEqual(["가", "나", "다", "라"]);
    expect(shared.articleMinute).toBe(9 * 60 + 20);
    expect(shared.rate).toBeCloseTo((10 * 300 + 20 * 100 + 5 * 200) / 600);
    expect([built.restTitle, ...built.rest.map((row) => row.id)]).toEqual(["이유가 아직 없는 테마", "게임"]);
  });

  test("이유가 없으면 테마 이름이 제목이고, 내린 테마에는 함께 내린 종목의 이유만 붙인다", () => {
    const built = agenda({ rising: [theme("게임", 4, ["가"])], falling: [theme("철강", -3, ["나"]), theme("정유", -2, ["다"])], downReasons: [entry("나", -4, 200, "감산 우려")] });
    expect(outline(built)).toEqual([["오른 테마", "게임"], ["내린 테마", "철강", "정유"]]);
    expect(built.groups[1]!.stories.map((story) => story.reason)).toEqual(["감산 우려", null]);
    expect(built.rest).toEqual([]);
  });

  test("전날 기사와 시황 기사의 시각은 하루 선에 표시하지 않는다", () => {
    const minutes = [entry("가", 9, 500, "수주 소식"), entry("가", 9, 500, "수주 소식", { articleTitle: "수주 소식", articleDate: "2026-12-29" }), entry("가", 9, 500, "수주 소식", { articleTitle: "수주 소식", articleDate: "2026-12-30" })].map(
      (each) => agenda({ upReasons: [each] }).groups[0]!.stories[0]!.articleMinute,
    );
    expect(minutes).toEqual([null, null, 9 * 60 + 28]);
  });
});
