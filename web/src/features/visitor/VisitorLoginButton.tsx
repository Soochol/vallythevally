import { useEffect, useRef, useState } from "react";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { closeLoginPrompt, openLoginPrompt, useLoginPromptStore } from "../../stores/visitorGate";
import { LoginPanel, useLoginPanel } from "../landing/LoginPanel";

export function VisitorLoginButton() {
  const open = useLoginPromptStore((s) => s.open);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useLoginPanel();
  const [failure] = useState(() => useAccountStore.getState().loginFailure);
  const [resumed] = useState(() => panel.mail.pending !== null);
  useEffect(() => {
    if (open) useSelectionStore.getState().closeDialog();
  }, [open]);
  useEffect(() => {
    if (failure !== null || resumed) openLoginPrompt();
    return closeLoginPrompt;
  }, [failure, resumed]);
  return (
    <>
      <button ref={anchor} type="button" className="btn btn-primary" aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? closeLoginPrompt() : openLoginPrompt())}>
        로그인
      </button>
      {open && <LoginPanel panel={panel} anchor={anchor} failure={failure} onClose={closeLoginPrompt} />}
    </>
  );
}
