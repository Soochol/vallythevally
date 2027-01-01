import { useState } from "react";
import type { ReleaseNote } from "../../api/releaseNotes";
import { useNewBuildStore } from "../../stores/newBuild";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";
import { ReleaseGroups } from "./ReleaseItems";
import { itemsOf } from "./releaseModel";
import { useMarkReleases, useUnreadReleases } from "./useReleaseNotes";

export function PhoneReleases() {
  const newBuild = useNewBuildStore((s) => s.version !== null);
  const unread = useUnreadReleases();
  const mark = useMarkReleases();
  const [shown, setShown] = useState<readonly ReleaseNote[] | null>(null);
  const count = itemsOf(unread).length;
  const open = () => {
    setShown(unread);
    mark("read");
  };
  return (
    <>
      {(newBuild || count > 0) && (
        <div className="phone-me-menu-group" role="group" aria-label="업데이트">
          {newBuild && <button type="button" className="phone-me-menu-row" onClick={() => location.reload()}>새 버전이 나왔습니다. 새로 고침</button>}
          {count > 0 && <button type="button" className="phone-me-menu-row num" onClick={open}>새로워진 점 {count}</button>}
        </div>
      )}
      <PhoneBottomSheet open={shown !== null} ariaLabel="새로워진 점" title="새로워진 점" testId="phone-releases" onClose={() => setShown(null)}>
        <ReleaseGroups items={itemsOf(shown ?? [])} onLeave={() => setShown(null)} />
      </PhoneBottomSheet>
    </>
  );
}
