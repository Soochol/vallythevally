import { describe, expect, it } from "vitest";
import perfScreens from "../../e2e/perf-screens.json";
import { ROUTE_PATHS } from "../features/page-rail/routePaths";
import { phoneScreenRegistry } from "../features/phone-shell/registry";
import { WINDOW_KIND_LIST } from "../layout/kinds";

type Surface = "window" | "page" | "phone";
type Entry = Partial<Record<Surface, string>>;

const entries: readonly Entry[] = [...Object.values(perfScreens.screens), ...perfScreens.excluded];
const listed = (surface: Surface): string[] => [...new Set(entries.flatMap((entry) => entry[surface] ?? []))].sort();

describe("성능 훑기 목록(web/e2e/perf-screens.json)은 모든 화면을 재거나 이유를 적고 뺀다", () => {
  it.each<[Surface, readonly string[]]>([
    ["window", WINDOW_KIND_LIST],
    ["page", ROUTE_PATHS],
    ["phone", phoneScreenRegistry.names()],
  ])("%s", (surface, registered) => {
    expect(listed(surface)).toEqual([...registered].sort());
  });

  it("재는 화면마다 여는 시간 목표가 있다", () => {
    const missing = Object.entries(perfScreens.screens).filter(([, screen]) => !(screen.openTarget > 0)).map(([id]) => id);
    expect(missing).toEqual([]);
  });

  it("재지 않는 화면과 스크롤을 재지 않는 화면에는 이유가 있다", () => {
    const reasons = [...perfScreens.excluded.map(({ reason }) => reason), ...Object.values(perfScreens.screens).flatMap((screen) => ("noScroll" in screen ? [screen.noScroll] : []))];
    expect(reasons.filter((reason) => reason.trim() === "")).toEqual([]);
  });
});
