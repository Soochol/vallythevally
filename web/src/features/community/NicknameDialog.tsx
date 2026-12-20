import { type FormEvent, useEffect, useId, useState } from "react";
import { updateNickname } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { usePublicMode } from "../../api/serverMode";
import { normalizeProviderNickname, resolveNickname } from "../../persist/profile";
import { useSessionProfileStore } from "../../session/session";
import { useUiStore } from "../../stores/ui";
import { DialogFrame } from "../../ui/DialogParts";
import { LEGAL_PATHS } from "../account/LegalLinksSection";

const COMMUNITY_NICKNAME_MIN = 1;
const COMMUNITY_NICKNAME_MAX = 24;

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
  const descId = useId();
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(useSessionProfileStore.getState().nickname ?? "");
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
    const len = Array.from(cleaned).length;
    if (len < COMMUNITY_NICKNAME_MIN || len > COMMUNITY_NICKNAME_MAX) {
      setError(`닉네임은 ${COMMUNITY_NICKNAME_MIN}자 이상 ${COMMUNITY_NICKNAME_MAX}자 이하로 입력하세요`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await updateNickname(cleaned);
      useSessionProfileStore.setState((prev) => ({ ...prev, nickname: result.nickname }));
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
        <p id={descId} className="comm-nick-desc">글과 댓글, 채팅에 표시할 닉네임을 먼저 정해 주세요. ({COMMUNITY_NICKNAME_MIN}~{COMMUNITY_NICKNAME_MAX}자)</p>
        <p className="comm-nick-notice">
          닉네임과 글은 다른 사용자에게 공개됩니다. 채팅은 30일 뒤 지워집니다.{" "}
          <a href={LEGAL_PATHS.communityTerms} target="_blank" rel="noopener noreferrer" className="comm-nick-link">
            커뮤니티 이용 규칙
          </a>
        </p>
        <form noValidate onSubmit={(event) => void handleSubmit(event)} className="comm-nick-form">
          <input
            id={inputId}
            type="text"
            className="ui-field"
            value={draft}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            aria-label="닉네임"
            aria-describedby={descId}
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
