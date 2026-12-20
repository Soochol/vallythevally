import { type FormEvent, useEffect, useId, useState } from "react";
import { updateNickname } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { usePublicMode } from "../../api/serverMode";
import { graphemeCount, MAX_DISPLAY_NAME, normalizeProviderNickname, resolveNickname } from "../../persist/profile";
import { useSessionProfileStore } from "../../session/session";
import { useUiStore } from "../../stores/ui";
import { DialogFrame } from "../../ui/DialogParts";

export function useResolvedNickname(): string | null {
  const publicMode = usePublicMode();
  const providerNickname = useSessionProfileStore((s) => s.nickname);
  const customName = useUiStore((s) => s.prefs.profile.displayName);
  if (publicMode) return normalizeProviderNickname(providerNickname);
  return resolveNickname(customName, providerNickname);
}

interface NicknameDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onSaved: (nickname: string) => void;
}

export function NicknameDialog({ open, onClose, onSaved }: NicknameDialogProps) {
  const titleId = useId();
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(useUiStore.getState().prefs.profile.displayName ?? "");
    setError(null);
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = normalizeProviderNickname(draft);
    if (cleaned === null) {
      setError("닉네임을 입력하세요");
      return;
    }
    const len = graphemeCount(cleaned);
    if (len < 2 || len > MAX_DISPLAY_NAME) {
      setError(`닉네임은 2자 이상 ${MAX_DISPLAY_NAME}자 이하로 입력하세요`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await updateNickname(cleaned);
      useSessionProfileStore.setState((prev) => ({ ...prev, nickname: result.nickname }));
      useUiStore.getState().setDisplayName(result.nickname);
      onSaved(result.nickname);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "닉네임을 저장하지 못했습니다");
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogFrame
      labelledBy={titleId}
      width="w-[min(420px,calc(100vw-32px))]"
      size="compact"
      onClose={busy ? () => {} : onClose}
    >
      <div className="comm-nick-dialog">
        <h2 id={titleId} className="comm-nick-title">커뮤니티 닉네임 정하기</h2>
        <p className="comm-nick-desc">글과 댓글, 채팅에 표시할 닉네임을 먼저 정해 주세요. (2~{MAX_DISPLAY_NAME}자)</p>
        <form onSubmit={(event) => void handleSubmit(event)} className="comm-nick-form">
          <input
            id={inputId}
            type="text"
            className="ui-field"
            value={draft}
            maxLength={MAX_DISPLAY_NAME}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            aria-label="닉네임"
            aria-invalid={error !== null ? true : undefined}
            placeholder="사용할 닉네임"
            onChange={(event) => {
              setDraft(event.target.value);
              if (error !== null) setError(null);
            }}
          />
          {error !== null && <p role="alert" className="comm-field-error">{error}</p>}
          <div className="comm-nick-actions">
            <button type="button" className="btn" disabled={busy} onClick={onClose}>취소</button>
            <button type="submit" className="btn-primary" disabled={busy}>저장</button>
          </div>
        </form>
      </div>
    </DialogFrame>
  );
}
