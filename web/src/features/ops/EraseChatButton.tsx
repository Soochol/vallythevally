import { type ReactNode, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ChatEraseScope, countErasableChat, eraseChat } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useSelectionStore } from "../../stores/selection";
import { SettingsDrop } from "../overlay/SettingsDrop";
import { Segmented } from "../ui/Segmented";
import { OPS_CHAT_KEY, OPS_REPORTS_KEY } from "./communityQueries";

const RANGES = {
  recent1h: { label: "최근 1시간", scope: { kind: "recent", hours: 1 } },
  recent24h: { label: "최근 24시간", scope: { kind: "recent", hours: 24 } },
  older1d: { label: "1일 지난 것", scope: { kind: "older", days: 1 } },
  older3d: { label: "3일 지난 것", scope: { kind: "older", days: 3 } },
  all: { label: "전체", scope: { kind: "all" } },
} as const satisfies Record<string, { readonly label: string; readonly scope: ChatEraseScope }>;

type RangeId = keyof typeof RANGES;

const RANGE_OPTIONS = (Object.keys(RANGES) as RangeId[]).map((value) => ({ value, label: RANGES[value].label }));
const ERASE_ALL_WORD = "비우기";

interface ErasePanelProps {
  readonly title: string;
  readonly scope: ChatEraseScope;
  readonly word?: string;
  readonly children?: ReactNode;
  onErased(): void;
  onClose(): void;
}

function ErasePanel({ title, scope, word, children, onErased, onClose }: ErasePanelProps) {
  const queryClient = useQueryClient();
  const showToast = useSelectionStore((s) => s.showToast);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const countQuery = useQuery({
    queryKey: [...OPS_CHAT_KEY, "count", scope],
    queryFn: () => countErasableChat(scope),
    staleTime: Infinity,
    gcTime: 0,
  });
  const found = countQuery.data;
  const confirmed = word === undefined || typed.trim() === word;

  const erase = async () => {
    if (found === undefined) return;
    setBusy(true);
    setError(null);
    try {
      const { erased } = await eraseChat(scope, found.asOfMs);
      showToast(`메시지 ${erased}건을 지웠습니다`, { tone: "info" });
      onErased();
      onClose();
      void queryClient.invalidateQueries({ queryKey: OPS_CHAT_KEY });
      void queryClient.invalidateQueries({ queryKey: OPS_REPORTS_KEY });
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "메시지를 지우지 못했습니다");
      setBusy(false);
    }
  };

  return (
    <div className="ops-erase">
      <h2>{title}</h2>
      {children}
      {countQuery.isError ? (
        <p role="alert" className="ops-error">지울 메시지 수를 받지 못했습니다</p>
      ) : found === undefined ? (
        <p role="status">지울 메시지를 세는 중입니다</p>
      ) : found.count === 0 ? (
        <p role="status">지울 메시지가 없습니다</p>
      ) : (
        <p role="status">
          {found.count}건을 모두에게서 지웁니다. 되돌릴 수 없습니다.
          {found.reportedCount > 0 && ` 이 가운데 ${found.reportedCount}건은 신고된 메시지라, 지우면 신고에서도 내용을 볼 수 없습니다.`}
        </p>
      )}
      {word !== undefined && (
        <input
          type="text"
          className="ui-field"
          value={typed}
          placeholder={`확인하려면 "${word}" 입력`}
          aria-label={`확인하려면 ${word} 입력`}
          onChange={(event) => setTyped(event.target.value)}
        />
      )}
      {error !== null && <p role="alert" className="ops-error">{error}</p>}
      <div className="ops-erase-actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>취소</button>
        <button type="button" className="btn-danger" disabled={busy || !confirmed || found === undefined || found.count === 0} onClick={() => void erase()}>
          {found === undefined ? "지우기" : `${found.count}건 지우기`}
        </button>
      </div>
    </div>
  );
}

function EraseDrop({ label, className, title, children }: {
  readonly label: string;
  readonly className: string;
  readonly title: string;
  readonly children: (close: () => void) => ReactNode;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button ref={opener} type="button" className={className} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <SettingsDrop anchor={opener} label={title} nearOpener onClose={close}>
          {children(close)}
        </SettingsDrop>
      )}
    </>
  );
}

interface EraseChatButtonProps {
  readonly label: string;
  readonly title: string;
  readonly scope: ChatEraseScope;
  readonly className: string;
  onErased(): void;
}

export function EraseChatButton({ label, title, scope, className, onErased }: EraseChatButtonProps) {
  return (
    <EraseDrop label={label} className={className} title={title}>
      {(close) => <ErasePanel title={title} scope={scope} onErased={onErased} onClose={close} />}
    </EraseDrop>
  );
}

export function ClearChatButton({ onErased }: { onErased(): void }) {
  const [range, setRange] = useState<RangeId>("recent1h");
  return (
    <EraseDrop label="비우기" className="btn btn-sm" title="채팅 비우기">
      {(close) => (
        <ErasePanel key={range} title="채팅 비우기" scope={RANGES[range].scope} word={range === "all" ? ERASE_ALL_WORD : undefined} onErased={onErased} onClose={close}>
          <Segmented<RangeId> label="지울 범위" size="sm" layout="grid" options={RANGE_OPTIONS} value={range} onChange={setRange} />
        </ErasePanel>
      )}
    </EraseDrop>
  );
}
