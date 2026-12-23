import type { RefObject } from "react";
import { MAX_WINDOWS, WINDOW_FAMILIES, WINDOW_KINDS, type WindowIdentity, type WindowKind } from "../../layout/kinds";
import { CHART_LIMIT_REASON, WINDOW_LIMIT_REASON } from "../workspace/manage";
import type { WindowKindFamilyGroup } from "../workspace/windowPalette";
import { ScaledWindowPicture } from "./WindowPicture";

const PICTURE_H = 290;
const PICTURE_SCALE = 0.8;
const WIDE_PICTURE_W = 430;
const NARROW_PICTURE_W = 270;
const WIDE_KINDS: ReadonlySet<WindowKind> = new Set<WindowKind>(["chart", "similar", "index_intraday", "premarket", "tape_matrix", "brokers"]);

export function blockedReason(kind: WindowKind, windows: readonly WindowIdentity[]): string | null {
  if (kind === "chart" && windows.filter((window) => window.kind === "chart").length >= WINDOW_KINDS.chart.maxCount) return CHART_LIMIT_REASON;
  return windows.length >= MAX_WINDOWS ? WINDOW_LIMIT_REASON : null;
}

export function AddWindowPicker({ id, matching, picked, query, windows, picture, onPick, onAdd }: {
  readonly id: string;
  readonly matching: readonly WindowKindFamilyGroup[];
  readonly picked: WindowKind | null;
  readonly query: string;
  readonly windows: readonly WindowIdentity[];
  readonly picture: RefObject<HTMLDivElement | null>;
  readonly onPick: (kind: WindowKind) => void;
  readonly onAdd: (kind: WindowKind, keepPicking: boolean) => void;
}) {
  const matched = new Set(matching.flatMap(({ kinds }) => kinds));
  const pickedBlock = picked && blockedReason(picked, windows);
  const note = matched.size === 0 ? `“${query.trim()}”에 맞는 창이 없습니다` : windows.length >= MAX_WINDOWS ? WINDOW_LIMIT_REASON : pickedBlock;
  return (
    <div id={id} role="menu" aria-label="창 더하기" className="ov-picker">
      <div className="ov-families">
        {WINDOW_FAMILIES.map(({ id: family, label, kinds }) => (
          <div key={family} role="group" aria-label={label}>
            <span className="ov-family-name" aria-hidden="true">{label}</span>
            {kinds.map((kind) => {
              const blocked = blockedReason(kind, windows);
              return (
                  <button
                    key={kind}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="ov-kind"
                    data-picked={picked === kind ? "" : undefined}
                    data-unmatched={matched.has(kind) ? undefined : ""}
                    disabled={blocked !== null}
                    title={blocked ?? undefined}
                    onPointerMove={() => { if (picked !== kind) onPick(kind); }}
                    onClick={(event) => onAdd(kind, event.shiftKey)}
                  >
                    {WINDOW_KINDS[kind].name}
                  </button>
              );
            })}
          </div>
        ))}
        {note && <p className="ov-picker-note" role="status">{note}</p>}
      </div>
      <div className="ov-picture">
        {picked && (
          <div ref={picture} key={picked}>
            <ScaledWindowPicture kind={picked} w={WIDE_KINDS.has(picked) ? WIDE_PICTURE_W : NARROW_PICTURE_W} h={PICTURE_H} k={PICTURE_SCALE} sample />
          </div>
        )}
      </div>
    </div>
  );
}
