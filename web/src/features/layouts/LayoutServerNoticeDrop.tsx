import { useLayoutsStore } from "./controller";
import { dismissLayoutServerNotice, type LayoutServerNotice } from "./serverNotice";
import "./layoutDrop.css";

const noticeText = (notice: LayoutServerNotice): string => {
  switch (notice.kind) {
    case "saved": return "서버에 저장했습니다";
    case "loaded": return "서버에서 불러왔습니다";
    case "problem": return notice.text;
  }
};

export function LayoutServerNoticeDrop({ notice }: { readonly notice: LayoutServerNotice }) {
  const busy = useLayoutsStore((s) => s.phase === "busy");
  const undo = notice.kind === "problem" ? null : notice.undo;
  return (
    <div role="status" className="layout-drop" data-tone={notice.kind === "problem" ? "failed" : undefined}>
      <span className="layout-drop-text">{noticeText(notice)}</span>
      {undo && (
        <button type="button" className="layout-drop-action" disabled={busy} onClick={() => { dismissLayoutServerNotice(); undo(); }}>취소</button>
      )}
    </div>
  );
}
