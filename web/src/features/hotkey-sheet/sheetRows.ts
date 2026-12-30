import { EVERY_MODE, gestureHelpGroups, type GestureInput } from "../../chart/drawings/gestures";
import { COPY_KEY_NAME } from "../../lib/copyKey";
import { type ActionKeys, type HotkeyActionDef, type HotkeyGroup, HOTKEY_ACTIONS, HOTKEY_GROUP_LABEL, keyLabel } from "../../lib/hotkeys";
import type { HotkeySheetGroup } from "../../stores/selection";
import { BACKTEST_KEYS } from "../backtest-page/keys";
import { STUDIO_KEYS } from "../journal-page/useStudioShortcuts";

export const SHEET_GROUP_LABEL: Readonly<Record<HotkeySheetGroup, string>> = {
  anywhere: HOTKEY_GROUP_LABEL.general,
  chart: HOTKEY_GROUP_LABEL.chart,
  drawing: HOTKEY_GROUP_LABEL.drawing,
  window: HOTKEY_GROUP_LABEL.window,
  list: HOTKEY_GROUP_LABEL.watch,
  order: "주문",
  replay: "복기",
  strategy: "조건검색과 백테스트",
  similar: "유사 패턴",
};

export const SHEET_GROUPS: readonly HotkeySheetGroup[] = ["anywhere", "chart", "drawing", "window", "list", "order", "replay", "strategy", "similar"];

export type SheetKind = "key" | "mouse" | "find" | "none";

export const SHEET_KINDS: readonly SheetKind[] = ["key", "mouse", "find", "none"];

export const SHEET_KIND_LABEL: Readonly<Record<SheetKind, string>> = { key: "단축키", mouse: "마우스", find: "찾기", none: "키 없음" };

export interface SheetRow {
  readonly id: string;
  readonly name: string;
  readonly kind: SheetKind;
  readonly labels: readonly string[];
  readonly inputs: readonly GestureInput[];
  readonly reason?: string;
  readonly actionId?: string;
}

export interface SheetSection {
  readonly group: HotkeySheetGroup;
  readonly label: string;
  readonly rows: readonly SheetRow[];
}

const GROUP_OF: Readonly<Record<HotkeyGroup, HotkeySheetGroup>> = { general: "anywhere", chart: "chart", drawing: "drawing", window: "window", watch: "list" };

const FINDABLE: ReadonlySet<HotkeyActionDef["effect"]["kind"]> = new Set<HotkeyActionDef["effect"]["kind"]>(["command", "tool", "mode", "page", "indicators", "toggleLog", "showWatchlist", "systemSettings", "snapshot"]);

const key = (name: string, ...labels: readonly string[]): SheetRow => ({ id: `key-${name}`, name, kind: "key", labels, inputs: [] });
const mouse = (name: string, ...inputs: readonly (readonly [mod: string | null, action: string])[]): SheetRow =>
  ({ id: `mouse-${name}`, name, kind: "mouse", labels: [], inputs: inputs.map(([mod, action]) => ({ mod, action })) });
const keyless = (name: string, reason: string): SheetRow => ({ id: `none-${name}`, name, kind: "none", labels: [], inputs: [], reason });

const drawingGestures = (): readonly SheetRow[] =>
  gestureHelpGroups(EVERY_MODE).flatMap(({ title, rows }) => rows.map(({ label, inputs }): SheetRow => ({ id: `gesture-${title}-${label}`, name: label, kind: "mouse", labels: [], inputs })));

const FIXED_ROWS: Readonly<Record<HotkeySheetGroup, readonly SheetRow[]>> = {
  anywhere: [
    key("단축키 판 열기", "?"),
    key("닫기 · 그만두기", "Esc"),
    keyless("로그아웃", "실수로 눌리면 안 됩니다"),
  ],
  chart: [
    mouse("확대 · 축소", [null, "휠"]),
    mouse("좌우로 옮기기", ["Shift", "휠"], [null, "끌기"]),
    mouse("지표 기간 바꾸기", [null, "범례의 숫자를 좌우로 끌기"]),
    mouse("지표 패널 합치기 · 나누기", [null, "범례 줄을 끌기"]),
    mouse("그 가격에 주문 · 수평선", [null, "가격축 옆 + 누르기"]),
  ],
  drawing: [
    key("드로잉 복사", "Ctrl+C"),
    key("드로잉 붙여넣기", "Ctrl+V"),
    key("그리기 되돌리기", "Ctrl+Z"),
    key("그리기 다시 하기", "Ctrl+Shift+Z", "Ctrl+Y"),
    key("고른 드로잉 지우기", "Delete", "Backspace"),
    key("고른 드로잉 조금씩 옮기기", "↑", "↓", "←", "→"),
    ...drawingGestures(),
    keyless("드로잉 모두 지우기", "한 번에 많이 사라집니다"),
  ],
  window: [
    key("레이아웃 저장", "Ctrl+S"),
    key("배치 되돌리기", "Ctrl+Z"),
    key("다시 하기", "Ctrl+Shift+Z", "Ctrl+Y"),
    key("펼쳐 보기에서 레이아웃 고르기", "1", "2", "3"),
    mouse("창 옮기기", [null, "창 머리 끌기"]),
    mouse("맞닿은 창 함께 조절", [null, "창 사이 틈 끌기"]),
    mouse("그 창만 조절", [null, "창 안쪽 가장자리 끌기"], ["Alt", "창 사이 틈 끌기"]),
    mouse("빈 곳에 맞추지 않고 놓기", ["Alt", "창 끌기"]),
    mouse("두 창 자리 바꾸기", [null, "다른 창 머리에 놓기"]),
    mouse("잠깐 넣어 두기", [null, "화면 아래 끝에 놓기"]),
    keyless("창 닫기", "작업하던 창이 사라집니다"),
  ],
  list: [
    key("위아래 줄로", "↑", "↓"),
    key("첫 줄 · 마지막 줄", "Home", "End"),
    key("찾기 창에서 관심종목에 넣기", "Ctrl+Enter"),
    mouse("다른 묶음이나 테마에 복사", [COPY_KEY_NAME, "끌기"]),
    mouse("코드 복사 · 메모 추가", [null, "우클릭 메뉴"]),
  ],
  order: [
    mouse("주문 정정", [null, "호가창의 주문 칸이나 가격축의 주문 끌기"]),
    mouse("한 건씩 취소", [null, "주문 칸 우클릭"]),
    mouse("그 가격에 알림 · 시그널 주문", [null, "호가 가격 우클릭"]),
    keyless("주문 내기", "돈이 나가는 동작입니다"),
    keyless("주문 취소", "돈이 걸린 동작입니다"),
  ],
  replay: [
    key("호가 복기 배속", "↑", "↓"),
    key("호가 복기 한 틱씩", "←", "→"),
    ...STUDIO_KEYS.map(({ name, keys }) => key(name, ...keys)),
  ],
  strategy: [
    key("조건검색 실행", "Ctrl+Enter"),
    ...BACKTEST_KEYS.map(({ name, keys }): SheetRow => ({ ...key(name, ...keys), id: `backtest-${name}` })),
    mouse("그리고 · 또는 바꾸기", [null, "두 조건 사이의 글자 누르기"]),
  ],
  similar: [
    key("이전 사례", "K"),
    key("다음 사례", "J"),
    key("사례로 차트 이동", "Enter"),
    key("모양 저장", "S"),
    key("찾을 모양", "L"),
    key("최근 5봉", "R"),
    key("사례 별표", "B"),
    key("둘러보기 끝내고 돌아오기", "Esc"),
    mouse("찾을 구간 옮기기 · 늘리기", [null, "차트의 띠 끌기"]),
    mouse("찾을 구간 새로 고르기", ["Shift", "차트 끌기"]),
  ],
};

const squeeze = (text: string) => text.toLowerCase().replaceAll(/\s+/g, "");

export function rowMatches(row: SheetRow, query: string): boolean {
  const wanted = squeeze(query);
  if (wanted === "" || squeeze(row.name).includes(wanted)) return true;
  if (row.labels.some((label) => squeeze(label) === wanted)) return true;
  const joined = wanted.replaceAll("+", "");
  return joined !== "" && row.inputs.some(({ mod, action }) =>
    squeeze(action).includes(joined) || (mod !== null && [squeeze(mod), squeeze(`${mod}${action}`)].includes(joined)));
}

function actionRow(action: HotkeyActionDef, keys: ActionKeys): SheetRow {
  const labels = (keys[action.id] ?? []).map(keyLabel);
  const kind: SheetKind = labels.length === 0 && FINDABLE.has(action.effect.kind) ? "find" : "key";
  return { id: action.id, name: action.name, kind, labels, inputs: [], actionId: action.id };
}

const KIND_ORDER: Readonly<Record<SheetKind, number>> = { key: 0, find: 1, mouse: 2, none: 3 };

export function sheetSections(keys: ActionKeys, query: string, kind: SheetKind | null = null): readonly SheetSection[] {
  const actions = HOTKEY_ACTIONS.map((action) => ({ group: GROUP_OF[action.group], row: actionRow(action, keys) }));
  return SHEET_GROUPS
    .map((group) => ({
      group,
      label: SHEET_GROUP_LABEL[group],
      rows: [...actions.filter((entry) => entry.group === group).map((entry) => entry.row), ...FIXED_ROWS[group]]
        .filter((row) => (kind === null || row.kind === kind) && rowMatches(row, query))
        .toSorted((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]),
    }))
    .filter((section) => section.rows.length > 0);
}

export const kindCounts = (sections: readonly SheetSection[]): Readonly<Record<SheetKind, number>> => {
  const counts: Record<SheetKind, number> = { key: 0, mouse: 0, find: 0, none: 0 };
  for (const { rows } of sections) for (const row of rows) counts[row.kind] += 1;
  return counts;
};

export const keyParts = (label: string): readonly string[] => label.split(/\+(?=.)/);
