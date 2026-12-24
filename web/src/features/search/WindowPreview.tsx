import type { WindowKind } from "../../layout/kinds";
import { ScaledWindowPicture } from "../overview/WindowPicture";

const PICTURE_W = 308;
const PICTURE_H = 400;
const PICTURE_SCALE = 0.8;

export function WindowPreview({ kind, openCount, blocked }: { readonly kind: WindowKind; readonly openCount: number; readonly blocked: string | null }) {
  return (
    <aside aria-label="창 미리보기" className="w-[280px] flex-none space-y-3 overflow-y-auto border-l border-line p-4 phone:hidden">
      <ScaledWindowPicture kind={kind} w={PICTURE_W} h={PICTURE_H} k={PICTURE_SCALE} sample />
      {openCount > 0 && <p className="text-xs text-text-3">열린 창 {openCount}</p>}
      {blocked && <p className="text-s text-text-2">{blocked}</p>}
    </aside>
  );
}
