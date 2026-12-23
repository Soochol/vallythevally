import { useId } from "react";
import { layoutMenu, type LayoutNaming } from "../layouts/presentation";

export function LayoutNameForm({ naming, busy }: { readonly naming: LayoutNaming; readonly busy: boolean }) {
  const noteId = useId();
  const saveAs = naming.operation === "saveAs";
  return (
    <form
      className="ov-namer"
      aria-label={saveAs ? "다른 이름으로 저장" : "이름 바꾸기"}
      onSubmit={(event) => {
        event.preventDefault();
        void layoutMenu.submitName();
      }}
    >
      <input
        type="text"
        autoFocus
        aria-label="레이아웃 이름"
        value={naming.value}
        disabled={busy}
        aria-invalid={naming.error !== null}
        aria-describedby={noteId}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => layoutMenu.changeName(event.target.value)}
      />
      <button type="submit" className="ov-text ov-text-strong" disabled={busy}>저장</button>
      <button type="button" className="ov-text" disabled={busy} onClick={() => layoutMenu.cancelNaming()}>취소</button>
      <span id={noteId} className="ov-namer-note" role={naming.error ? "alert" : undefined} data-state={naming.error ? "failed" : undefined}>
        {naming.error ?? (saveAs ? "지금 화면을 새 레이아웃으로 저장합니다 · 1~20자" : "1~20자")}
      </span>
    </form>
  );
}
