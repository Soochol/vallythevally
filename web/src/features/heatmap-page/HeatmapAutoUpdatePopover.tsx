import { type RefObject, useId } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import {
  formatAutoUpdateDateTime,
  type AutoUpdateSkippedEntry,
  type AutoUpdateSummary,
} from "../../lib/heatmapAutoUpdate";
import { formatCatalogUpdatedDate } from "../../lib/heatmapCatalog";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import type { AutoUpdateController, AutoUpdatePanel } from "./useHeatmapAutoUpdate";

interface Props {
  readonly desktop: boolean;
  readonly controller: AutoUpdateController;
  readonly names: ReadonlyMap<SymbolCode, string>;
  readonly switchAnchor?: RefObject<HTMLElement | null>;
  readonly statusAnchor?: RefObject<HTMLElement | null>;
}

function skipReasonText(kind: AutoUpdateSkippedEntry["kind"]): string {
  if (kind === "missing_mine") return "내가 지우거나 이름을 바꾼 테마라 넣지 않았습니다";
  if (kind === "theme_limit") return "테마 100개 상한을 넘어 넣지 않았습니다";
  return "테마당 60종목 상한을 넘어 넣지 않았습니다";
}

function additionPhrase(summary: AutoUpdateSummary): string {
  const parts: string[] = [];
  if (summary.freshThemeCount > 0) parts.push(`새 테마 ${summary.freshThemeCount}개`);
  if (summary.addedSymbolCount > 0) parts.push(`종목 ${summary.addedSymbolCount}개`);
  return parts.join(", ");
}

function removalPhrase(summary: AutoUpdateSummary): string {
  const parts: string[] = [];
  if (summary.removedThemeCount > 0) parts.push(`테마 ${summary.removedThemeCount}개 삭제`);
  if (summary.removedSymbolCount > 0) parts.push(`종목 ${summary.removedSymbolCount}개 제외`);
  return parts.join(", ");
}

function SummaryDetails({
  summary,
  names,
}: {
  readonly summary: AutoUpdateSummary;
  readonly names: ReadonlyMap<SymbolCode, string>;
}) {
  const stockName = (code: SymbolCode) => names.get(code) ?? code;

  return (
    <>
      {summary.entries.map((entry) => (
        <div key={entry.theme} className="hm-auto-group" role="group" aria-label={entry.theme}>
          <div className="hm-auto-group-title">
            <span>{entry.theme}</span>
            {entry.fresh && <em className="hm-auto-fresh">새 테마</em>}
            {entry.removedTheme && <em className="hm-auto-removed-tag">테마 삭제</em>}
          </div>
          {entry.added.map((group, index) => (
            <div key={`${entry.theme}-add-${index}`} className="hm-auto-item">
              <div className="hm-auto-stocks">{group.symbols.map(stockName).join(", ")}</div>
              {(group.reason !== undefined || group.source !== undefined) && (
                <div className="hm-auto-why">
                  {group.reason !== undefined && <span>{group.reason}</span>}
                  {group.source !== undefined && (
                    <a
                      className="hm-auto-src"
                      href={group.source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {group.source.name}
                    </a>
                  )}
                </div>
              )}
            </div>
          ))}
          {!entry.removedTheme && entry.removed.length > 0 && (
            <div className="hm-auto-item">
              <div className="hm-auto-removed-line">제외: {entry.removed.map(stockName).join(", ")}</div>
            </div>
          )}
        </div>
      ))}
      {summary.skipped.length > 0 && (
        <div className="hm-auto-group" role="group" aria-label="건너뜀">
          <div className="hm-auto-group-title">건너뜀</div>
          {summary.skipped.map((item, index) => (
            <div key={`${item.theme}-${item.kind}-${index}`} className="hm-auto-item">
              <div className="hm-auto-stocks">
                {item.theme}
                {item.symbols && item.symbols.length > 0
                  ? ` · ${item.symbols.map(stockName).join(", ")}`
                  : ""}
              </div>
              <div className="hm-auto-why">
                <span>{skipReasonText(item.kind)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function panelAside(panel: Exclude<AutoUpdatePanel, { kind: "closed" }>): string {
  if (panel.kind === "first") return formatCatalogUpdatedDate(panel.catalog.updatedAtMs);
  if (panel.kind === "none") return formatCatalogUpdatedDate(panel.updatedAtMs);
  if (panel.kind === "fail") {
    const date = panel.lastCheckedAtMs ? formatCatalogUpdatedDate(panel.lastCheckedAtMs) : "";
    return date ? `마지막 확인 ${date}` : "";
  }
  return formatAutoUpdateDateTime(panel.record.summary.updatedAtMs) || formatCatalogUpdatedDate(panel.record.summary.updatedAtMs);
}

function DoneLead({ summary }: { readonly summary: AutoUpdateSummary }) {
  const added = additionPhrase(summary);
  const removed = removalPhrase(summary);
  if (summary.alreadyReflected) {
    const detail = [added, removed].filter(Boolean).join(" · ");
    return (
      <p className="hm-auto-lead">
        이미 내 히트맵에 반영되어 있습니다.{detail ? ` (${detail})` : ""}
      </p>
    );
  }
  if (added && removed) {
    return (
      <p className="hm-auto-lead">
        <strong>{added}</strong>를 가져오고 {removed}했습니다.
      </p>
    );
  }
  if (added) {
    return (
      <p className="hm-auto-lead">
        <strong>{added}</strong>를 가져왔습니다.
      </p>
    );
  }
  if (removed) {
    return (
      <p className="hm-auto-lead">
        <strong>{removed}</strong>했습니다.
      </p>
    );
  }
  return <p className="hm-auto-lead">내 히트맵에 반영할 항목이 없어 건너뛰었습니다.</p>;
}

function toastMessage(summary: AutoUpdateSummary): string {
  if (summary.addedSymbolCount > 0) return `추천 테마에서 ${summary.addedSymbolCount}종목을 가져왔습니다`;
  return "추천 테마가 업데이트되었습니다";
}

export function HeatmapAutoUpdatePopover({
  desktop,
  controller,
  names,
  switchAnchor,
  statusAnchor,
}: Props) {
  const titleId = useId();
  const { panel, busy, mobileToast } = controller;

  const toastNode = !desktop && mobileToast !== null ? (
    <div className="hm-auto-toast" role="status">
      <span className="hm-auto-toast-text">{toastMessage(mobileToast.summary)}</span>
      <button type="button" className="btn btn-sm hm-auto-toast-btn" onClick={controller.onOpenMobileToast}>
        보기
      </button>
    </div>
  ) : null;

  if (panel.kind === "closed") return toastNode;

  const aside = panelAside(panel);

  let body: React.ReactNode;
  let footer: React.ReactNode = undefined;

  if (panel.kind === "first") {
    const added = additionPhrase(panel.preview);
    body = (
      <>
        {added ? (
          <p className="hm-auto-lead">
            지금 내 히트맵과 비교하면 <strong>{added}</strong>가 더 있습니다. 가져와도 내 테마와 종목은 지워지지 않습니다.
          </p>
        ) : (
          <p className="hm-auto-lead">
            지금 내 히트맵은 추천 테마와 같습니다. 켜 두면 다음 업데이트부터 바뀐 부분만 가져옵니다.
          </p>
        )}
        <SummaryDetails summary={panel.preview} names={names} />
      </>
    );
    footer = (
      <>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={controller.onEnableLater}>
          다음 업데이트부터
        </button>
        <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={controller.onTakeAndEnable}>
          가져오고 켜기
        </button>
      </>
    );
  } else if (panel.kind === "none") {
    body = <p className="hm-auto-lead">추천 테마와 같습니다. 새로 가져올 것이 없습니다.</p>;
  } else if (panel.kind === "fail") {
    body = (
      <p className="hm-auto-lead">
        추천 테마를 확인하지 못했습니다. 내 히트맵은 그대로입니다. 5분 뒤에 다시 확인합니다.
      </p>
    );
    footer = (
      <>
        <span className="hm-auto-foot-hint" />
        <button type="button" className="btn btn-sm" disabled={busy} onClick={controller.onRetry}>
          지금 다시 확인
        </button>
      </>
    );
  } else if (panel.record.undone) {
    body = (
      <p className="hm-auto-lead">
        이번 업데이트를 되돌렸습니다. 자동 업데이트는 켜져 있어 다음 업데이트부터 다시 가져옵니다.
      </p>
    );
    footer = panel.record.redoSource ? (
      <>
        <span className="hm-auto-foot-hint" />
        <button type="button" className="btn btn-sm" disabled={busy} onClick={controller.onRedo}>
          다시 가져오기
        </button>
      </>
    ) : undefined;
  } else {
    body = (
      <>
        <DoneLead summary={panel.record.summary} />
        <SummaryDetails summary={panel.record.summary} names={names} />
      </>
    );
    footer = panel.record.summary.documentChanged ? (
      <>
        <span className="hm-auto-foot-hint">이번 업데이트만 되돌릴 수 있습니다</span>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={controller.onUndo}>
          되돌리기
        </button>
      </>
    ) : undefined;
  }

  if (desktop) {
    const anchor = panel.kind === "first"
      ? switchAnchor
      : statusAnchor?.current
        ? statusAnchor
        : switchAnchor;
    return (
      <Popover
        key={panel.kind}
        anchor={anchor}
        role="dialog"
        aria-label="추천 테마 업데이트"
        onClose={controller.onClosePanel}
        className="hm-auto-pop"
      >
        <PopoverFrame
          head={{
            title: "추천 테마 업데이트",
            aside: aside || undefined,
            onClose: controller.onClosePanel,
          }}
          footer={footer}
        >
          {body}
        </PopoverFrame>
      </Popover>
    );
  }

  return (
    <>
      {toastNode}
      <DialogFrame
        labelledBy={titleId}
        width="w-[420px] max-w-full"
        panelClassName="hm-auto-sheet"
        onClose={controller.onClosePanel}
      >
        <div className="ui-dialog-head">
          <div className="hm-auto-sheet-title">
            <h2 id={titleId}>추천 테마 업데이트</h2>
            {aside && <span className="hm-auto-sheet-aside">{aside}</span>}
          </div>
          <button type="button" className="icon-btn hm-sheet-close" aria-label="닫기" onClick={controller.onClosePanel}>
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="hm-auto-sheet-body">{body}</div>
        {footer !== undefined && <div className="ui-dialog-foot hm-auto-sheet-foot">{footer}</div>}
      </DialogFrame>
    </>
  );
}
