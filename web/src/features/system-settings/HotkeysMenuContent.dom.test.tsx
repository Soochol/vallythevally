// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { HotkeysMenuContent } from "./HotkeysMenuContent";
import { SystemSettingsDialog } from "./SystemSettingsDialog";
import { useHotkeyRecording } from "./hotkeyRecording";
import { useAccountStore } from "../../stores/account";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { resetDomAfterEach } from "../../test/domSetup";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import type { KiwoomKeyList } from "../../api/generated/KiwoomKeyList";
import { HOTKEY_GROUP_LABEL, hotkeyAction } from "../../lib/hotkeys";

const EMPTY_KEYS: KiwoomKeyList = { keys: [], limit: 5, ipHalt: null, keyFileProblem: null };

function mountHotkeys() {
  stubFetch(({ pathname }) => {
    if (pathname === "/api/system/kiwoom/keys") return { body: EMPTY_KEYS };
    if (pathname === "/api/collector/access") return { body: { access: "denied" } };
    return { body: {} };
  });
  useSelectionStore.setState({ dialog: { kind: "system-settings", place: { at: "menu", menu: "hotkeys" } } });
  return renderWithProviders(<SystemSettingsDialog />, { withToast: false });
}

const dialog = () => screen.getByRole("dialog", { name: "시스템 설정" });
const showGroup = (label: string) => {
  const tabs = screen.queryByRole("radiogroup", { name: "단축키 묶음" });
  if (tabs) fireEvent.click(within(tabs).getByRole("radio", { name: label }));
};

const panelWithContainer = () => {
  const el = within(dialog()).getByRole("tabpanel");
  return {
    el,
    ...within(el),
    row: (action: string) => {
      const known = hotkeyAction(action);
      if (known && !el.querySelector(`li[data-action="${action}"]`)) showGroup(HOTKEY_GROUP_LABEL[known.group]);
      const li = el.querySelector<HTMLElement>(`li[data-action="${action}"]`);
      if (!li) throw new Error(`Missing action row: ${action}`);
      return { el: li, ...within(li) };
    },
    actionCount: () => el.querySelectorAll("li[data-action]").length,
  };
};

const group = (label: string) => {
  if (!screen.queryByRole("region", { name: label })) showGroup(label);
  return screen.getByRole("region", { name: label });
};
const expandKeyless = (label: string) => fireEvent.click(within(group(label)).getByRole("button", { name: /키가 없는 동작 \d+개/ }));
const keyboard = () => within(screen.getByRole("group", { name: "키보드 그림" }));
const capButtons = () => screen.getByRole("group", { name: "키보드 그림" }).querySelectorAll<HTMLButtonElement>("button");

function expectKeylessRow(row: ReturnType<ReturnType<typeof panelWithContainer>["row"]>, name: string) {
  expect(row.el.textContent).not.toContain("없음");
  expect(row.el.querySelectorAll(".hk-key")).toHaveLength(0);
  expect(row.getByRole("button", { name: `${name}에 키 추가` }).textContent).toBe("키 추가");
}

function record(action: string, name: string, event: { key: string; code: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }) {
  const p = panelWithContainer();
  fireEvent.click(p.row(action).getByRole("button", { name: `${name}에 키 추가` }));
  expect(p.row(action).el.textContent).toContain("키를 누르세요 · Esc 취소");
  fireEvent.keyDown(window, event);
}

beforeEach(() => {
  useHotkeyRecording.setState({ actionId: null });
  useUiStore.getState().setHotkeys({});
  useKiwoomLinkStore.setState({ status: null });
  useAccountStore.setState({ status: { state: "local_only" } as ReturnType<typeof useAccountStore.getState>["status"] });
});

resetDomAfterEach();

test("단축키 탭은 화면 다음에 있고 기본 키와 바꿀 수 없는 키 묶음을 보인다", () => {
  const { client } = mountHotkeys();
  const tabs = within(dialog()).getAllByRole("tab").map((t) => t.querySelector(".truncate")?.textContent ?? "");
  expect(tabs.indexOf("단축키")).toBe(tabs.indexOf("화면") + 1);
  const p = panelWithContainer();
  expect(p.row("period:D").el.textContent).toContain("D");
  expect(p.row("search").el.textContent).toContain("/");
  expect(p.row("search").el.textContent).not.toContain("Ctrl+K");
  expect(p.getByRole("region", { name: "바꿀 수 없는 키" })).toBeTruthy();
  client.clear();
});

test("일에 Q를 더하고 D를 빼면 Q가 일이 되고 저장된다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  record("period:D", "일", { key: "q", code: "KeyQ" });
  expect(p.row("period:D").getByRole("button", { name: "일에서 Q 빼기" })).toBeTruthy();
  expect(p.row("period:D").el.textContent).toContain("바꿈");
  fireEvent.click(p.row("period:D").getByRole("button", { name: "일에서 D 빼기" }));
  expect(p.row("period:D").queryByRole("button", { name: "일에서 D 빼기" })).toBeNull();
  expect(useUiStore.getState().prefs.hotkeys).toEqual({ "period:D": ["KeyQ"] });
  client.clear();
});

test("다른 동작이 쓰는 키는 옮길지 묻고, 옮기면 원래 동작에서 빠지고 취소하면 그대로다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  record("period:D", "일", { key: "q", code: "KeyQ" });
  record("period:W", "주", { key: "q", code: "KeyQ" });
  expect(p.row("period:W").el.textContent).toContain('Q는 "일"에 쓰고 있습니다');
  fireEvent.click(p.row("period:W").getByRole("button", { name: "그대로 두기" }));
  expect(p.row("period:W").queryByRole("button", { name: "주에서 Q 빼기" })).toBeNull();
  expect(p.row("period:D").getByRole("button", { name: "일에서 Q 빼기" })).toBeTruthy();
  record("period:W", "주", { key: "q", code: "KeyQ" });
  fireEvent.click(p.row("period:W").getByRole("button", { name: "여기로 옮기기" }));
  expect(p.row("period:W").getByRole("button", { name: "주에서 Q 빼기" })).toBeTruthy();
  expect(p.row("period:D").queryByRole("button", { name: "일에서 Q 빼기" })).toBeNull();
  client.clear();
});

test("바꿀 수 없는 키는 막고 이유를 보이며 차트가 가로채는 키도 막는다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  record("period:D", "일", { key: "w", code: "KeyW", ctrlKey: true });
  expect(p.row("period:D").el.textContent).toContain("바꿀 수 없는 키입니다");
  expect(p.row("period:D").queryByRole("button", { name: "일에서 Ctrl+W 빼기" })).toBeNull();
  record("search", "종목 검색", { key: "z", code: "KeyZ", ctrlKey: true, altKey: true });
  expect(p.row("search").el.textContent).toContain("Ctrl+Alt+Z는 바꿀 수 없는 키입니다");
  expect(p.row("search").el.textContent).toContain("되돌리기");
  expect(p.row("search").queryByRole("button", { name: /Ctrl\+Alt\+Z 빼기/ })).toBeNull();
  client.clear();
});

test("키를 기다리는 중의 Esc는 기록만 취소하고 창은 열어 둔다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  fireEvent.click(p.row("period:D").getByRole("button", { name: "일에 키 추가" }));
  expect(p.row("period:D").el.textContent).toContain("키를 누르세요");
  fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
  expect(dialog()).toBeTruthy();
  expect(p.row("period:D").el.textContent).not.toContain("키를 누르세요");
  fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
  expect(screen.queryByRole("dialog", { name: "시스템 설정" })).toBeNull();
  client.clear();
});

test("단축키 설정을 열면 키가 없는 동작을 펼치지 않아도 봉 주기 묶음에 10분과 키 4가 보인다", () => {
  const { client } = mountHotkeys();
  const periodGroup = within(group("봉 주기"));
  const row = periodGroup.getByRole("button", { name: "10분에서 4 빼기" }).closest("li[data-action]");
  expect(row?.getAttribute("data-action")).toBe("period:10m");
  expect(row?.textContent).toContain("10분");
  expect(row?.textContent).toContain("4");
  expect(periodGroup.getByRole("button", { name: /^키가 없는 동작 \d+개$/ }).getAttribute("aria-expanded")).toBe("false");
  client.clear();
});

test("숫자패드 + 키도 글자로 보인다", () => {
  const client = createTestQueryClient();
  render(<HotkeysMenuContent />);
  showGroup("봉 주기");
  const addButton = screen.getByRole("button", { name: "10분에 키 추가" });
  fireEvent.click(addButton);
  fireEvent.keyDown(window, { key: "+", code: "NumpadAdd" });
  expect(screen.getByRole("button", { name: "10분에서 Num + 빼기" })).toBeTruthy();
  client.clear();
});

test("찾기 칸은 키 글자로 거른다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  fireEvent.change(p.getByRole("searchbox", { name: "단축키 찾기" }), { target: { value: "Alt+S" } });
  expect(p.actionCount()).toBe(1);
  expect(p.row("snapshotDownload").el).toBeTruthy();
  expect(p.queryByRole("region", { name: "바꿀 수 없는 키" })).toBeNull();
  client.clear();
});

test("모두 처음 값으로는 바꾼 키 목록과 함께 확인창으로 묻고 되돌리면 저장된 바꿈이 비워진다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  expect(p.getByRole("button", { name: "모두 처음 값으로" }).hasAttribute("disabled")).toBe(true);
  record("period:D", "일", { key: "q", code: "KeyQ" });
  expect(useUiStore.getState().prefs.hotkeys).toEqual({ "period:D": ["KeyD", "KeyQ"] });
  fireEvent.click(p.getByRole("button", { name: "모두 처음 값으로" }));
  const confirm = screen.getByRole("alertdialog", { name: "단축키를 모두 처음 값으로 되돌릴까요?" });
  expect(confirm.textContent).toContain("일");
  expect(confirm.textContent).toContain("D, Q → D");
  expect(within(confirm).getByRole("button", { name: "취소" })).toBe(document.activeElement);
  fireEvent.click(within(confirm).getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(p.row("period:D").getByRole("button", { name: "일에서 Q 빼기" })).toBeTruthy();
  fireEvent.click(p.getByRole("button", { name: "모두 처음 값으로" }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "되돌리기" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(p.row("period:D").getByRole("button", { name: "일에서 D 빼기" })).toBeTruthy();
  expect(useUiStore.getState().prefs.hotkeys).toEqual({});
  client.clear();
});

test("키가 없는 동작은 묶음마다 접혀 있고 펼치면 키를 더할 수 있다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  expect(p.queryByText("분기")).toBeNull();
  const toggle = within(group("봉 주기")).getByRole("button", { name: /^키가 없는 동작 \d+개$/ });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expectKeylessRow(p.row("period:Q"), "분기");
  expect(within(group("봉 주기")).getByRole("button", { name: "접기" }).getAttribute("aria-expanded")).toBe("true");
  record("period:Q", "분기", { key: "q", code: "KeyQ" });
  expect(p.row("period:Q").getByRole("button", { name: "분기에서 Q 빼기" })).toBeTruthy();
  fireEvent.click(within(group("봉 주기")).getByRole("button", { name: "접기" }));
  expect(p.row("period:Q").el).toBeTruthy();
  expect(p.actionCount()).toBeGreaterThan(0);
  client.clear();
});

test("찾기에는 접힌 동작도 나온다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  expect(p.queryByText("분기")).toBeNull();
  fireEvent.change(p.getByRole("searchbox", { name: "단축키 찾기" }), { target: { value: "분기" } });
  expectKeylessRow(p.row("period:Q"), "분기");
  expect(p.actionCount()).toBe(1);
  expect(within(group("봉 주기")).queryByRole("button", { name: /키가 없는 동작/ })).toBeNull();
  fireEvent.change(p.getByRole("searchbox", { name: "단축키 찾기" }), { target: { value: "zzzz" } });
  expect(p.getByText("‘zzzz’에 맞는 단축키가 없습니다")).toBeTruthy();
  client.clear();
});

test("키를 방금 뺀 줄과 키를 기다리는 줄은 접힌 묶음에서도 그대로 있다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  const removeButton = p.row("search").getByRole("button", { name: "종목 검색에서 / 빼기" });
  removeButton.focus();
  fireEvent.click(removeButton);
  expectKeylessRow(p.row("search"), "종목 검색");
  fireEvent.click(p.row("search").getByRole("button", { name: "종목 검색에 키 추가" }));
  expect(p.row("search").el.textContent).toContain("키를 누르세요");
  expandKeyless("봉 주기");
  fireEvent.click(p.row("period:Q").getByRole("button", { name: "분기에 키 추가" }));
  fireEvent.click(within(group("봉 주기")).getByRole("button", { name: "접기" }));
  expect(p.row("period:Q").el.textContent).toContain("키를 누르세요");
  expectKeylessRow(p.row("search"), "종목 검색");
  client.clear();
});

test("바꿀 수 없는 키는 N개 보기로 접혀 있고 펼치면 이유가 보인다", () => {
  const { client } = mountHotkeys();
  const region = group("바꿀 수 없는 키");
  expect(within(region).queryByText(/^고른 드로잉 지우기/)).toBeNull();
  fireEvent.click(within(region).getByRole("button", { name: /^\d+개 보기$/ }));
  expect(within(region).getByText(/^고른 드로잉 지우기/)).toBeTruthy();
  client.clear();
});

test("키보드 그림은 처음에 한 번에 누르는 키 수를 보이고 걸린 키와 빈 키가 이름으로 구분된다", () => {
  const { client } = mountHotkeys();
  const info = screen.getByRole("status");
  expect(info.textContent).toContain("한 번에 누르는 키");
  expect(info.textContent).toContain("Shift, Alt, Ctrl을 누르면 조합이 보입니다");
  expect(keyboard().getByRole("button", { name: "D 일" }).getAttribute("data-kind")).toBe("bound");
  expect(keyboard().getByRole("button", { name: "Q 빈 키" }).getAttribute("data-kind")).toBe("empty");
  client.clear();
});

test("키를 바꾸면 키보드 그림의 걸린 키가 바뀐다", () => {
  const { client } = mountHotkeys();
  expect(keyboard().queryByRole("button", { name: "Q 일" })).toBeNull();
  record("period:D", "일", { key: "q", code: "KeyQ" });
  fireEvent.click(panelWithContainer().row("period:D").getByRole("button", { name: "일에서 D 빼기" }));
  expect(keyboard().getByRole("button", { name: "Q 일" }).getAttribute("data-kind")).toBe("bound");
  expect(keyboard().getByRole("button", { name: "D 빈 키" }).getAttribute("data-kind")).toBe("empty");
  client.clear();
});

test("그림의 Shift를 누르면 그 조합에 걸린 키가 보이고 다시 누르면 풀린다", () => {
  const { client } = mountHotkeys();
  const shift = keyboard().getByRole("button", { name: "Shift 조합 보기" });
  fireEvent.click(shift);
  expect(shift.getAttribute("aria-pressed")).toBe("true");
  expect(keyboard().getByRole("button", { name: "Shift+G 자석 세기 바꾸기" })).toBeTruthy();
  expect(keyboard().getByRole("button", { name: "Shift+1 빈 키" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("Shift 조합");
  fireEvent.click(shift);
  expect(keyboard().getByRole("button", { name: "1 1분" })).toBeTruthy();
  client.clear();
});

test("실제로 누르고 있는 Alt도 같은 조합을 보이고 떼거나 창이 초점을 잃으면 풀린다", () => {
  const { client } = mountHotkeys();
  fireEvent.keyDown(window, { key: "Alt", code: "AltLeft", altKey: true });
  expect(keyboard().getByRole("button", { name: "Alt+W 관심종목 창 보이기" })).toBeTruthy();
  expect(keyboard().getByRole("button", { name: "Alt 조합 보기" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyUp(window, { key: "Alt", code: "AltLeft", altKey: false });
  expect(keyboard().getByRole("button", { name: "W 주" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Shift", code: "ShiftLeft", shiftKey: true });
  expect(keyboard().getByRole("button", { name: "Shift+G 자석 세기 바꾸기" })).toBeTruthy();
  expect(keyboard().getByRole("button", { name: "Shift+1 빈 키" })).toBeTruthy();
  fireEvent.blur(window);
  expect(keyboard().getByRole("button", { name: "1 1분" })).toBeTruthy();
  client.clear();
});

test("입력 칸에 글을 쓰는 중이나 키를 기다리는 중에는 누른 보조 키가 그림을 바꾸지 않는다", () => {
  const { client } = mountHotkeys();
  const search = panelWithContainer().getByRole("searchbox", { name: "단축키 찾기" });
  fireEvent.keyDown(search, { key: "Shift", code: "ShiftLeft", shiftKey: true });
  expect(keyboard().getByRole("button", { name: "1 1분" })).toBeTruthy();
  fireEvent.click(panelWithContainer().row("period:D").getByRole("button", { name: "일에 키 추가" }));
  fireEvent.keyDown(window, { key: "Shift", code: "ShiftLeft", shiftKey: true });
  expect(keyboard().getByRole("button", { name: "1 1분" })).toBeTruthy();
  client.clear();
});

test("걸린 키를 누르면 오른쪽에 동작 이름이 나오고 빈 키는 빈 키라고 말한다", () => {
  const { client } = mountHotkeys();
  fireEvent.click(keyboard().getByRole("button", { name: "D 일" }));
  const info = screen.getByRole("status");
  expect(info.textContent).toContain("일");
  expect(info.textContent).toContain("아래 목록에서 키를 바꿀 수 있습니다");
  fireEvent.click(keyboard().getByRole("button", { name: "Q 빈 키" }));
  expect(info.textContent).toContain("빈 키");
  fireEvent.click(keyboard().getByRole("button", { name: "Q 빈 키" }));
  expect(info.textContent).toContain("한 번에 누르는 키");
  client.clear();
});

test("그림에 없는 키에 걸린 동작은 개수로 알린다", () => {
  const { client } = mountHotkeys();
  expect(screen.getByRole("status").textContent).toContain("그림에 없는 키 2개");
  act(() => useUiStore.getState().setHotkeys({ "period:1m": ["Digit1", "Home"] }));
  expect(screen.getByRole("status").textContent).toContain("그림에 없는 키 3개");
  act(() => useUiStore.getState().setHotkeys({ watchRemove: [], overview: [] }));
  expect(screen.getByRole("status").textContent).not.toContain("그림에 없는 키");
  client.clear();
});

test("키보드 그림의 Tab 정지점은 하나이고 방향키로 옮긴다", () => {
  const { client } = mountHotkeys();
  const stops = () => [...capButtons()].filter((b) => b.tabIndex === 0);
  expect(stops()).toHaveLength(1);
  const first = stops()[0]!;
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(document.activeElement).toBe(keyboard().getByRole("button", { name: "2 3분" }));
  expect(stops()).toHaveLength(1);
  expect(stops()[0]).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^[WQ] /);
  client.clear();
});

test("빼기 버튼은 키 조각 안에만 있고 키가 있는 줄에도 키 추가 버튼을 둔다", () => {
  const { client } = mountHotkeys();
  const p = panelWithContainer();
  const allRemoveButtons = p.el.querySelectorAll(".hk-key-remove");
  const insideKeyChips = p.el.querySelectorAll(".hk-key .hk-key-remove");
  expect(allRemoveButtons.length).toBeGreaterThan(0);
  expect(insideKeyChips).toHaveLength(allRemoveButtons.length);
  expect(p.row("period:D").getByRole("button", { name: "일에 키 추가" }).textContent).toBe("키 추가");
  client.clear();
});

test("휴대폰에서는 키보드 그림을 그리지 않는다", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  const client = createTestQueryClient();
  render(<HotkeysMenuContent />);
  expect(screen.queryByRole("group", { name: "키보드 그림" })).toBeNull();
  expect(screen.getByRole("searchbox", { name: "단축키 찾기" })).toBeTruthy();
  client.clear();
});
