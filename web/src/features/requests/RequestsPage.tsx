import { type FormEvent, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchInbox } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import {
  createRequestMessage,
  deleteMyRequest,
  fetchMyRequestDetail,
  fetchMyRequests,
  markRequestRead,
  type MyRequestListResponse,
  type RequestDetailItem,
  type RequestSummaryItem,
} from "../../api/requests";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { syncInboxToCommPanel } from "../../stores/commPanel";
import { ArrowLeftIcon, ListIcon, PenIcon } from "../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import { PhoneBottomBar, type PhoneBottomBarItems } from "../phone-shell/PhoneBottomBar";
import { RequestComposer } from "./RequestComposer";
import { RequestListRow } from "./RequestListRow";
import { RequestThread } from "./RequestThread";
import { extractRequestId, REQUEST_BODY_MAX } from "./requestView";
import "./requests.css";

type PhoneTab = "new" | "mine";

export function RequestsPage() {
  const params = useParams<{ requestId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const desktop = useMediaQuery(DESKTOP_QUERY);

  const selectedId = extractRequestId(location.pathname, params.requestId);
  const [phoneTab, setPhoneTab] = useState<PhoneTab>(selectedId !== null ? "mine" : "new");
  const [busy, setBusy] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [phoneReply, setPhoneReply] = useState("");
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const readingIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setThreadError(null);
    setPhoneReply("");
    if (selectedId !== null) setPhoneTab("mine");
  }, [selectedId]);

  const listQuery = useQuery({
    queryKey: ["requests", "list"] as const,
    queryFn: ({ signal }) => fetchMyRequests(signal),
    staleTime: 15_000,
  });

  const detailQuery = useQuery({
    queryKey: ["requests", "detail", selectedId] as const,
    queryFn: ({ signal }) => fetchMyRequestDetail(selectedId!, signal),
    enabled: selectedId !== null,
    staleTime: 15_000,
  });

  const items = listQuery.data?.items ?? [];
  const unreadCount = listQuery.data?.unreadCount ?? 0;
  const selectedSummary = selectedId !== null ? items.find((item) => item.id === selectedId) ?? null : null;
  const shouldMarkRead =
    selectedId !== null &&
    (detailQuery.data?.hasUnreadReply === true || selectedSummary?.hasUnreadReply === true);

  useEffect(() => {
    if (!shouldMarkRead || selectedId === null) return;
    if (readingIdsRef.current.has(selectedId)) return;
    readingIdsRef.current.add(selectedId);
    const targetId = selectedId;
    void markRequestRead(targetId)
      .then(() => {
        queryClient.setQueryData<RequestDetailItem>(["requests", "detail", targetId], (prev) =>
          prev ? { ...prev, hasUnreadReply: false } : prev,
        );
        queryClient.setQueryData<MyRequestListResponse>(["requests", "list"], (prev) => {
          if (!prev) return prev;
          const items = prev.items.map((item) =>
            item.id === targetId ? { ...item, hasUnreadReply: false } : item,
          );
          return { items, unreadCount: items.filter((item) => item.hasUnreadReply).length };
        });
        void queryClient.invalidateQueries({ queryKey: ["requests"] });
        void queryClient
          .fetchQuery({
            queryKey: ["community", "inbox"],
            queryFn: ({ signal }) => fetchInbox(signal),
            staleTime: 0,
          })
          .then((data) => syncInboxToCommPanel(data))
          .catch(() => {});
      })
      .catch(() => {})
      .finally(() => {
        readingIdsRef.current.delete(targetId);
      });
  }, [queryClient, selectedId, shouldMarkRead]);

  const handleSelectRow = (item: RequestSummaryItem) => {
    setPhoneTab("mine");
    void navigate(`/requests/${encodeURIComponent(item.id)}`);
  };

  const handleNewClick = () => {
    setPhoneTab("new");
    void navigate("/requests");
    requestAnimationFrame(() => composerTextareaRef.current?.focus());
  };

  const handleCreated = (created: RequestDetailItem) => {
    queryClient.setQueryData(["requests", "detail", created.id], created);
    void queryClient.invalidateQueries({ queryKey: ["requests", "list"] });
    setPhoneTab("mine");
    void navigate(`/requests/${encodeURIComponent(created.id)}`);
  };

  const handleSendReply = async (body: string): Promise<boolean> => {
    if (selectedId === null) return false;
    setBusy(true);
    setThreadError(null);
    try {
      const updated = await createRequestMessage(selectedId, body);
      queryClient.setQueryData(["requests", "detail", selectedId], updated);
      void queryClient.invalidateQueries({ queryKey: ["requests", "list"] });
      return true;
    } catch (error) {
      setThreadError(error instanceof ApiRequestError ? error.message : "답글을 보내지 못했습니다");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (selectedId === null) return;
    setBusy(true);
    setThreadError(null);
    try {
      await deleteMyRequest(selectedId);
      queryClient.removeQueries({ queryKey: ["requests", "detail", selectedId] });
      void queryClient.invalidateQueries({ queryKey: ["requests", "list"] });
      void queryClient
        .fetchQuery({
          queryKey: ["community", "inbox"],
          queryFn: ({ signal }) => fetchInbox(signal),
          staleTime: 0,
        })
        .then((data) => syncInboxToCommPanel(data))
        .catch(() => {});
      void navigate("/requests", { replace: true });
    } catch (error) {
      setThreadError(error instanceof ApiRequestError ? error.message : "요청을 삭제하지 못했습니다");
    } finally {
      setBusy(false);
    }
  };

  const handlePhoneReplySubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = phoneReply.trim();
    if (trimmed === "" || busy) return;
    const ok = await handleSendReply(trimmed);
    if (ok) setPhoneReply("");
  };

  const renderListRows = () => {
    if (listQuery.isPending) {
      return <Skeleton label="내 요청을 불러오는 중" shape="card" rows={3} />;
    }
    if (listQuery.isError) {
      return <ErrorState message="요청 목록을 불러오지 못했습니다" retry={() => void listQuery.refetch()} />;
    }
    if (items.length === 0) {
      return <EmptyState kind="none" title="보낸 요청이 없습니다" />;
    }
    return items.map((item) => (
      <RequestListRow
        key={item.id}
        item={item}
        selected={selectedId === item.id}
        forOps={false}
        onSelect={handleSelectRow}
      />
    ));
  };

  const renderDetailContent = (withReply: boolean) => {
    if (detailQuery.isPending) {
      return <Skeleton label="요청 내용을 불러오는 중" shape="card" rows={3} />;
    }
    if (detailQuery.isError || !detailQuery.data) {
      return (
        <ErrorState
          message="요청 내용을 불러오지 못했습니다"
          retry={() => void detailQuery.refetch()}
        />
      );
    }
    return (
      <RequestThread
        detail={detailQuery.data}
        forOps={false}
        withReply={withReply}
        busy={busy}
        error={threadError}
        onSendReply={withReply ? handleSendReply : undefined}
        onDelete={handleDelete}
      />
    );
  };

  if (desktop) {
    return (
      <PageFrame
        title="요청사항"
        fullWidth
        actions={
          <button type="button" className="btn-primary btn-sm" onClick={handleNewClick}>
            <PenIcon size={14} />
            <span>새 요청</span>
          </button>
        }
      >
        <div className="rq-split page-split">
          <div className="rq-list" aria-label="내 요청 목록">
            <div className="rq-list-top page-part-title">내 요청</div>
            {renderListRows()}
          </div>
          <div className="rq-pane">
            {selectedId !== null ? (
              renderDetailContent(true)
            ) : (
              <RequestComposer onCreated={handleCreated} textareaRef={composerTextareaRef} />
            )}
          </div>
        </div>
      </PageFrame>
    );
  }

  const phoneTabs: PhoneBottomBarItems<PhoneTab> = [
    { id: "new", label: "새 요청", icon: <PenIcon size={18} /> },
    {
      id: "mine",
      label: unreadCount > 0 ? `내 요청 · 새 답변 ${unreadCount}` : "내 요청",
      icon: <ListIcon size={18} />,
    },
  ];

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
            <div className="rq-ph-body">{renderDetailContent(false)}</div>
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
                renderListRows()
              ) : (
                <RequestComposer onCreated={handleCreated} textareaRef={composerTextareaRef} />
              )}
            </div>
            <PhoneBottomBar
              label="요청사항 보기"
              items={phoneTabs}
              activeId={phoneTab}
              onSelect={setPhoneTab}
            />
          </>
        )}
      </div>
    </PageFrame>
  );
}
