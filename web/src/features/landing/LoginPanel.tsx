import type { RefObject } from "react";
import { requestEmailLogin } from "../../session/emailLogin";
import { loginReturnTarget, markLoginStarted, rememberLoginAim } from "../../stores/loginReturn";
import { isVisitor } from "../../stores/persist";
import { useLoginMethods } from "../email-login/useLoginMethods";
import { useMailLogin } from "../email-login/useMailLogin";
import { LoginPopover } from "./LoginPopover";
import { useLoginStart } from "./useLoginStart";

export function useLoginPanel() {
  const methods = useLoginMethods();
  const mail = useMailLogin({
    request: (email) => {
      if (isVisitor()) markLoginStarted();
      else rememberLoginAim();
      return requestEmailLogin({ email, returnTo: loginReturnTarget(), appLogin: null });
    },
    followsOtherTabs: true,
  });
  const { leaving, error, login } = useLoginStart();
  return { methods, mail, leaving, error, login };
}

export function LoginPanel({ panel, anchor, failure, onClose }: { readonly panel: ReturnType<typeof useLoginPanel>; readonly anchor: RefObject<HTMLElement | null>; readonly failure: string | null; readonly onClose: () => void }) {
  return (
    <LoginPopover
      anchor={anchor}
      failure={failure}
      leaving={panel.leaving}
      error={panel.error}
      methods={panel.methods}
      mail={panel.mail}
      onLogin={(provider) => void panel.login(provider)}
      onClose={onClose}
    />
  );
}
