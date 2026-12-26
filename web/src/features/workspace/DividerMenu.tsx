import type { RefObject } from "react";
import { equalizeAll, equalizeRun } from "../../layout/dock/balance";
import { applyPreset } from "../../layout/dock/push";
import { presetLead, type SharePreset } from "../../layout/dock/stops";
import { layoutDock, wholePixels, type DockSpace, type GutterBox } from "../../layout/dock/geometry";
import type { DockPlacement } from "../../layout/placement";
import { useLayoutStore } from "../../stores/layout";
import { Menu, type MenuItem } from "../menu/Menu";
import type { MenuGlyphName } from "../menu/MenuGlyph";
import type { CommitRatios } from "./Divider";
import { mergeRepeatedReasons } from "./menuReasons";

type Preset = { label: string; preset: SharePreset; glyph: MenuGlyphName };

const PRESETS: Record<"row" | "column", Preset[]> = {
  row: [{ label: "반반", preset: "half", glyph: "halfRow" }, { label: "왼쪽 1/3", preset: "one-two", glyph: "leadThirdRow" }, { label: "왼쪽 2/3", preset: "two-one", glyph: "leadTwoThirdsRow" }, { label: "기본 비율", preset: "default", glyph: "defaultRow" }],
  column: [{ label: "반반", preset: "half", glyph: "halfColumn" }, { label: "위 1/3", preset: "one-two", glyph: "leadThirdColumn" }, { label: "위 2/3", preset: "two-one", glyph: "leadTwoThirdsColumn" }],
};

const LEAST_REASON = { row: "최소 폭 때문에 맞출 수 없습니다", column: "최소 높이 때문에 맞출 수 없습니다" };

const rectsOf = (placement: DockPlacement, space: DockSpace) => {
  const px = wholePixels(space);
  return JSON.stringify(layoutDock(placement.root, px.area, px.gap).groups.map(({ rect }) => rect));
};

export function DividerMenu({ box, dock, space, onCommit, root, at, onClose }: { box: GutterBox; dock: DockPlacement; space: DockSpace; onCommit: CommitRatios; root: RefObject<HTMLElement | null>; at: { x: number; y: number }; onClose(): void }) {
  const canUndo = useLayoutStore((s) => s.steps.length > 0);
  const dir = box.node.dir;
  const current = dir === "row" ? box.rect.x - box.bounds.x : box.rect.y - box.bounds.y;
  const share = Math.round((current / (dir === "row" ? box.bounds.w : box.bounds.h)) * 100);
  const preset = ({ label, preset, glyph }: Preset): MenuItem => {
    const target = presetLead(dock, box.path, space, preset);
    const unchanged = target?.lead === current;
    const disabledReason = unchanged ? undefined : target?.clamped !== false ? LEAST_REASON[dir] : undefined;
    return { kind: "action", label, glyph, disabled: unchanged || target === null || target.clamped, disabledReason, onSelect: () => onCommit(applyPreset(dock, box.path, preset, space).dock, dock) };
  };
  const apply = (next: DockPlacement) => {
    if (rectsOf(next, space) !== rectsOf(dock, space)) onCommit(next, dock);
  };
  const items: MenuItem[] = [
    ...PRESETS[dir].map(preset),
    { kind: "separator" },
    { kind: "action", label: "같은 방향 고르게", glyph: "evenRun", onSelect: () => apply(equalizeRun(dock, box.path, space)) },
    { kind: "action", label: "모두 고르게", glyph: "evenAll", onSelect: () => apply(equalizeAll(dock, space)) },
    { kind: "separator" },
    { kind: "action", label: "배치 되돌리기", glyph: "undo", disabled: !canUndo, onSelect: () => useLayoutStore.getState().undoArrangement() },
  ];
  return <Menu label="경계 크기" contextHead={{ title: "창 경계", aside: `${share} : ${100 - share}` }} root={root} items={mergeRepeatedReasons(items)} style={{ left: at.x, top: at.y }} onClose={onClose} />;
}
