export const MENU_GROUPS = ["내 계정", "쓰기 편하게", "자료"] as const;

export type MenuGroup = (typeof MENU_GROUPS)[number];

export const SYSTEM_MENUS = [
  { id: "kiwoom", label: "증권사 · 계좌", ready: true, group: "내 계정" },
  { id: "general", label: "화면", ready: true, group: "쓰기 편하게" },
  { id: "hotkeys", label: "단축키", ready: true, group: "쓰기 편하게" },
  { id: "sounds", label: "소리", ready: true, group: "쓰기 편하게" },
  { id: "telegram", label: "알림 · 텔레그램", ready: false, group: "쓰기 편하게" },
  { id: "data", label: "데이터 · 저장소", ready: true, group: "자료" },
  { id: "collector", label: "시세 수신 현황판", ready: true, group: "자료" },
  { id: "about", label: "정보", ready: true, group: "자료" },
] as const;

export type SystemMenuId = (typeof SYSTEM_MENUS)[number]["id"] | "account";

export type SystemMenu = (typeof SYSTEM_MENUS)[number];

export const PHONE_HIDDEN_LOCAL_MENUS: ReadonlySet<SystemMenuId> = new Set([
  "hotkeys",
  "sounds",
  "data",
  "about",
]);

export const visibleMenus = (
  collectorAllowed: boolean,
  options?: { readonly phone?: boolean },
): readonly SystemMenu[] =>
  SYSTEM_MENUS.filter(
    (m) =>
      (m.id !== "collector" || collectorAllowed) &&
      (!options?.phone || !PHONE_HIDDEN_LOCAL_MENUS.has(m.id)),
  );

export const FIRST_MENU: SystemMenuId = "kiwoom";

export const shortcutMenu = (publicMode: boolean): SystemMenuId => (publicMode ? "general" : FIRST_MENU);

export function menuAfterKey(current: SystemMenuId, key: string, menus: readonly { readonly id: SystemMenuId; readonly ready: boolean }[] = visibleMenus(false)): SystemMenuId | null {
  const selectable = menus.filter((m) => m.ready).map((m) => m.id);
  const at = selectable.indexOf(current);
  switch (key) {
    case "ArrowDown":
      return selectable[Math.min(selectable.length - 1, at + 1)] ?? null;
    case "ArrowUp":
      return selectable[Math.max(0, at - 1)] ?? null;
    case "Home":
      return selectable[0] ?? null;
    case "End":
      return selectable.at(-1) ?? null;
    default:
      return null;
  }
}

export function groupedMenus(menus: readonly SystemMenu[]): readonly { group: MenuGroup; menus: readonly SystemMenu[] }[] {
  return MENU_GROUPS.map((group) => ({ group, menus: menus.filter((m) => m.group === group) })).filter((entry) => entry.menus.length > 0);
}
