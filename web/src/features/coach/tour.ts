export type CoachStepId =
  | "search"
  | "replay"
  | "legend"
  | "chart-settings"
  | "layout"
  | "watchlist"
  | "rail"
  | "account"
  | "settings";

export type CoachTargetAction = "advance" | "layout-menu" | "open-kiwoom";
export type CoachOrigin = "auto" | "replay";

export interface CoachStep {
  readonly id: CoachStepId;
  readonly title: string;
  readonly body: string;
  readonly openBody?: string;
  readonly action: CoachTargetAction;
}

export const COACH_STEPS: readonly CoachStep[] = Object.freeze([
  {
    id: "search",
    title: "종목을 빠르게 찾아 차트를 바꾸세요",
    body: "상단 종목 검색 단추나 / 키로 어디서든 종목과 지표를 찾아 바로 열 수 있습니다.",
    action: "advance",
  },
  {
    id: "replay",
    title: "장중 호가와 체결 흐름을 다시 돌려보세요",
    body: "상단 호가 복기 단추를 누르면 장중 호가와 체결 장면을 원하는 시점으로 되감아 볼 수 있습니다.",
    action: "advance",
  },
  {
    id: "legend",
    title: "차트 범례에서 지표를 접고 바로 고치세요",
    body: "차트 왼쪽 위 범례에서 지표 목록을 접거나 펼 수 있고, 지표 이름을 누르면 설정이 바로 열립니다.",
    action: "advance",
  },
  {
    id: "chart-settings",
    title: "차트 오른쪽 위 단추로 지표와 설정을 바꾸세요",
    body: "차트 오른쪽 위 설정 단추를 누르면 지표 추가·스타일·눈금 같은 차트 설정 패널이 바로 열립니다.",
    action: "advance",
  },
  {
    id: "layout",
    title: "레이아웃 틀로 새 화면을 만들어 보세요",
    body: "이 단추를 눌러 '틀에서 새로 만들기'를 고르면 '기본' 틀로 새 레이아웃을 만들 수 있습니다. 기존 레이아웃은 그대로 남습니다.",
    openBody: "아래 '틀에서 새로 만들기'에서 틀을 하나 골라 보세요. 새 레이아웃이 생기고 기존 '기본'은 그대로 유지됩니다.",
    action: "layout-menu",
  },
  {
    id: "watchlist",
    title: "시총 대표 10종목과 테마 묶음으로 시작하세요",
    body: "처음에는 시총 대표 10종목이 채워져 있습니다. 목록을 비우면 반도체·2차전지 같은 테마 묶음 칩으로 한 번에 담을 수 있습니다.",
    action: "advance",
  },
  {
    id: "rail",
    title: "오른쪽 세로 메뉴에서 다른 화면으로 이동하세요",
    body: "시장 종합·히트맵·ETF·백테스트 화면을 작업 영역을 유지한 채 빠르게 오갈 수 있습니다.",
    action: "advance",
  },
  {
    id: "account",
    title: "테마·단축키·설정은 오른쪽 위 계정 단추로 옮겼습니다",
    body: "왼쪽 세로 메뉴 아래에 있던 테마 전환, 단축키, 시스템 설정을 이 단추의 메뉴에서 엽니다.",
    action: "advance",
  },
  {
    id: "settings",
    title: "실주문이 필요할 때 증권사 키를 연결하세요",
    body: "시세와 차트는 키 없이 바로 볼 수 있습니다. 주문이나 매매 복기를 쓰고 싶을 때 여기서 증권사 키를 연결하세요.",
    action: "open-kiwoom",
  },
]);

export type CoachTourState =
  | { readonly kind: "idle" }
  | { readonly kind: "pending-replay" }
  | { readonly kind: "active"; readonly index: number; readonly menuOpen: boolean; readonly origin: CoachOrigin };

export type CoachEffect =
  | { readonly kind: "persist_done" }
  | { readonly kind: "open_kiwoom" };

export type CoachEvent =
  | { readonly type: "next" }
  | { readonly type: "prev" }
  | { readonly type: "skip" }
  | { readonly type: "dismiss_silent" }
  | { readonly type: "set_menu_open"; readonly open: boolean }
  | { readonly type: "preset_created" }
  | { readonly type: "target_clicked" };

export interface CoachTransition {
  readonly state: CoachTourState;
  readonly effects: readonly CoachEffect[];
}

export const IDLE_COACH_STATE: CoachTourState = Object.freeze({ kind: "idle" });

export const PENDING_REPLAY_COACH_STATE: CoachTourState = Object.freeze({ kind: "pending-replay" });

export function startCoachTour(origin: CoachOrigin): CoachTourState {
  return { kind: "active", index: 0, menuOpen: false, origin };
}

export function currentCoachStep(state: CoachTourState): CoachStep | null {
  if (state.kind !== "active") return null;
  return COACH_STEPS[state.index] ?? null;
}

function finishEffects(origin: CoachOrigin, extra: readonly CoachEffect[] = []): readonly CoachEffect[] {
  return origin === "auto" ? [{ kind: "persist_done" }, ...extra] : extra;
}

export function reduceCoachTour(state: CoachTourState, event: CoachEvent): CoachTransition {
  if (state.kind !== "active") return { state, effects: [] };
  const step = COACH_STEPS[state.index];
  if (!step) return { state: IDLE_COACH_STATE, effects: [] };

  switch (event.type) {
    case "next": {
      const nextIndex = state.index + 1;
      if (nextIndex >= COACH_STEPS.length) {
        return { state: IDLE_COACH_STATE, effects: finishEffects(state.origin) };
      }
      return { state: { ...state, index: nextIndex, menuOpen: false }, effects: [] };
    }
    case "prev": {
      if (state.index <= 0) return { state, effects: [] };
      return { state: { ...state, index: state.index - 1, menuOpen: false }, effects: [] };
    }
    case "skip":
      return { state: IDLE_COACH_STATE, effects: finishEffects(state.origin) };
    case "dismiss_silent":
      return { state: IDLE_COACH_STATE, effects: [] };
    case "set_menu_open": {
      if (step.action !== "layout-menu" || state.menuOpen === event.open) return { state, effects: [] };
      return { state: { ...state, menuOpen: event.open }, effects: [] };
    }
    case "preset_created": {
      if (step.action !== "layout-menu") return { state, effects: [] };
      const nextIndex = state.index + 1;
      if (nextIndex >= COACH_STEPS.length) {
        return { state: IDLE_COACH_STATE, effects: finishEffects(state.origin) };
      }
      return { state: { ...state, index: nextIndex, menuOpen: false }, effects: [] };
    }
    case "target_clicked": {
      if (step.action === "advance") {
        return reduceCoachTour(state, { type: "next" });
      }
      if (step.action === "layout-menu") {
        return state.menuOpen ? { state, effects: [] } : { state: { ...state, menuOpen: true }, effects: [] };
      }
      return {
        state: IDLE_COACH_STATE,
        effects: finishEffects(state.origin, [{ kind: "open_kiwoom" }]),
      };
    }
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}
