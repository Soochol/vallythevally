import { type KeyboardEvent, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import type { ReleaseNote } from "../../api/releaseNotes";
import { DialogFrame } from "../../ui/DialogParts";
import { openSystemSettings } from "../system-settings/open";
import { ReleasePicture } from "./ReleaseItems";
import { SHOWN_ITEMS } from "./releaseModel";
import { useMarkReleases } from "./useReleaseNotes";

interface PagesProps {
  readonly release: ReleaseNote;
  readonly titleId: string;
  readonly takesFocus: boolean;
  onDone(): void;
}

function ReleasePages({ release, titleId, takesFocus, onDone }: PagesProps) {
  const [at, setAt] = useState(0);
  const mark = useMarkReleases();
  const pages = release.items.slice(0, SHOWN_ITEMS);
  const item = pages[at];
  useEffect(() => mark("popup"), [mark]);
  if (item === undefined) return null;
  const last = at === pages.length - 1;
  const openPast = () => {
    onDone();
    openSystemSettings("about");
  };
  return (
    <>
      <div className="release-popup-top">
        <b>업데이트</b>
        <span className="num">{release.version}</span>
      </div>
      {item.imageId !== null && <ReleasePicture item={item} large />}
      <div className="release-popup-words" aria-live="polite">
        <h2 id={titleId}>{item.title}</h2>
        {item.body !== "" && <p>{item.body}</p>}
      </div>
      <div className="release-popup-foot">
        {pages.length > 1 && (
          <span className="release-dots" role="img" aria-label={`${pages.length}개 중 ${at + 1}번째`}>
            {pages.map((page, index) => <i key={page.title} data-on={index === at ? "" : undefined} />)}
          </span>
        )}
        <button type="button" className="btn-ghost release-past-link" onClick={openPast}>지난 업데이트</button>
        {!last && <button type="button" className="btn" onClick={onDone}>닫기</button>}
        <button type="button" autoFocus={takesFocus} className="btn-primary" onClick={last ? onDone : () => setAt(at + 1)}>{last ? "닫기" : "다음"}</button>
      </div>
    </>
  );
}

const KEPT_FROM_CHART = ["pointerdown", "dblclick", "contextmenu", "wheel", "keydown"] as const;
const keepFromChart = (event: Event) => event.stopPropagation();

function useLayerIn(chart: HTMLElement): HTMLElement | null {
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const made = document.createElement("div");
    made.className = "release-in-chart";
    for (const type of KEPT_FROM_CHART) made.addEventListener(type, keepFromChart);
    chart.append(made);
    setLayer(made);
    return () => made.remove();
  }, [chart]);
  return layer;
}

function ReleaseInChart({ chart, release, onDone }: { readonly chart: HTMLElement; readonly release: ReleaseNote; onDone(): void }) {
  const titleId = useId();
  const layer = useLayerIn(chart);
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") onDone();
  };
  return layer && createPortal(
    <div role="dialog" aria-labelledby={titleId} data-dialog-drop="" className="ui-dialog release-popup" onKeyDown={closeOnEscape}>
      <ReleasePages release={release} titleId={titleId} takesFocus={false} onDone={onDone} />
    </div>,
    layer,
  );
}

export function ReleasePopup({ release, chart, onDone }: { readonly release: ReleaseNote; readonly chart: HTMLElement | null; onDone(): void }) {
  const titleId = useId();
  if (chart !== null) return <ReleaseInChart chart={chart} release={release} onDone={onDone} />;
  return (
    <DialogFrame labelledBy={titleId} width="w-[min(520px,calc(100vw-32px))]" panelClassName="release-popup" onClose={onDone}>
      <ReleasePages release={release} titleId={titleId} takesFocus onDone={onDone} />
    </DialogFrame>
  );
}
