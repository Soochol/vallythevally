import { type FormEvent, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import type { RequestSummaryItem } from "../../api/requests";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { ArrowLeftIcon, PenIcon } from "../../ui/icons";
import { PageFrame } from "../pages/PageFrame";
import { usePhoneViews } from "../phone-shell/phoneViews";
import { composeKindOf } from "./composeState";
import { MyRequestList, MyRequestThread } from "./MyRequestPanes";
import { RequestComposer } from "./RequestComposer";
import { extractRequestId, REQUEST_BODY_MAX } from "./requestView";
import { useMyRequests } from "./useMyRequests";
import "./requests.css";

type PhoneTab = "new" | "mine";

export function RequestsPage() {
  const params = useParams<{ requestId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const desktop = useMediaQuery(DESKTOP_QUERY);

  const selectedId = extractRequestId(location.pathname, params.requestId);
  const [phoneTab, setPhoneTab] = useState<PhoneTab>(selectedId !== null ? "mine" : "new");
  const [phoneReply, setPhoneReply] = useState("");
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setPhoneReply("");
    if (selectedId !== null) setPhoneTab("mine");
  }, [selectedId]);

  const asksNew = selectedId === null && composeKindOf(location.state) !== null;
  useEffect(() => {
    if (asksNew) setPhoneTab("new");
  }, [asksNew, location.key]);

  const requests = useMyRequests({
    selectedId,
    onCreated: (requestId) => {
      setPhoneTab("mine");
      void navigate(`/requests/${encodeURIComponent(requestId)}`);
    },
    onDeleted: () => void navigate("/requests", { replace: true }),
  });
  const { detailQuery, unreadCount, busy, handleCreated, sendReply } = requests;

  const handleSelectRow = (item: RequestSummaryItem) => {
    setPhoneTab("mine");
    void navigate(`/requests/${encodeURIComponent(item.id)}`);
  };

  const handleNewClick = () => {
    setPhoneTab("new");
    void navigate("/requests");
    requestAnimationFrame(() => composerTextareaRef.current?.focus());
  };

  const handlePhoneReplySubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = phoneReply.trim();
    if (trimmed === "" || busy) return;
    const ok = await sendReply(trimmed);
    if (ok) setPhoneReply("");
  };

  usePhoneViews(
    desktop || selectedId !== null
      ? null
      : {
          label: "요청사항 보기",
          items: [
            { id: "new", label: "새 요청" },
            { id: "mine", label: unreadCount > 0 ? `내 요청 · 새 답변 ${unreadCount}` : "내 요청" },
          ],
          activeId: phoneTab,
          onSelect: (id) => setPhoneTab(id === "mine" ? "mine" : "new"),
        },
  );

  const list = <MyRequestList requests={requests} selectedId={selectedId} onSelect={handleSelectRow} />;

  if (desktop) {
    return (
      <PageFrame
        title="요청사항"
        fullWidth
        actions={
          selectedId !== null && (
            <button type="button" className="btn-primary btn-sm" onClick={handleNewClick}>
              <PenIcon size={14} />
              <span>새 요청</span>
            </button>
          )
        }
      >
        <div className="rq-split page-split">
          <div className="rq-list" aria-label="내 요청 목록">
            <div className="rq-list-top page-part-title">내 요청</div>
            {list}
          </div>
          <div className="rq-pane">
            {selectedId !== null ? (
              <MyRequestThread requests={requests} withReply />
            ) : (
              <RequestComposer onCreated={handleCreated} textareaRef={composerTextareaRef} />
            )}
          </div>
        </div>
      </PageFrame>
    );
  }

  return (
    <PageFrame title="요청사항" fullWidth>
      <div className="rq-phone-view">
        {selectedId !== null ? (
          <>
            <div className="rq-ph-subbar">
              <button
                type="button"
                className="btn-ghost rq-ph-back"
                onClick={() => {
                  setPhoneTab("mine");
                  void navigate("/requests");
                }}
              >
                <ArrowLeftIcon size={16} />
                <span>내 요청 목록</span>
              </button>
            </div>
            <div className="rq-ph-body">
              <MyRequestThread requests={requests} withReply={false} />
            </div>
            {detailQuery.isSuccess && detailQuery.data !== undefined && (
              <form className="rq-ph-send" onSubmit={(event) => void handlePhoneReplySubmit(event)}>
                <input
                  type="text"
                  className="ui-field rq-ph-input"
                  maxLength={REQUEST_BODY_MAX}
                  placeholder="더 적을 내용"
                  aria-label="더 적을 내용"
                  value={phoneReply}
                  onChange={(event) => setPhoneReply(event.target.value)}
                />
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={busy || phoneReply.trim().length === 0}
                >
                  보내기
                </button>
              </form>
            )}
          </>
        ) : (
          <>
            <div className="rq-ph-body" data-list={phoneTab === "mine" ? "true" : undefined}>
              {phoneTab === "mine" ? (
                list
              ) : (
                <RequestComposer onCreated={handleCreated} textareaRef={composerTextareaRef} />
              )}
            </div>
          </>
        )}
      </div>
    </PageFrame>
  );
}
