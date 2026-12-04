import { canCreateWindow, type WindowKind } from "../layout/kinds";
import { EmptyState } from "../features/overlay/State";
import { usePublicMode } from "./serverMode";

export const PUBLIC_UNAVAILABLE_TITLE = "주문·계좌 연결은 준비 중입니다";

export const PUBLIC_UNAVAILABLE_KINDS: ReadonlySet<WindowKind> = new Set<WindowKind>(["order"]);

export function isPublicUnavailable(kind: WindowKind, publicMode: boolean): boolean {
  return publicMode && (PUBLIC_UNAVAILABLE_KINDS.has(kind) || !canCreateWindow(kind));
}

export function useIsPublicUnavailable(kind: WindowKind): boolean {
  return isPublicUnavailable(kind, usePublicMode());
}

export function PublicUnavailable() {
  return (
    <div data-testid="public-unavailable" className="grid min-h-0 min-w-0 flex-1 place-items-center">
      <EmptyState title={PUBLIC_UNAVAILABLE_TITLE}>
        <p>차트, 호가, 체결, 프로그램, 거래원, 고래, 시초 전, 체결 매트릭스, 순위, 시장, 스크리너, 관심종목은 지금 쓸 수 있습니다.</p>
      </EmptyState>
    </div>
  );
}
