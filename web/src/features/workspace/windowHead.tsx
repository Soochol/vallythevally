import type { WindowKind } from "../../layout/kinds";
import { closeAvailability, useLayoutStore, type CloseAvailability, type WindowState } from "../../stores/layout";
import { WINDOW_KIND_VIEWS, type KindHead, type WindowHeadHost } from "./windowKindViews";

type WindowHeadProps = { readonly window: Pick<WindowState, "id" | "kind">; readonly host: WindowHeadHost };

function KindHeadPart({ window, host, part }: WindowHeadProps & { readonly part: keyof KindHead }) {
  const Part = WINDOW_KIND_VIEWS[window.kind].head?.[part];
  return Part ? <Part key={window.id} windowId={window.id} host={host} /> : null;
}

export function WindowNameBadges(props: WindowHeadProps) {
  return <KindHeadPart {...props} part="nameBadges" />;
}

export function WindowBodyBadges(props: WindowHeadProps) {
  return <KindHeadPart {...props} part="bodyBadges" />;
}

export function WindowHeadLeadTools(props: WindowHeadProps) {
  return <KindHeadPart {...props} part="leadTools" />;
}

export function WindowHeadTools(props: WindowHeadProps) {
  return <KindHeadPart {...props} part="tools" />;
}

export function useCloseAvailability(window: { readonly kind: WindowKind }): CloseAvailability {
  return useLayoutStore((s) => closeAvailability(s.layout, window));
}
