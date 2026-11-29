import { expect, test } from "vitest";
import { resolveThemeMemberRole } from "./themeRole";

test("서버 leaders 목록에 든 종목에만 주도 표지를 붙이고 나머지는 순번을 돌려준다", () => {
  const leaders = ["한화오션", "HD현대중공업"];
  const topGainerNotLeader = resolveThemeMemberRole({ symbol: "010140", name: "삼성중공업" }, leaders, 0);
  const secondIsLeader = resolveThemeMemberRole({ symbol: "042660", name: "한화오션" }, leaders, 1);
  const thirdNotLeader = resolveThemeMemberRole({ symbol: "009540", name: "HD한국조선해양" }, leaders, 2);

  expect(topGainerNotLeader).toEqual({ label: "1", isLeader: false });
  expect(secondIsLeader).toEqual({ label: "주도", isLeader: true });
  expect(thirdNotLeader).toEqual({ label: "3", isLeader: false });
});

test("leaders가 비어 있거나 모두 하락한 테마에서도 등락률 1위에 대장주를 임의로 붙이지 않는다", () => {
  expect(resolveThemeMemberRole({ symbol: "005930", name: "삼성전자" }, [], 0)).toEqual({
    label: "1",
    isLeader: false,
  });
});
