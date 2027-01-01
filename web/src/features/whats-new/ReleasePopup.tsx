import { useEffect, useId, useState } from "react";
import type { ReleaseNote } from "../../api/releaseNotes";
import { DialogFrame } from "../../ui/DialogParts";
import { openSystemSettings } from "../system-settings/open";
import { ReleasePicture } from "./ReleaseItems";
import { SHOWN_ITEMS } from "./releaseModel";
import { useMarkReleases } from "./useReleaseNotes";

interface PagesProps {
  readonly release: ReleaseNote;
  readonly titleId: string;
  onDone(): void;
}

function ReleasePages({ release, titleId, onDone }: PagesProps) {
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
        <button type="button" autoFocus className="btn-primary" onClick={last ? onDone : () => setAt(at + 1)}>{last ? "닫기" : "다음"}</button>
      </div>
    </>
  );
}

export function ReleasePopup({ release, onDone }: { readonly release: ReleaseNote; onDone(): void }) {
  const titleId = useId();
  return (
    <DialogFrame labelledBy={titleId} width="w-[min(520px,calc(100vw-32px))]" panelClassName="release-popup" onClose={onDone}>
      <ReleasePages release={release} titleId={titleId} onDone={onDone} />
    </DialogFrame>
  );
}
