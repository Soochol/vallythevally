import { type FormEvent, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  categoryLabelOf,
  COMMUNITY_DISCLAIMER,
  createComment,
  deleteComment,
  deletePost,
  fetchPostDetail,
  formatCommunityTime,
  formatFullDateTime,
  reportContent,
  resolvePostReports,
  setPostEditorPick,
  setPostHidden,
  togglePostVote,
} from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { formatPercent, formatPrice } from "../../lib/format";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { MoreIcon } from "../../ui/icons";
import {
  AuthorProfilePopover,
  useAuthorProfilePopover,
} from "../community/AuthorProfilePopover";
import { CommunityAuthorMeta } from "../community/CommunityAuthorMeta";
import { PhoneImportantNoticeBanner } from "../community/PhoneImportantNoticeBanner";
import { NicknameDialog, useResolvedNickname } from "../community/NicknameDialog";
import { RichSymbolText } from "../community/SymbolChip";
import { ErrorState, Skeleton } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";
import { usePhoneShellChrome } from "../phone-shell/phoneChromeContext";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import { ExpectedMark } from "../phone-ui";
import { Badge } from "../ui/Badge";
import { quoteRateTone, useBoardSymbolQuotes } from "./useBoardSymbolQuotes";
import "./phoneBoard.css";

export interface PhonePostDetailViewProps {
  readonly postId: string;
  readonly onBack: () => void;
}

export function PhonePostDetailView({ postId, onBack }: PhonePostDetailViewProps) {
  const chrome = usePhoneShellChrome();
  const queryClient = useQueryClient();
  const sendSymbol = useSendSymbol();
  const isOp = useIsOperator();
  const account = useAccountStore((s) => s.status);
  const signedIn = account?.state === "signed_in";
  const currentAccountId = account?.state === "signed_in" ? account.accountId : null;
  const nickname = useResolvedNickname();
  const showToast = useSelectionStore((s) => s.showToast);

  const [moreOpen, setMoreOpen] = useState(false);
  const [commentBody, setCommentBody] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [nickDialogOpen, setNickDialogOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [hideReason, setHideReason] = useState("");
  const [hideFormOpen, setHideFormOpen] = useState(false);
  const [opBusy, setOpBusy] = useState(false);
  const pendingComment = useRef(false);
  const profilePopover = useAuthorProfilePopover();

  const detailQuery = useQuery({
    queryKey: ["community", "post-detail", postId],
    queryFn: ({ signal }) => fetchPostDetail(postId, signal),
    staleTime: 15_000,
  });
  const removed = detailQuery.error instanceof ApiRequestError && detailQuery.error.code === "not_found";
  const unreadable = detailQuery.isLoadingError || removed;

  const post = detailQuery.data?.post;
  const comments = detailQuery.data?.comments ?? [];
  const disclaimer = detailQuery.data?.disclaimer;
  const symbolQuotes = useBoardSymbolQuotes(post?.symbols ?? [], post !== undefined);
  const isOwn =
    post !== undefined &&
    (post.isMine || (currentAccountId !== null && post.authorAccount === currentAccountId));

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["community", "post-detail", postId] });
    void queryClient.invalidateQueries({ queryKey: ["community", "board"] });
  };

  const invalidateActivity = () => {
    void queryClient.invalidateQueries({ queryKey: ["community", "my-level"] });
    void queryClient.invalidateQueries({ queryKey: ["community", "profile"] });
  };

  const handleVote = async () => {
    try {
      await togglePostVote(postId);
      invalidate();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "추천을 처리하지 못했습니다", { tone: "error" });
    }
  };

  const handleReportPost = async () => {
    try {
      const res = await reportContent({ targetKind: "post", targetId: postId, reason: "부적절한 게시글" });
      showToast(res.folded ? "신고가 접수되어 글이 임시 접혔습니다" : "신고가 접수되었습니다", { tone: "info" });
      invalidate();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "신고를 접수하지 못했습니다", { tone: "error" });
    }
  };

  const handleConfirmDelete = async () => {
    setDeleteBusy(true);
    try {
      await deletePost(postId);
      showToast("글을 삭제했습니다", { tone: "info" });
      void queryClient.invalidateQueries({ queryKey: ["community", "board"] });
      invalidateActivity();
      onBack();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "글을 삭제하지 못했습니다", { tone: "error" });
    } finally {
      setDeleteBusy(false);
      setConfirmDeleteOpen(false);
    }
  };

  const submitComment = async () => {
    const trimmed = commentBody.trim();
    if (!trimmed || commentBusy) return;
    setCommentBusy(true);
    setCommentError(null);
    try {
      await createComment(postId, trimmed);
      setCommentBody("");
      invalidate();
      invalidateActivity();
    } catch (err) {
      setCommentError(err instanceof ApiRequestError ? err.message : "댓글을 등록하지 못했습니다");
    } finally {
      setCommentBusy(false);
    }
  };

  const handleCommentSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!signedIn) {
      setCommentError("로그인이 필요합니다");
      return;
    }
    if (!commentBody.trim()) return;
    if (nickname === null) {
      pendingComment.current = true;
      setNickDialogOpen(true);
      return;
    }
    void submitComment();
  };

  const handleDeleteComment = async (commentId: string) => {
    try {
      await deleteComment(commentId);
      invalidate();
      invalidateActivity();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "댓글을 삭제하지 못했습니다", { tone: "error" });
    }
  };

  const handleReportComment = async (commentId: string) => {
    try {
      await reportContent({ targetKind: "comment", targetId: commentId, reason: "부적절한 댓글" });
      showToast("신고가 접수되었습니다", { tone: "info" });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "신고를 접수하지 못했습니다", { tone: "error" });
    }
  };

  const handleOpPick = async (picked: boolean) => {
    setOpBusy(true);
    try {
      await setPostEditorPick(postId, picked);
      showToast(picked ? "운영 추천으로 지정했습니다" : "운영 추천을 해제했습니다", { tone: "info" });
      invalidate();
      invalidateActivity();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "처리에 실패했습니다", { tone: "error" });
    } finally {
      setOpBusy(false);
    }
  };

  const handleOpHide = async (hidden: boolean) => {
    setOpBusy(true);
    try {
      await setPostHidden(postId, hidden, hidden ? hideReason.trim() || "운영 기준 위반" : undefined);
      setHideFormOpen(false);
      setHideReason("");
      showToast(hidden ? "글을 숨겼습니다" : "숨김을 해제했습니다", { tone: "info" });
      invalidate();
      invalidateActivity();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "처리에 실패했습니다", { tone: "error" });
    } finally {
      setOpBusy(false);
    }
  };

  const handleOpResolveReports = async () => {
    setOpBusy(true);
    try {
      await resolvePostReports(postId);
      showToast("신고 접힘을 해제했습니다", { tone: "info" });
      invalidate();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "처리에 실패했습니다", { tone: "error" });
    } finally {
      setOpBusy(false);
    }
  };

  return (
    <div className="phone-shell-screen" data-testid="phone-board-detail-screen">
      <PhoneShellHeader
        menuOpen={chrome?.menuOpen ?? false}
        menuButtonRef={chrome?.menuButtonRef}
        title="커뮤니티"
        hideSearch
        onOpenMenu={chrome?.onOpenMenu ?? (() => {})}
        onOpenHome={chrome?.onOpenHome}
        onOpenSearch={chrome?.onOpenSearch ?? (() => useSelectionStore.getState().openSearch("page"))}
        actions={
          <button
            type="button"
            className="phone-shell-icon-btn"
            aria-label="글 더 보기"
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            data-testid="phone-board-more"
            onClick={() => setMoreOpen(true)}
          >
            <MoreIcon size={20} />
          </button>
        }
      />

      <div className="phone-shell-scroll">
        <div className="phone-board-detail-body">
          <PhoneImportantNoticeBanner />

          {detailQuery.isPending ? (
            <Skeleton label="글을 불러오는 중" shape="card" rows={3} />
          ) : unreadable || !post ? (
            <ErrorState message="글을 불러오지 못했습니다" retry={() => void detailQuery.refetch()} />
          ) : (
            <>
              <article className="phone-board-detail-article">
                {(post.kind === "notice" || post.editorPick || post.hidden || post.folded) && (
                  <div className="board-detail-tags">
                    {post.kind === "notice" && <Badge tone="warning">공지</Badge>}
                    {post.editorPick && <Badge tone="accent">운영 추천</Badge>}
                    {post.hidden && <Badge tone="danger">숨김</Badge>}
                    {post.folded && <Badge tone="warning">신고 접힘</Badge>}
                  </div>
                )}

                <h2 className="phone-board-detail-title">{post.title || "제목 없음"}</h2>

                <div className="phone-board-detail-meta">
                  <CommunityAuthorMeta
                    accountId={post.authorAccount}
                    authorName={post.authorName}
                    authorIsOperator={post.authorIsOperator}
                    authorLevel={post.authorLevel}
                    onOpenProfile={(target) =>
                      profilePopover.openProfile(target, {
                        reportTarget: {
                          kind: "post",
                          id: postId,
                          reason: "부적절한 게시글",
                          onReported: invalidate,
                        },
                        onBlocked: onBack,
                      })
                    }
                  />
                  {post.category && <span>{categoryLabelOf(post.category)}</span>}
                  <time className="comm-time num">{formatFullDateTime(post.createdAtMs)}</time>
                </div>

                {post.symbols.length > 0 && (
                  <div className="phone-board-sym-cards">
                    {post.symbols.map((code) => {
                      const sq = symbolQuotes.get(code);
                      const price = sq?.price ?? null;
                      const rate = sq?.changeRate ?? null;
                      return (
                        <button
                          key={code}
                          type="button"
                          className="phone-board-sym-card"
                          data-testid="phone-board-sym-card"
                          data-symbol={code}
                          onClick={() => sendSymbol({ code, name: sq?.name })}
                        >
                          <span className="phone-board-sym-card-left">
                            <span className="phone-board-sym-card-name">{sq?.name ?? code}</span>
                            <span className="phone-board-sym-card-code num">{code}</span>
                          </span>
                          <span className="phone-board-sym-card-right num">
                            {price !== null && (
                              <span className="phone-board-sym-card-price">
                                {formatPrice(price, false)}
                                {sq?.expected && <ExpectedMark />}
                              </span>
                            )}
                            {rate !== null && (
                              <span
                                className="phone-board-sym-rate"
                                data-tone={quoteRateTone(rate)}
                              >
                                {formatPercent(rate)}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {post.folded && !isOp ? (
                  <p className="comm-folded-notice">신고 접수로 임시 접힌 글입니다</p>
                ) : (
                  <>
                    <div className="board-detail-body">
                      <RichSymbolText text={post.body} />
                    </div>
                    {post.images.length > 0 && (
                      <div className="board-detail-images">
                        {post.images.map((img) => (
                          <img key={img.id} src={img.url} alt="첨부 이미지" className="board-detail-image" />
                        ))}
                      </div>
                    )}
                  </>
                )}

                <div className="phone-board-detail-actions">
                  <button
                    type="button"
                    className="phone-board-vote-btn"
                    aria-pressed={post.voted}
                    onClick={() => void handleVote()}
                  >
                    추천 <span className="num">{post.voteCount}</span>
                  </button>
                </div>

                <p className="board-disclaimer" data-testid="post-disclaimer">
                  {disclaimer || COMMUNITY_DISCLAIMER}
                </p>

                {isOp && hideFormOpen && (
                  <div className="board-op-hide-form">
                    <input
                      type="text"
                      className="ui-field board-op-hide-input"
                      value={hideReason}
                      placeholder="숨김 사유 입력"
                      aria-label="숨김 사유"
                      onChange={(event) => setHideReason(event.target.value)}
                    />
                    <button
                      type="button"
                      className="btn-danger phone-board-hide-confirm"
                      disabled={opBusy}
                      onClick={() => void handleOpHide(true)}
                    >
                      숨김 확정
                    </button>
                  </div>
                )}
              </article>

              <section className="phone-board-comments" aria-label="댓글">
                <h3 className="board-comments-title">
                  댓글 <span className="num">{comments.length}</span>
                </h3>

                {comments.length === 0 ? (
                  <p className="board-comments-empty">아직 댓글이 없습니다</p>
                ) : (
                  <ul className="phone-board-comment-list">
                    {comments.map((comment) => {
                      const ownComment =
                        comment.isMine ||
                        (currentAccountId !== null && comment.authorAccount === currentAccountId);
                      return (
                        <li key={comment.id} className="phone-board-comment-item">
                          <div className="comm-item-meta">
                            <CommunityAuthorMeta
                              accountId={comment.authorAccount}
                              authorName={comment.authorName}
                              authorIsOperator={comment.authorIsOperator}
                              authorLevel={comment.authorLevel}
                              onOpenProfile={(target) =>
                                profilePopover.openProfile(target, {
                                  reportTarget: {
                                    kind: "comment",
                                    id: comment.id,
                                    reason: "부적절한 댓글",
                                  },
                                  onBlocked:
                                    post.authorAccount !== null &&
                                    post.authorAccount === comment.authorAccount
                                      ? onBack
                                      : undefined,
                                })
                              }
                            />
                            <span className="comm-time num">{formatCommunityTime(comment.createdAtMs)}</span>
                            <div className="comm-meta-spacer" />
                            {ownComment ? (
                              <button
                                type="button"
                                className="phone-board-comment-action"
                                onClick={() => void handleDeleteComment(comment.id)}
                              >
                                삭제
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="phone-board-comment-action"
                                onClick={() => void handleReportComment(comment.id)}
                              >
                                신고
                              </button>
                            )}
                          </div>
                          <p className="board-comment-body">
                            {comment.hidden ? (
                              comment.hiddenReason ?? "숨겨진 댓글입니다"
                            ) : (
                              <RichSymbolText text={comment.body} />
                            )}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </div>

      {commentError !== null && (
        <div role="alert" className="phone-board-comment-error">
          {commentError}
        </div>
      )}

      <form
        className="phone-board-comment-bar"
        data-testid="phone-board-comment-bar"
        onSubmit={handleCommentSubmit}
      >
        <input
          type="text"
          className="phone-board-comment-input"
          maxLength={1000}
          value={commentBody}
          disabled={!signedIn}
          aria-label="댓글 입력"
          placeholder={signedIn ? "댓글 남기기" : "로그인 후 댓글을 쓸 수 있습니다"}
          onChange={(event) => {
            setCommentBody(event.target.value);
            if (commentError !== null) setCommentError(null);
          }}
        />
        <button
          type="submit"
          className="phone-board-comment-submit"
          disabled={!signedIn || commentBusy || commentBody.trim() === ""}
        >
          등록
        </button>
      </form>

      <PhoneBottomSheet
        open={moreOpen}
        ariaLabel="글 더 보기"
        title="글 더 보기"
        testId="phone-board-more-sheet"
        onClose={() => setMoreOpen(false)}
      >
        <div className="phone-board-sheet-list">
          <button
            type="button"
            className="phone-board-sheet-item"
            onClick={() => {
              setMoreOpen(false);
              onBack();
            }}
          >
            목록으로
          </button>
          {post && (
            isOwn ? (
              <button
                type="button"
                className="phone-board-sheet-item phone-board-sheet-item-danger"
                onClick={() => {
                  setMoreOpen(false);
                  setConfirmDeleteOpen(true);
                }}
              >
                삭제
              </button>
            ) : (
              <button
                type="button"
                className="phone-board-sheet-item"
                onClick={() => {
                  setMoreOpen(false);
                  void handleReportPost();
                }}
              >
                신고
              </button>
            )
          )}
          {post && isOp && (
            <>
              <button
                type="button"
                className="phone-board-sheet-item"
                disabled={opBusy}
                onClick={() => {
                  setMoreOpen(false);
                  void handleOpPick(!post.editorPick);
                }}
              >
                {post.editorPick ? "운영 추천 해제" : "운영 추천"}
              </button>
              {post.hidden ? (
                <button
                  type="button"
                  className="phone-board-sheet-item"
                  disabled={opBusy}
                  onClick={() => {
                    setMoreOpen(false);
                    void handleOpHide(false);
                  }}
                >
                  숨김 해제
                </button>
              ) : (
                <button
                  type="button"
                  className="phone-board-sheet-item phone-board-sheet-item-danger"
                  disabled={opBusy}
                  onClick={() => {
                    setMoreOpen(false);
                    setHideFormOpen(true);
                  }}
                >
                  숨기기
                </button>
              )}
              {post.folded && (
                <button
                  type="button"
                  className="phone-board-sheet-item"
                  disabled={opBusy}
                  onClick={() => {
                    setMoreOpen(false);
                    void handleOpResolveReports();
                  }}
                >
                  신고 해제
                </button>
              )}
            </>
          )}
        </div>
      </PhoneBottomSheet>

      {confirmDeleteOpen && (
        <ConfirmDialog
          title="게시글을 삭제할까요?"
          confirmLabel="삭제"
          tone="danger"
          busy={deleteBusy}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setConfirmDeleteOpen(false)}
        >
          삭제한 글은 되돌릴 수 없습니다.
        </ConfirmDialog>
      )}

      <AuthorProfilePopover
        target={profilePopover.target}
        surface="phone"
        signedIn={signedIn}
        isOperator={isOp}
        currentAccountId={currentAccountId}
        onClose={profilePopover.closeProfile}
        onReport={profilePopover.handleReport}
        onBlock={profilePopover.handleBlock}
        onSanction={profilePopover.handleSanction}
        onLiftSanction={profilePopover.handleLiftSanction}
      />

      <NicknameDialog
        open={nickDialogOpen}
        onClose={() => {
          pendingComment.current = false;
          setNickDialogOpen(false);
        }}
        onSaved={() => {
          setNickDialogOpen(false);
          if (pendingComment.current) {
            pendingComment.current = false;
            void submitComment();
          }
        }}
      />
    </div>
  );
}
