import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createOpsSanction,
  deleteOpsSanction,
  fetchCommunityProfile,
  muteAccount,
  reportContent,
  type ReportTargetKind,
  type SanctionDuration,
} from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useCommPanelStore } from "../../stores/commPanel";
import { useSelectionStore } from "../../stores/selection";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { ErrorState, Skeleton } from "../overlay/State";
import { ChatAvatar } from "./ChatAvatar";
import { sanctionAppliedMessage } from "./chatModel";
import { SanctionFormPopover } from "./SanctionFormPopover";
import "./authorProfile.css";

const LEVEL_EXPLANATION = "레벨은 출석과 글쓰기 기록이고 투자 실력이 아닙니다";

const anchorKeys = new WeakMap<HTMLElement, number>();
let nextAnchorKey = 1;

function keyForAnchor(anchor: HTMLElement): number {
  const existing = anchorKeys.get(anchor);
  if (existing !== undefined) return existing;
  const assigned = nextAnchorKey++;
  anchorKeys.set(anchor, assigned);
  return assigned;
}

export interface AuthorProfileTarget {
  readonly accountId: string;
  readonly authorName: string;
  readonly authorIsOperator: boolean;
  readonly level?: number | null;
  readonly anchor: HTMLElement;
  readonly openNonce?: number;
}

export interface AuthorProfileReportTarget {
  readonly kind: ReportTargetKind;
  readonly id: string;
  readonly reason: string;
  readonly onReported?: () => void;
}

interface AuthorProfileSelection {
  readonly target: AuthorProfileTarget;
  readonly reportTarget?: AuthorProfileReportTarget;
  readonly onBlocked?: () => void;
}

export interface AuthorProfilePopoverProps {
  readonly target: AuthorProfileTarget | null;
  readonly surface?: "desktop" | "phone";
  readonly signedIn: boolean;
  readonly isOperator: boolean;
  readonly currentAccountId: string | null;
  readonly onClose: () => void;
  readonly onReport?: () => Promise<void>;
  readonly onCall?: (accountId: string, authorName: string) => void;
  readonly onBlock?: (accountId: string, authorName: string) => Promise<void>;
  readonly onSanction?: (params: {
    readonly accountId: string;
    readonly authorName: string;
    readonly duration: SanctionDuration;
    readonly reason: string;
  }) => Promise<void>;
  readonly onLiftSanction?: (
    sanctionId: string,
    accountId: string,
    authorName: string,
  ) => Promise<void>;
}

interface AuthorProfilePopoverContentProps extends Omit<AuthorProfilePopoverProps, "target"> {
  readonly target: AuthorProfileTarget;
}

function AuthorProfilePopoverContent({
  target,
  surface = "desktop",
  signedIn,
  isOperator,
  currentAccountId,
  onClose,
  onReport,
  onCall,
  onBlock,
  onSanction,
  onLiftSanction,
}: AuthorProfilePopoverContentProps) {
  const anchorRef = useRef<HTMLElement | null>(target.anchor);
  anchorRef.current = target.anchor;
  const [mode, setMode] = useState<"profile" | "sanction">("profile");
  const [actionBusy, setActionBusy] = useState(false);

  const profileQuery = useQuery({
    queryKey: ["community", "profile", target.accountId],
    queryFn: ({ signal }) => fetchCommunityProfile(target.accountId, signal),
    enabled: !target.authorIsOperator,
    staleTime: 30_000,
  });

  if (mode === "sanction" && onSanction) {
    return (
      <SanctionFormPopover
        surface={surface}
        accountId={target.accountId}
        authorName={profileQuery.data?.displayName ?? target.authorName}
        anchor={target.anchor}
        showDeleteMessageOption={false}
        onClose={onClose}
        onSubmit={async ({ accountId, authorName, duration, reason }) => {
          await onSanction({ accountId, authorName, duration, reason });
        }}
      />
    );
  }

  const profile = profileQuery.data;
  const displayName = profile?.displayName ?? target.authorName;
  const isTargetOperator = target.authorIsOperator || profile?.isOperator === true;
  const isMine = currentAccountId !== null && currentAccountId === target.accountId;
  const activeSanction = profile?.activeSanction ?? null;
  const shownLevel = isTargetOperator ? null : (profile?.level ?? target.level ?? null);

  const record = [
    shownLevel === null ? null : `레벨 ${shownLevel}`,
    profile === undefined ? null : `출석 ${profile.attendanceDays ?? 0}일`,
  ].filter((part) => part !== null).join(" · ");

  const runAction = async (action: () => Promise<void>) => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      await action();
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <Popover
      anchor={anchorRef}
      placement="bottom"
      role="dialog"
      aria-label={`${displayName} 활동 기록`}
      className={surface === "phone" ? "ap-pop ap-pop-phone" : "ap-pop"}
      onClose={onClose}
    >
      <PopoverFrame>
        <div className="ap-card" data-testid="author-profile-card">
          {isTargetOperator ? (
            <div className="ap-who">
              <ChatAvatar accountId={target.accountId} isOperator size="post" edge="overlay" />
              <div className="ap-who-text">
                <strong className="ap-name">{displayName}</strong>
                <p className="ap-note">리트레이딩 운영자입니다</p>
              </div>
            </div>
          ) : (
            <>
              <div className="ap-who">
                <ChatAvatar
                  accountId={target.accountId}
                  isOperator={false}
                  level={shownLevel}
                  showLevelPill
                  size="post"
                  edge="overlay"
                />
                <div className="ap-who-text">
                  <strong className="ap-name">{displayName}</strong>
                  {record !== "" && (
                    <p className="ap-note num" title={LEVEL_EXPLANATION} data-hover-tooltip="">{record}</p>
                  )}
                  {surface === "phone" && <p className="ap-note">{LEVEL_EXPLANATION}</p>}
                </div>
              </div>

              {profileQuery.isPending ? (
                <div className="ap-loading">
                  <Skeleton label="활동 기록을 불러오는 중" shape="line" rows={1} />
                </div>
              ) : profileQuery.isError || profile === undefined ? (
                <div className="ap-loading">
                  <ErrorState
                    message="활동 기록을 불러오지 못했습니다"
                    retry={() => void profileQuery.refetch()}
                  />
                </div>
              ) : (
                <>
                  <dl className="ap-nums">
                    <div><dt>글</dt><dd className="num">{profile.postCount ?? 0}</dd></div>
                    <div><dt>댓글</dt><dd className="num">{profile.commentCount ?? 0}</dd></div>
                    <div><dt>운영 추천</dt><dd className="num">{profile.editorPickCount ?? 0}</dd></div>
                  </dl>
                </>
              )}
            </>
          )}
          {signedIn && !isMine && (onCall || (!isTargetOperator && profile !== undefined)) && (
            <div className="ap-act">
              {onCall && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    onClose();
                    onCall(target.accountId, displayName);
                  }}
                >
                  부르기
                </button>
              )}
              {!isTargetOperator && profile !== undefined && (
                <>
                  {isOperator ? (
                    activeSanction !== null && onLiftSanction ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={actionBusy}
                        onClick={() =>
                          void runAction(() =>
                            onLiftSanction(activeSanction.id, target.accountId, displayName),
                          )
                        }
                      >
                        제한 풀기
                      </button>
                    ) : onSanction ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={actionBusy}
                        onClick={() => setMode("sanction")}
                      >
                        활동 제한
                      </button>
                    ) : null
                  ) : (
                    <>
                      {onReport && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={actionBusy}
                          onClick={() => void runAction(onReport)}
                        >
                          신고
                        </button>
                      )}
                      {onBlock && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={actionBusy}
                          onClick={() =>
                            void runAction(() => onBlock(target.accountId, displayName))
                          }
                        >
                          차단
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </PopoverFrame>
    </Popover>
  );
}

export function useAuthorProfilePopover() {
  const queryClient = useQueryClient();
  const addMutedAccount = useCommPanelStore((s) => s.addMutedAccount);
  const showToast = useSelectionStore((s) => s.showToast);
  const openSeq = useRef(0);
  const [selection, setSelection] = useState<AuthorProfileSelection | null>(null);

  const openProfile = (
    target: AuthorProfileTarget,
    options?: {
      readonly reportTarget?: AuthorProfileReportTarget;
      readonly onBlocked?: () => void;
    },
  ) => {
    openSeq.current += 1;
    setSelection({
      target: { ...target, openNonce: openSeq.current },
      reportTarget: options?.reportTarget,
      onBlocked: options?.onBlocked,
    });
  };

  const closeProfile = () => setSelection(null);

  const handleReport = async () => {
    if (selection?.reportTarget === undefined) return;
    const { kind, id, reason, onReported } = selection.reportTarget;
    closeProfile();
    try {
      const res = await reportContent({ targetKind: kind, targetId: id, reason });
      showToast(
        kind === "post" && res.folded
          ? "신고가 접수되어 글이 임시 접혔습니다"
          : "신고가 접수되었습니다",
        { tone: "info" },
      );
      onReported?.();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "신고를 접수하지 못했습니다", {
        tone: "error",
      });
    }
  };

  const handleBlock = async (accountId: string, authorName: string) => {
    const onBlocked = selection?.onBlocked;
    try {
      await muteAccount(accountId);
      addMutedAccount(accountId);
      closeProfile();
      void queryClient.invalidateQueries({ queryKey: ["community"] });
      showToast(`${authorName} 님을 차단했습니다`, { tone: "info" });
      onBlocked?.();
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "차단에 실패했습니다", {
        tone: "error",
      });
    }
  };

  const handleSanction = async (params: {
    readonly accountId: string;
    readonly authorName: string;
    readonly duration: SanctionDuration;
    readonly reason: string;
  }) => {
    try {
      await createOpsSanction({
        accountId: params.accountId,
        duration: params.duration,
        reason: params.reason,
      });
      closeProfile();
      void queryClient.invalidateQueries({ queryKey: ["community", "profile", params.accountId] });
      void queryClient.invalidateQueries({ queryKey: ["community", "chat"] });
      showToast(sanctionAppliedMessage(params.authorName, params.duration), { tone: "info" });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "활동 제한에 실패했습니다", {
        tone: "error",
      });
    }
  };

  const handleLiftSanction = async (
    sanctionId: string,
    accountId: string,
    authorName: string,
  ) => {
    try {
      await deleteOpsSanction(sanctionId);
      closeProfile();
      void queryClient.invalidateQueries({ queryKey: ["community", "profile", accountId] });
      void queryClient.invalidateQueries({ queryKey: ["community", "chat"] });
      showToast(`${authorName} 님의 활동 제한을 풀었습니다`, { tone: "info" });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "활동 제한 해제에 실패했습니다", {
        tone: "error",
      });
    }
  };

  return {
    target: selection?.target ?? null,
    openProfile,
    closeProfile,
    handleReport: selection?.reportTarget !== undefined ? handleReport : undefined,
    handleBlock,
    handleSanction,
    handleLiftSanction,
  };
}

export function AuthorProfilePopover(props: AuthorProfilePopoverProps) {
  if (props.target === null) return null;
  return (
    <AuthorProfilePopoverContent
      key={`${props.target.accountId}:${props.target.authorName}:${keyForAnchor(props.target.anchor)}:${props.target.openNonce ?? 0}`}
      {...props}
      target={props.target}
    />
  );
}
