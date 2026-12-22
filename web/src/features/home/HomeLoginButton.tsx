import { useRef, useState } from "react";
import { LoginPopover } from "../landing/LoginPopover";
import { useLoginStart } from "../landing/useLoginStart";

export function HomeLoginButton({ className }: { readonly className: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const { leaving, error, login } = useLoginStart();
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={`btn btn-primary ${className}`}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        로그인하고 시작하기
      </button>
      {open && (
        <LoginPopover
          anchor={anchor}
          failure={null}
          leaving={leaving}
          error={error}
          onLogin={(provider) => void login(provider)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
