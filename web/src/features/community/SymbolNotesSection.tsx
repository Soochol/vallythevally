import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  COMMUNITY_DISCLAIMER,
  createComment,
  createPost,
  deleteComment,
  deletePost,
  fetchPostDetail,
  fetchPosts,
  formatCommunityTime,
  formatFullDateTime,
  type ImageItem,
  type PostItem,
  reportContent,
  togglePostVote,
  uploadCommunityImage,
} from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { CameraIcon, CloseIcon, TrashIcon } from "../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Segmented } from "../ui/Segmented";
import { NicknameDialog, useResolvedNickname } from "./NicknameDialog";
import { RichSymbolText } from "./SymbolChip";
import "./community.css";

const NOTE_MAX_LENGTH = 500;
const SYMBOL_NOTES_STALE_MS = 30_000;

type NoteSort = "latest" | "popular";

const SORT_OPTIONS = [
  { value: "latest", label: "최신" },
  { value: "popular", label: "인기" },
] as const;

interface NoteRepliesProps {
  readonly postId: string;
  readonly currentAccountId: string | null;
  readonly onRequireNickname: (action: () => void) => void;
  readonly onCommentCreated: () => void;
}

function NoteReplies({ postId, currentAccountId, onRequireNickname, onCommentCreated }: NoteRepliesProps) {
  const queryClient = useQueryClient();
  const showToast = useSelectionStore((s) => s.showToast);
  const [replyBody, setReplyBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ["community", "post-detail", postId],
    queryFn: ({ signal }) => fetchPostDetail(postId, signal),
    staleTime: 15_000,
  });

  const submitReply = async () => {
    const trimmed = replyBody.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setReplyError(null);
    try {
      await createComment(postId, trimmed);
      setReplyBody("");
      void queryClient.invalidateQueries({ queryKey: ["community", "post-detail", postId] });
      onCommentCreated();
    } catch (err) {
      setReplyError(err instanceof ApiRequestError ? err.message : "답글을 등록하지 못했습니다");
    } finally {
      setSubmitting(false);
    }
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!replyBody.trim()) return;
    onRequireNickname(() => {
      void submitReply();
    });
  };

  const handleDeleteComment = async (commentId: string) => {
    try {
      await deleteComment(commentId);
      void queryClient.invalidateQueries({ queryKey: ["community", "post-detail", postId] });
      onCommentCreated();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "답글을 삭제하지 못했습니다", { tone: "error" });
    }
  };

  const handleReportComment = async (commentId: string) => {
    try {
      await reportContent({ targetKind: "comment", targetId: commentId, reason: "부적절한 내용" });
      showToast("신고가 접수되었습니다", { tone: "info" });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "신고를 접수하지 못했습니다", { tone: "error" });
    }
  };

  return (
    <div className="comm-replies">
      {detailQuery.isPending ? (
        <Skeleton label="답글을 불러오는 중" rows={2} shape="line" />
      ) : detailQuery.isError ? (
        <p className="comm-field-error">답글을 불러오지 못했습니다</p>
      ) : (
        <>
          {detailQuery.data.comments.length === 0 ? (
            <p className="comm-replies-empty">아직 답글이 없습니다</p>
          ) : (
            <ul className="comm-reply-list">
              {detailQuery.data.comments.map((comment) => {
                const isOwn = comment.isMine || (currentAccountId !== null && comment.authorAccount === currentAccountId);
                return (
                  <li key={comment.id} className="comm-reply-item">
                    <div className="comm-item-meta">
                      <span className="comm-author">{comment.authorName}</span>
                      {comment.authorIsOperator && <span className="comm-op-badge">운영</span>}
                      <span className="comm-time num">{formatCommunityTime(comment.createdAtMs)}</span>
                      <div className="comm-meta-spacer" />
                      {isOwn ? (
                        <button
                          type="button"
                          className="comm-inline-action"
                          onClick={() => void handleDeleteComment(comment.id)}
                        >
                          삭제
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="comm-inline-action"
                          onClick={() => void handleReportComment(comment.id)}
                        >
                          신고
                        </button>
                      )}
                    </div>
                    <p className="comm-reply-body">
                      {comment.hidden ? (comment.hiddenReason ?? "숨겨진 답글입니다") : <RichSymbolText text={comment.body} />}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
          <form className="comm-reply-form" onSubmit={handleFormSubmit}>
            <input
              type="text"
              className="ui-field comm-reply-input"
              maxLength={1000}
              value={replyBody}
              placeholder="답글 쓰기"
              aria-label="답글 내용"
              onChange={(event) => setReplyBody(event.target.value)}
            />
            <button type="submit" className="btn btn-sm" disabled={submitting || replyBody.trim() === ""}>
              등록
            </button>
          </form>
          {replyError !== null && <p role="alert" className="comm-field-error">{replyError}</p>}
        </>
      )}
    </div>
  );
}

interface NoteCardProps {
  readonly post: PostItem;
  readonly currentAccountId: string | null;
  readonly onRequireNickname: (action: () => void) => void;
  readonly onRefresh: () => void;
  readonly selected?: boolean;
  readonly onSelect?: (post: PostItem) => void;
  readonly inlineReplies?: boolean;
}

function NoteCard({
  post,
  currentAccountId,
  onRequireNickname,
  onRefresh,
  selected = false,
  onSelect,
  inlineReplies = true,
}: NoteCardProps) {
  const showToast = useSelectionStore((s) => s.showToast);
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [voted, setVoted] = useState(post.voted);
  const [voteCount, setVoteCount] = useState(post.voteCount);
  const [voting, setVoting] = useState(false);

  useEffect(() => {
    setVoted(post.voted);
    setVoteCount(post.voteCount);
  }, [post.voted, post.voteCount]);

  const isOwn = post.isMine || (currentAccountId !== null && post.authorAccount === currentAccountId);

  const handleVote = async () => {
    if (voting) return;
    setVoting(true);
    try {
      const res = await togglePostVote(post.id);
      setVoted(res.voted);
      setVoteCount(res.voteCount);
      onRefresh();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "추천을 처리하지 못했습니다", { tone: "error" });
    } finally {
      setVoting(false);
    }
  };

  const handleReport = async () => {
    try {
      const res = await reportContent({ targetKind: "post", targetId: post.id, reason: "부적절한 내용" });
      showToast(res.folded ? "신고가 접수되어 글이 임시 접혔습니다" : "신고가 접수되었습니다", { tone: "info" });
      onRefresh();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "신고를 접수하지 못했습니다", { tone: "error" });
    }
  };

  const handleDelete = async () => {
    try {
      await deletePost(post.id);
      showToast("글을 삭제했습니다", { tone: "info" });
      onRefresh();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "글을 삭제하지 못했습니다", { tone: "error" });
    }
  };

  return (
    <article
      className={onSelect ? "comm-note-card comm-note-card-selectable" : "comm-note-card"}
      data-post-id={post.id}
      data-selected={selected ? "true" : undefined}
      onClick={
        onSelect
          ? (event) => {
              if (event.target instanceof Element && event.target.closest("button, a, input, textarea")) return;
              onSelect(post);
            }
          : undefined
      }
    >
      <div className="comm-item-meta">
        <span className="comm-author">{post.authorName}</span>
        {post.authorIsOperator && <span className="comm-op-badge">운영</span>}
        <span className="comm-time num">{formatCommunityTime(post.createdAtMs)}</span>
      </div>
      {post.folded ? (
        <p className="comm-folded-notice">신고 접수로 임시 접힌 글입니다</p>
      ) : (
        <>
          <p className="comm-note-body">
            <RichSymbolText text={post.body} />
          </p>
          {post.images.length > 0 && (
            <div className="comm-note-images">
              {post.images.map((img) => (
                <img
                  key={img.id}
                  src={img.url}
                  alt="첨부 이미지"
                  className="comm-note-image"
                  loading="lazy"
                />
              ))}
            </div>
          )}
        </>
      )}
      <div className="comm-note-actions">
        <button
          type="button"
          className="comm-action-btn"
          aria-pressed={voted}
          disabled={voting}
          onClick={() => void handleVote()}
        >
          추천 <span className="num">{voteCount}</span>
        </button>
        <button
          type="button"
          className="comm-action-btn"
          aria-expanded={inlineReplies ? repliesOpen : undefined}
          aria-pressed={!inlineReplies ? selected : undefined}
          onClick={() => {
            if (inlineReplies) {
              setRepliesOpen((prev) => !prev);
            } else {
              onSelect?.(post);
            }
          }}
        >
          답글 <span className="num">{post.commentCount}</span>
        </button>
        <div className="comm-meta-spacer" />
        {isOwn ? (
          <button
            type="button"
            className="comm-inline-action"
            aria-label="글 삭제"
            onClick={() => void handleDelete()}
          >
            <TrashIcon size={12} />
            <span>삭제</span>
          </button>
        ) : (
          <button type="button" className="comm-inline-action" onClick={() => void handleReport()}>
            신고
          </button>
        )}
      </div>
      {inlineReplies && repliesOpen && (
        <NoteReplies
          postId={post.id}
          currentAccountId={currentAccountId}
          onRequireNickname={onRequireNickname}
          onCommentCreated={onRefresh}
        />
      )}
    </article>
  );
}

export interface SymbolNoteDetailPaneProps {
  readonly post: PostItem | null;
  readonly symbol: string;
  readonly onDeleted?: () => void;
}

export function SymbolNoteDetailPane({ post, symbol, onDeleted }: SymbolNoteDetailPaneProps) {
  const queryClient = useQueryClient();
  const account = useAccountStore((s) => s.status);
  const signedIn = account?.state === "signed_in";
  const currentAccountId = account?.state === "signed_in" ? account.accountId : null;
  const nickname = useResolvedNickname();
  const showToast = useSelectionStore((s) => s.showToast);

  const [voted, setVoted] = useState(post?.voted ?? false);
  const [voteCount, setVoteCount] = useState(post?.voteCount ?? 0);
  const [voting, setVoting] = useState(false);
  const [nickDialogOpen, setNickDialogOpen] = useState(false);
  const pendingAction = useRef<(() => void) | null>(null);

  useEffect(() => {
    setVoted(post?.voted ?? false);
    setVoteCount(post?.voteCount ?? 0);
  }, [post?.id, post?.voted, post?.voteCount]);

  if (post === null) {
    return <EmptyState title="종목 글을 선택하면 본문과 답글이 표시됩니다" />;
  }

  const isOwn = post.isMine || (currentAccountId !== null && post.authorAccount === currentAccountId);

  const refreshNotes = () => {
    void queryClient.invalidateQueries({ queryKey: ["community", "symbol-notes", symbol] });
  };

  const requireNickname = (action: () => void) => {
    if (!signedIn) {
      showToast("로그인이 필요합니다", { tone: "error" });
      return;
    }
    if (nickname === null) {
      pendingAction.current = action;
      setNickDialogOpen(true);
      return;
    }
    action();
  };

  const handleVote = async () => {
    if (voting) return;
    setVoting(true);
    try {
      const res = await togglePostVote(post.id);
      setVoted(res.voted);
      setVoteCount(res.voteCount);
      refreshNotes();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "추천을 처리하지 못했습니다", { tone: "error" });
    } finally {
      setVoting(false);
    }
  };

  const handleDelete = async () => {
    try {
      await deletePost(post.id);
      showToast("글을 삭제했습니다", { tone: "info" });
      refreshNotes();
      onDeleted?.();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "글을 삭제하지 못했습니다", { tone: "error" });
    }
  };

  const handleReport = async () => {
    try {
      const res = await reportContent({ targetKind: "post", targetId: post.id, reason: "부적절한 내용" });
      showToast(res.folded ? "신고가 접수되어 글이 임시 접혔습니다" : "신고가 접수되었습니다", { tone: "info" });
      refreshNotes();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "신고를 접수하지 못했습니다", { tone: "error" });
    }
  };

  return (
    <div className="comm-note-detail" data-note-detail-id={post.id}>
      <article className="comm-note-detail-card">
        <div className="comm-item-meta">
          <span className="comm-author">{post.authorName}</span>
          {post.authorIsOperator && <span className="comm-op-badge">운영</span>}
          <time className="comm-time num">{formatFullDateTime(post.createdAtMs)}</time>
        </div>
        {post.folded ? (
          <p className="comm-folded-notice">신고 접수로 임시 접힌 글입니다</p>
        ) : (
          <>
            <p className="comm-note-body">
              <RichSymbolText text={post.body} />
            </p>
            {post.images.length > 0 && (
              <div className="comm-note-images">
                {post.images.map((img) => (
                  <img key={img.id} src={img.url} alt="첨부 이미지" className="comm-note-image" />
                ))}
              </div>
            )}
          </>
        )}
        <div className="comm-note-actions">
          <button
            type="button"
            className="comm-action-btn"
            aria-pressed={voted}
            disabled={voting}
            onClick={() => void handleVote()}
          >
            추천 <span className="num">{voteCount}</span>
          </button>
          <div className="comm-meta-spacer" />
          {isOwn ? (
            <button
              type="button"
              className="comm-inline-action"
              aria-label="글 삭제"
              onClick={() => void handleDelete()}
            >
              <TrashIcon size={12} />
              <span>삭제</span>
            </button>
          ) : (
            <button type="button" className="comm-inline-action" onClick={() => void handleReport()}>
              신고
            </button>
          )}
        </div>
        <NoteReplies
          key={post.id}
          postId={post.id}
          currentAccountId={currentAccountId}
          onRequireNickname={requireNickname}
          onCommentCreated={refreshNotes}
        />
      </article>

      <NicknameDialog
        open={nickDialogOpen}
        onClose={() => {
          pendingAction.current = null;
          setNickDialogOpen(false);
        }}
        onSaved={() => {
          setNickDialogOpen(false);
          const next = pendingAction.current;
          pendingAction.current = null;
          next?.();
        }}
      />
    </div>
  );
}

export interface SymbolNotesSectionProps {
  readonly symbol: string;
  readonly showSort?: boolean;
  readonly className?: string;
  readonly selectedPostId?: string | null;
  readonly onSelectPost?: (post: PostItem) => void;
  readonly inlineReplies?: boolean;
  readonly onPostsLoaded?: (posts: readonly PostItem[]) => void;
}

export function SymbolNotesSection({
  symbol,
  showSort = true,
  className = "",
  selectedPostId = null,
  onSelectPost,
  inlineReplies = true,
  onPostsLoaded,
}: SymbolNotesSectionProps) {
  const queryClient = useQueryClient();
  const account = useAccountStore((s) => s.status);
  const signedIn = account?.state === "signed_in";
  const currentAccountId = account?.state === "signed_in" ? account.accountId : null;
  const nickname = useResolvedNickname();

  const [sort, setSort] = useState<NoteSort>("latest");
  const [body, setBody] = useState("");
  const [image, setImage] = useState<ImageItem | null>(null);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nickDialogOpen, setNickDialogOpen] = useState(false);
  const pendingAction = useRef<(() => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const queryKey = ["community", "symbol-notes", symbol, sort] as const;

  const notesQuery = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      fetchPosts(
        {
          kind: "symbol_note",
          symbol,
          feed: sort === "popular" ? "popular" : "latest",
          limit: 30,
        },
        signal,
      ),
    enabled: symbol !== "",
    staleTime: SYMBOL_NOTES_STALE_MS,
  });

  useEffect(() => {
    if (notesQuery.data) {
      onPostsLoaded?.(notesQuery.data.posts);
    }
  }, [notesQuery.data, onPostsLoaded]);

  const requireNickname = (action: () => void) => {
    if (!signedIn) {
      setError("로그인이 필요합니다");
      return;
    }
    if (nickname === null) {
      pendingAction.current = action;
      setNickDialogOpen(true);
      return;
    }
    action();
  };

  const handleImagePick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const uploaded = await uploadCommunityImage(file);
      setImage(uploaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : "이미지를 올리지 못했습니다");
    } finally {
      setUploading(false);
    }
  };

  const submitNote = async () => {
    const trimmed = body.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await createPost({
        kind: "symbol_note",
        body: trimmed,
        symbols: [symbol],
        imageIds: image ? [image.id] : [],
      });
      setBody("");
      setImage(null);
      void queryClient.invalidateQueries({ queryKey: ["community", "symbol-notes", symbol] });
      onSelectPost?.(created.post);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "종목 글을 등록하지 못했습니다");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!body.trim()) return;
    requireNickname(() => {
      void submitNote();
    });
  };

  const refreshNotes = () => {
    void queryClient.invalidateQueries({ queryKey: ["community", "symbol-notes", symbol] });
  };

  return (
    <div className={className ? `comm-notes-section ${className}` : "comm-notes-section"}>
      {showSort && (
        <div className="comm-notes-toolbar">
          <Segmented
            label="종목 글 정렬"
            variant="plain"
            size="xs"
            options={SORT_OPTIONS}
            value={sort}
            onChange={(next) => setSort(next)}
          />
          <Link to={`/board?symbol=${encodeURIComponent(symbol)}`} className="comm-board-link">
            이 종목 분석 글 보기
          </Link>
        </div>
      )}

      <form className="comm-composer" onSubmit={handleSubmit}>
        <textarea
          className="ui-field comm-composer-input"
          rows={3}
          maxLength={NOTE_MAX_LENGTH}
          value={body}
          placeholder={signedIn ? "이 종목에 대한 의견을 남겨 보세요 (최대 500자)" : "로그인 후 종목 글을 쓸 수 있습니다"}
          aria-label="종목 글 내용"
          disabled={!signedIn}
          onChange={(event) => {
            setBody(event.target.value);
            if (error !== null) setError(null);
          }}
        />
        {image !== null && (
          <div className="comm-upload-preview">
            <img src={image.url} alt="업로드 미리보기" className="comm-upload-thumb" />
            <button
              type="button"
              className="icon-btn"
              aria-label="이미지 제거"
              onClick={() => setImage(null)}
            >
              <CloseIcon size={12} />
            </button>
          </div>
        )}
        <div className="comm-composer-bar">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            onChange={(event) => void handleImagePick(event)}
          />
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={!signedIn || uploading || image !== null}
            onClick={() => fileInputRef.current?.click()}
          >
            <CameraIcon size={14} />
            <span>{uploading ? "올리는 중" : "사진"}</span>
          </button>
          <span className="comm-char-count num">
            {body.length}/{NOTE_MAX_LENGTH}
          </span>
          <div className="comm-meta-spacer" />
          <button type="submit" className="btn-primary btn-sm" disabled={!signedIn || submitting || body.trim() === ""}>
            등록
          </button>
        </div>
        {error !== null && <p role="alert" className="comm-field-error">{error}</p>}
      </form>

      <div className="comm-notes-list">
        {notesQuery.isPending ? (
          <Skeleton label="종목 글을 불러오는 중" shape="card" rows={3} />
        ) : notesQuery.isError ? (
          <ErrorState message="종목 글을 불러오지 못했습니다" retry={() => void notesQuery.refetch()} />
        ) : notesQuery.data.posts.length === 0 ? (
          <EmptyState title="아직 이 종목에 올라온 글이 없습니다" />
        ) : (
          notesQuery.data.posts.map((post) => (
            <NoteCard
              key={post.id}
              post={post}
              currentAccountId={currentAccountId}
              onRequireNickname={requireNickname}
              onRefresh={refreshNotes}
              selected={selectedPostId === post.id}
              onSelect={onSelectPost}
              inlineReplies={inlineReplies}
            />
          ))
        )}
      </div>

      <div className="comm-notes-footer">
        <p className="comm-disclaimer">{COMMUNITY_DISCLAIMER}</p>
        {!showSort && (
          <Link to={`/board?symbol=${encodeURIComponent(symbol)}`} className="comm-board-link">
            이 종목 분석 글 보기
          </Link>
        )}
      </div>

      <NicknameDialog
        open={nickDialogOpen}
        onClose={() => {
          pendingAction.current = null;
          setNickDialogOpen(false);
        }}
        onSaved={() => {
          setNickDialogOpen(false);
          const next = pendingAction.current;
          pendingAction.current = null;
          next?.();
        }}
      />
    </div>
  );
}
