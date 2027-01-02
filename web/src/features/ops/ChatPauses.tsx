import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type ChatPauseItem, formatCommunityTime, formatFullDateTime, liftChatPause } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useSelectionStore } from "../../stores/selection";
import { SlidingPlate } from "../overlay/PagePlate";
import { CHAT_PAUSE_REASONS, needsOperator, pauseLength, pauseState } from "./communityModel";
import { OPS_SANCTIONS_KEY } from "./communityQueries";
import { EraseChatButton } from "./EraseChatButton";
import { SanctionForm } from "./SanctionForm";
import { SplitRow } from "./SplitView";

const nameOf = (pause: ChatPauseItem) => pause.authorName ?? pause.accountId;

interface PauseRowsProps {
  readonly title: string;
  readonly pauses: readonly ChatPauseItem[];
  readonly chosenId: string | null;
  onPick(id: string): void;
}

export function PauseRows({ title, pauses, chosenId, onPick }: PauseRowsProps) {
  return (
    <section className="ops-group">
      <h2 className="ops-subtitle">{title}</h2>
      <ul className="ops-rows" aria-label={title}>
        <SlidingPlate as="li" soft />
        {pauses.map((pause) => (
          <SplitRow
            key={pause.id}
            title={nameOf(pause)}
            state={pauseState(pause)}
            tone={needsOperator(pause) ? "warn" : undefined}
            detail={`${CHAT_PAUSE_REASONS[pause.reason]}, 24시간 안에 ${pause.step}번째`}
            aside={formatCommunityTime(pause.startedAtMs)}
            current={pause.id === chosenId}
            onSelect={() => onPick(pause.id)}
          />
        ))}
      </ul>
    </section>
  );
}

export function PauseDetail({ pause, onSanctioned }: { readonly pause: ChatPauseItem; onSanctioned(id: string): void }) {
  const queryClient = useQueryClient();
  const showToast = useSelectionStore((s) => s.showToast);
  const [busy, setBusy] = useState(false);

  const lift = async () => {
    setBusy(true);
    try {
      await liftChatPause(pause.id);
      showToast("채팅 멈춤을 해제했습니다", { tone: "info" });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "채팅 멈춤을 해제하지 못했습니다", { tone: "error" });
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: OPS_SANCTIONS_KEY });
    }
  };

  return (
    <article className="ops-message">
      <div className="ops-pane-head">
        <div>
          <h2 className="page-part-title ops-pane-title">{nameOf(pause)}</h2>
          <p className="ops-note num">
            자동 {pauseLength(pause)}, {pause.active ? `${formatFullDateTime(pause.untilMs)}까지` : pauseState(pause)}
          </p>
          <p className="ops-note">작성자 계정 {pause.accountId}</p>
        </div>
        {pause.active && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void lift()}>
            해제
          </button>
        )}
      </div>
      <p className="ops-body">
        {CHAT_PAUSE_REASONS[pause.reason]}, 24시간 안에 {pause.step}번째입니다. 채팅만 멈추고 글과 댓글은 쓸 수 있습니다.
      </p>
      <div className="ops-actions">
        <EraseChatButton
          label="이 사람 메시지 모두 삭제"
          title={`${nameOf(pause)}의 메시지를 모두 지울까요?`}
          className="btn"
          scope={{ kind: "author", accountId: pause.accountId }}
          onErased={() => {}}
        />
      </div>
      <section className="ops-divided" aria-label="작성자 제재">
        <h3 className="ops-subtitle">작성자 제재</h3>
        <SanctionForm accountId={pause.accountId} initialReason="채팅 도배" onCreated={onSanctioned} />
      </section>
    </article>
  );
}
