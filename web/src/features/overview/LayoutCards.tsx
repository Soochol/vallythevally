import type { LayoutSummary } from "../../api/generated/LayoutSummary";
import { LAYOUT_PRESETS, type LayoutPresetId } from "../../layout/presets";
import type { EditableLayout } from "../../stores/layout";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useLadderDensity, useUiStore } from "../../stores/ui";
import { CopyIcon, PenIcon, PlusIcon, TrashIcon } from "../../ui/icons";
import { useLayoutsStore } from "../layouts/controller";
import { useHoveredLayoutPreview } from "../layouts/layoutPreviewCache";
import { layoutMenu, type LayoutNaming } from "../layouts/presentation";
import { formatLayoutUpdatedAt, previewBoxes } from "../layouts/previewBoxes";
import { cardShift, type PlaneGeometry, type StageSize } from "./geometry";
import { LayoutNameForm } from "./LayoutNameForm";
import { WindowPicture } from "./WindowPicture";

export type LayoutEntry = Pick<LayoutSummary, "id" | "name" | "updatedAt">;
export type OverviewCard =
  | ({ readonly kind: "saved" } & LayoutEntry)
  | { readonly kind: "preset"; readonly id: string; readonly presetId: LayoutPresetId; readonly windowCount: number };

export function overviewCards(layouts: readonly LayoutSummary[], current: Pick<EditableLayout, "id" | "name">): readonly OverviewCard[] {
  const known = layouts.some((entry) => entry.id === current.id) ? layouts : [{ id: current.id, name: current.name, updatedAt: 0 }, ...layouts];
  return [
    ...known.map((entry): OverviewCard => ({ kind: "saved", id: entry.id, name: entry.id === current.id ? current.name : entry.name, updatedAt: entry.updatedAt })),
    ...LAYOUT_PRESETS.map((preset): OverviewCard => ({ kind: "preset", id: `preset:${preset.id}`, presetId: preset.id, windowCount: preset.windows.length })),
  ];
}

function CurrentLayoutTools() {
  const dirty = useLayoutStore((s) => s.dirty);
  const save = usePersistStore((s) => s.saves.layout);
  const persist = usePersistStore((s) => s.phase.kind);
  const { layouts, phase } = useLayoutsStore();
  const saving = save.kind === "saving";
  const failed = save.kind === "failed" || persist === "offline";
  const locked = phase === "busy" || saving || persist !== "ready";
  const onlyOne = layouts.length <= 1;
  return (
    <>
      <span className="ov-name-tools">
        <button type="button" className="ov-icon" aria-label="이름 바꾸기" title="이름 바꾸기" disabled={locked} onClick={() => layoutMenu.startNaming("rename")}><PenIcon size={16} /></button>
        <button type="button" className="ov-icon" aria-label="다른 이름으로 저장" title="다른 이름으로 저장" disabled={locked} onClick={() => layoutMenu.startNaming("saveAs")}><CopyIcon size={16} /></button>
        <button type="button" className="ov-icon" aria-label="지우기" title={onlyOne ? "레이아웃은 하나 이상 있어야 합니다" : "이 레이아웃 지우기"} disabled={locked || onlyOne} onClick={() => { void layoutMenu.confirmDelete(); }}><TrashIcon size={16} /></button>
      </span>
      {saving && <span className="ov-save-note">저장 중…</span>}
      {failed && <span className="ov-save-note" data-state="failed">{save.kind === "failed" && save.reason === "too_large" ? "설정이 64KB를 넘습니다. 지표나 비교 종목을 줄이세요" : "저장하지 못했습니다"}</span>}
      {(dirty || failed) && !saving && (
        <span className="ov-save">
          <button type="button" className="ov-text" disabled={locked || !dirty} onClick={() => layoutMenu.revert()}>되돌리기</button>
          <button type="button" className="ov-text ov-text-strong" aria-keyshortcuts="Control+S Meta+S" disabled={locked} onClick={() => { void layoutMenu.save(); }}>{failed ? "다시 저장" : "저장"}</button>
        </span>
      )}
    </>
  );
}

const PLANE_MARGIN = 8;

function LayoutPicture({ entry, currentId, near, geometry, stage }: { readonly entry: LayoutEntry; readonly currentId: string; readonly near: boolean; readonly geometry: PlaneGeometry; readonly stage: StageSize }) {
  const mode = useUiStore((s) => s.prefs.placementMode);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const density = useLadderDensity();
  const preview = useHoveredLayoutPreview({ active: near, target: entry, currentId });
  if (preview.status === "error") return <span className="ov-card-note">배치를 불러오지 못했습니다</span>;
  if (preview.status !== "ready") return null;
  const area = { w: stage.w - PLANE_MARGIN * 2, h: stage.h - PLANE_MARGIN * 2 };
  return (
    <span className="ov-card-picture" style={{ transform: `scale(${geometry.k})` }}>
      {previewBoxes({ windows: preview.entry.windows, placement: preview.entry.placement, mode, canvasArea, density }).map((box) => box.kind && (
        <span key={box.id} style={{ left: PLANE_MARGIN + (box.x / 100) * area.w, top: PLANE_MARGIN + (box.y / 100) * area.h }}>
          <WindowPicture kind={box.kind} w={(box.w / 100) * area.w} h={(box.h / 100) * area.h} />
        </span>
      ))}
    </span>
  );
}

export function LayoutCards({ cards, at, currentId, geometry, stage, naming, onBrowse, onOpen, onCreate }: {
  readonly cards: readonly OverviewCard[];
  readonly at: number;
  readonly currentId: string;
  readonly geometry: PlaneGeometry;
  readonly stage: StageSize;
  readonly naming: LayoutNaming | null;
  readonly onBrowse: (index: number) => void;
  readonly onOpen: (entry: LayoutEntry) => void;
  readonly onCreate: (card: OverviewCard) => void;
}) {
  const dirty = useLayoutStore((s) => s.dirty);
  const busy = useLayoutsStore((s) => s.phase === "busy");
  const nowSec = Math.floor(Date.now() / 1000);
  return (
    <div role="group" aria-label="레이아웃 목록" className="ov-cards">
      {cards.map((card, index) => {
        const centered = index === at;
        const current = card.id === currentId;
        const near = Math.abs(index - at) <= 1;
        const frame = { left: geometry.x, width: geometry.w, transform: `translateX(${cardShift(index, at, geometry)}px)` };
        const screen = { height: geometry.h };
        if (card.kind === "preset") {
          return (
            <div key={card.id} className="ov-card" data-layout-presets="" data-centered={centered ? "" : undefined} inert={!near} style={frame}>
              <div className="ov-card-name"><span className="ov-name">새 레이아웃</span></div>
              <button type="button" className="ov-card-screen ov-card-new" data-preset-id={card.presetId} aria-label="새 레이아웃 만들기" title={`기본 틀 · 창 ${card.windowCount}`} disabled={busy} style={screen} onClick={() => onCreate(card)}>
                <PlusIcon size={36} />
              </button>
            </div>
          );
        }
        return (
          <div key={card.id} className="ov-card" data-layout-card={card.id} data-centered={centered ? "" : undefined} data-current={current ? "" : undefined} aria-current={current ? "true" : undefined} inert={!near} style={frame}>
            <div className="ov-card-name">
              {current && centered && naming ? <LayoutNameForm naming={naming} busy={busy} /> : (
                <>
                  {current && dirty && <span className="ov-dirty" title="저장하지 않은 변경이 있습니다" />}
                  <span className="ov-name" title={card.name}>{card.name}</span>
                  {current && centered && <CurrentLayoutTools />}
                  {!current && centered && (
                    <>
                      <span className="ov-save-note">{formatLayoutUpdatedAt(card.updatedAt, nowSec)}</span>
                      <button type="button" className="ov-text ov-text-strong" disabled={busy} onClick={() => onOpen(card)}>열기</button>
                    </>
                  )}
                </>
              )}
            </div>
            {!(current && centered) && (
              <button type="button" className="ov-card-screen" aria-label={centered ? `${card.name} 레이아웃 열기` : `${card.name} 레이아웃 보기`} disabled={busy} style={screen} onClick={() => (centered ? onOpen(card) : onBrowse(index))}>
                {!current && <LayoutPicture entry={card} currentId={currentId} near={near} geometry={geometry} stage={stage} />}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
