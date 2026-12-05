import { useEffect, useRef, useState } from "react";
import { MAX_DISPLAY_NAME, normalizeDisplayName } from "../../persist/profile";
import { useUiStore } from "../../stores/ui";
import { Field } from "../ui/Field";

interface Props {
  autoFocus?: boolean;
  onDone?(): void;
}

export function DisplayNameField({ autoFocus = false, onDone }: Props) {
  const saved = useUiStore((s) => s.prefs.profile.displayName);
  const setDisplayName = useUiStore((s) => s.setDisplayName);
  const [draft, setDraft] = useState(saved ?? "");
  const pending = useRef<string | null>(null);

  useEffect(() => setDraft(saved ?? ""), [saved]);

  const commit = () => {
    if (pending.current === null) return;
    const value = pending.current;
    pending.current = null;
    setDisplayName(value);
    setDraft(normalizeDisplayName(value) ?? "");
  };

  const commitOnUnmount = useRef(commit);
  commitOnUnmount.current = commit;
  useEffect(() => () => commitOnUnmount.current(), []);
  useEffect(() => {
    const commitWhenHidden = () => { if (document.visibilityState === "hidden") commitOnUnmount.current(); };
    document.addEventListener("visibilitychange", commitWhenHidden, true);
    return () => document.removeEventListener("visibilitychange", commitWhenHidden, true);
  }, []);

  return (
    <div className="acct-name-field">
      <Field
        label="표시 이름(선택)"
        help="셋업과 함께 계정 서버에 저장됩니다. 실명을 적지 않아도 됩니다."
        value={draft}
        maxLength={MAX_DISPLAY_NAME}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => { pending.current = event.target.value; setDraft(event.target.value); }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          commit();
          onDone?.();
        }}
      />
      {onDone && <button type="button" className="btn acct-name-done" onClick={() => { commit(); onDone(); }}>완료</button>}
    </div>
  );
}
