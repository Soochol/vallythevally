import { type FormEvent, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createOpsSanction, type SanctionDuration } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useSelectionStore } from "../../stores/selection";
import { Segmented } from "../ui/Segmented";
import { OPS_SANCTIONS_KEY } from "./communityQueries";

const SANCTION_DURATIONS = [
  { value: "1d", label: "1일" },
  { value: "7d", label: "7일" },
  { value: "permanent", label: "영구" },
] as const;

interface Props {
  readonly accountId: string | null;
  readonly initialReason?: string;
  onCreated?(id: string): void;
}

export function SanctionForm({ accountId, initialReason = "", onCreated }: Props) {
  const queryClient = useQueryClient();
  const showToast = useSelectionStore((s) => s.showToast);
  const [typedAccount, setTypedAccount] = useState("");
  const [duration, setDuration] = useState<SanctionDuration>("1d");
  const [reason, setReason] = useState(initialReason);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const target = (accountId ?? typedAccount).trim();
    const why = reason.trim();
    if (!target) {
      setError("계정 ID를 입력하세요");
      return;
    }
    if (!why) {
      setError("제재 사유를 입력하세요");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { sanction } = await createOpsSanction({ accountId: target, duration, reason: why });
      setTypedAccount("");
      setReason("");
      showToast("제재를 등록했습니다", { tone: "info" });
      await queryClient.invalidateQueries({ queryKey: OPS_SANCTIONS_KEY });
      onCreated?.(sanction.id);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "제재를 등록하지 못했습니다");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="ops-form" onSubmit={(event) => void submit(event)}>
      {accountId === null && (
        <>
          <span className="ops-form-label">계정 ID</span>
          <input
            type="text"
            className="ui-field ops-form-field"
            value={typedAccount}
            placeholder="계정 ID"
            aria-label="제재할 계정 ID"
            onChange={(event) => {
              setTypedAccount(event.target.value);
              setError(null);
            }}
          />
        </>
      )}
      <div className="ops-form-choice">
        <span className="ops-form-label">기간</span>
        <Segmented<SanctionDuration> label="제재 기간" variant="plain" size="sm" options={SANCTION_DURATIONS} value={duration} onChange={setDuration} />
      </div>
      <span className="ops-form-label">사유</span>
      <div className="ops-actions ops-form-field">
        <input
          type="text"
          className="ui-field ops-grow"
          value={reason}
          placeholder="제재 사유"
          aria-label="제재 사유"
          onChange={(event) => {
            setReason(event.target.value);
            setError(null);
          }}
        />
        <button type="submit" className="btn-danger" disabled={busy}>
          제재 적용
        </button>
      </div>
      {error !== null && <p role="alert" className="ops-error ops-form-field">{error}</p>}
    </form>
  );
}
