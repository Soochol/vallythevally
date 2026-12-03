import { type KeyboardEvent, type RefObject, useRef, useState } from "react";
import type { LinkColor } from "../../api/generated/LinkColor";
import { LINK_COLORS } from "../../api/linkColors";
import { useSymbolInfo } from "../../api/queries";
import { WINDOW_KINDS } from "../../layout/kinds";
import {
  groupSymbolForLink,
  isChartWindow,
  isFollowsWindow,
  isPinnableWindow,
  isWindowLocked,
  linkedWindowCount,
  linkLabel,
  seedSymbolForWindow,
  useLayoutStore,
  type WindowState,
} from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { Popover } from "../overlay/Popover";
import { swatchIndexAfterKey, swatchLinkAt } from "./linkSwatchKeys";

const CHOICES: readonly (LinkColor | null)[] = [null, ...LINK_COLORS];

const countHint = (count: number) => (count === 0 ? "없음" : `창 ${count}개`);

const swatchName = (link: LinkColor | null, count: number) => (link === null ? "끔" : `${linkLabel(link)} · ${countHint(count)}`);

interface SwatchDescriptionContext {
  readonly window: WindowState;
  readonly link: LinkColor | null;
  readonly count: number;
  readonly locked: boolean;
  readonly groupSymbolName: string | null;
  readonly seedSymbolName: string | null;
}

export function describeLinkSwatch({
  window,
  link,
  count,
  locked,
  groupSymbolName,
  seedSymbolName,
}: SwatchDescriptionContext): string {
  if (link === null) {
    if (isChartWindow(window)) return "끔 · 이 창만 따로 봅니다";
    if (WINDOW_KINDS[window.kind].link === "sends") return "끔 · 다른 창으로 보내지 않습니다";
    if (locked) return "끔 · 고정된 종목을 유지합니다";
    if (isPinnableWindow(window) && window.symbol !== undefined) return "끔 · 이 창만 따로 봅니다";
    return "끔 · 활성 차트 종목을 따릅니다";
  }
  const label = linkLabel(link);
  if (groupSymbolName !== null) {
    return count === 0 ? `${label} · ${groupSymbolName} · 이 창만 사용` : `${label} · ${groupSymbolName} · 창 ${count}개`;
  }
  if (link === window.link) {
    if (isFollowsWindow(window)) {
      return count === 0 ? `${label} · 이 창만 사용 · 종목 없음` : `${label} · 창 ${count}개 · 종목 없음`;
    }
    return count === 0 ? `${label} · 이 창만 사용` : `${label} · 창 ${count}개 · 종목 없음`;
  }
  if (seedSymbolName !== null) {
    return count === 0 ? `${label} · 비어 있음 · ${seedSymbolName} 유지` : `${label} · 창 ${count}개 · ${seedSymbolName} 유지`;
  }
  return count === 0 ? `${label} · 아직 이 색을 쓰는 창이 없습니다` : `${label} · 창 ${count}개 · 종목 없음`;
}

export function LinkSwatchMenu({ window, dot, onClose }: { window: WindowState; dot: RefObject<HTMLElement | null>; onClose(): void }) {
  const layout = useLayoutStore((s) => s.layout);
  const groupSymbols = useLayoutStore((s) => s.groupSymbols);
  const lockedWindows = useLayoutStore((s) => s.lockedWindows);
  const activeCell = useSelectionStore((s) => s.activeCell);
  const windows = layout.windows;
  const swatches = useRef<(HTMLButtonElement | null)[]>([]);
  const [pointed, setPointed] = useState<LinkColor | null | undefined>(undefined);
  const [focused, setFocused] = useState<LinkColor | null>(window.link);
  const countOf = (link: LinkColor | null) => (link === null ? 0 : linkedWindowCount(windows, link, window.id));
  const described = pointed === undefined ? focused : pointed;
  const canLock = isFollowsWindow(window) && window.link !== null;
  const locked = isWindowLocked(window, lockedWindows);
  const groupCode = described === null ? null : groupSymbolForLink(layout, described, groupSymbols);
  const seedCode = described !== null && described !== window.link && groupCode === null
    ? seedSymbolForWindow(layout, window.id, activeCell, groupSymbols)
    : null;
  const groupInfo = useSymbolInfo(groupCode);
  const seedInfo = useSymbolInfo(seedCode);
  const groupSymbolName = groupCode === null ? null : (groupInfo.data?.name ?? groupCode);
  const seedSymbolName = seedCode === null ? null : (seedInfo.data?.name ?? seedCode);
  const note = describeLinkSwatch({
    window,
    link: described,
    count: countOf(described),
    locked,
    groupSymbolName,
    seedSymbolName,
  });

  const onKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Tab") {
      onClose();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const current = swatches.current.findIndex((swatch) => swatch === document.activeElement);
    const next = swatchIndexAfterKey(Math.max(current, 0), event.key);
    if (next === null) return;
    event.preventDefault();
    swatches.current[next]?.focus();
  };

  return (
    <Popover anchor={dot} role="menu" aria-label="연동 색" aria-orientation="horizontal" onKeyDown={onKeyDown} onClose={onClose} className="link-swatch-menu z-40">
      <div role="presentation" className="link-swatch-head">연동 색</div>
      <div role="presentation" className="link-swatch-grid" onPointerLeave={() => setPointed(undefined)}>
        {CHOICES.map((link, index) => (
          <button
            key={link ?? "off"}
            ref={(el) => { swatches.current[index] = el; }}
            type="button"
            role="menuitemradio"
            className="link-swatch"
            data-link={link ?? undefined}
            aria-label={swatchName(link, countOf(link))}
            aria-checked={window.link === link}
            onPointerEnter={() => setPointed(link)}
            onFocus={() => setFocused(swatchLinkAt(index))}
            onClick={() => {
              if (link !== window.link) useLayoutStore.getState().setLink(window.id, link, activeCell);
              onClose();
            }}
          >
            {link !== null && <span aria-hidden="true">{linkLabel(link)}</span>}
          </button>
        ))}
        <div role="separator" aria-orientation="vertical" className="link-swatch-rule" />
      </div>
      <div role="presentation" className="link-swatch-note" title={note}>{note}</div>
      {canLock && (
        <>
          <div role="separator" className="link-swatch-divider" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={locked}
            className="link-swatch-lock"
            onClick={() => useLayoutStore.getState().toggleWindowLock(window.id, activeCell)}
          >
            <span className="link-swatch-lock-label">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="7" width="10" height="7" rx="1.8" />
                <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
              </svg>
              이 창 종목 고정
            </span>
            <span className="link-swatch-switch" data-on={locked ? "" : undefined} aria-hidden="true" />
          </button>
        </>
      )}
    </Popover>
  );
}
