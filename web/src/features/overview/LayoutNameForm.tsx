import { useId } from "react";
import { layoutMenu, type LayoutNaming } from "../layouts/presentation";

const NAMING_COPY: Record<LayoutNaming["operation"], { readonly title: string; readonly hint: string }> = {
  rename: { title: "이름 바꾸기", hint: "1~20자" },
  saveAs: { title: "다른 이름으로 저장", hint: "지금 화면을 새 레이아웃으로 저장합니다 · 1~20자" },
  copy: { title: "사본 만들기", hint: "서버에 저장된 배치로 사본을 만듭니다 · 1~20자" },
};

export function LayoutNameForm({ naming, busy }: { readonly naming: LayoutNaming; readonly busy: boolean }) {
  const noteId = useId();
  const { title, hint } = NAMING_COPY[naming.operation];
  return (
    <form
      className="ov-namer"
      aria-label={title}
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
        {naming.error ?? hint}
      </span>
    </form>
  );
}
