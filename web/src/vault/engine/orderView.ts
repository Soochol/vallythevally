export type EngineView = "probing" | "manual" | "decided" | "accepted";

const VIEW_RANK: Readonly<Record<EngineView, number>> = { probing: 0, manual: 0, decided: 1, accepted: 2 };

export const ENGINE_VIEWS: readonly EngineView[] = ["probing", "manual", "decided", "accepted"];

export const advanceView = (held: EngineView | undefined, next: EngineView): EngineView => (held === undefined || VIEW_RANK[next] >= VIEW_RANK[held] ? next : held);

export const ORDER_UNSENT_TEXT = "주문을 보내지 않았습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.";
