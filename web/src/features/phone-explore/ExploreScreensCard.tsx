import { useQueryClient } from "@tanstack/react-query";
import { useScreens } from "../../api/screener";
import { runOf, shownResult, useScreenerStore } from "../../stores/screener";
import { ChevronRightIcon } from "../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../phone-ui";
import { screenEditingFor } from "../screener/useScreenEditing";

export interface ExploreScreensCardProps {
  readonly onOpenScreener: () => void;
}

export function ExploreScreensCard({ onOpenScreener }: ExploreScreensCardProps) {
  const queryClient = useQueryClient();
  const screensQuery = useScreens();
  const runs = useScreenerStore((state) => state.runs);
  const screens = screensQuery.data?.screens ?? [];

  const openScreen = (screenId: string) => {
    screenEditingFor(queryClient, null).choose(screenId);
    onOpenScreener();
  };

  return (
    <section aria-label="내 조건식" className="phone-explore-card">
      <div className="phone-explore-card-head">
        <h2 className="phone-explore-card-title">내 조건식</h2>
        <span className="phone-explore-card-meta">
          {screens.length > 0 ? `${screens.length.toLocaleString("ko-KR")}개` : ""}
        </span>
        <button
          type="button"
          className="phone-explore-card-action"
          onClick={onOpenScreener}
        >
          스크리너 열기
        </button>
      </div>

      {screensQuery.isPending ? (
        <Skeleton shape="row" rows={3} />
      ) : screensQuery.isError ? (
        <ErrorState message="조건식을 불러오지 못했습니다" retry={() => void screensQuery.refetch()} />
      ) : screens.length === 0 ? (
        <EmptyState
          kind="none"
          title="저장한 조건식이 없습니다"
          action="조건식 만들기"
          onAction={onOpenScreener}
        />
      ) : (
        <div className="phone-explore-screens" role="list" aria-label="내 조건식 목록">
          {screens.map((screen) => {
            const run = runOf(runs, screen);
            const result = shownResult(run);
            return (
              <div key={screen.id} role="listitem" className="phone-explore-screen-item">
                <button
                  type="button"
                  className="phone-explore-screen-row"
                  onClick={() => openScreen(screen.id)}
                >
                  <span className="phone-explore-screen-name">{screen.name}</span>
                  {result !== null && (
                    <span className="phone-explore-screen-count num">
                      {result.rows.length.toLocaleString("ko-KR")}
                    </span>
                  )}
                  <span className="phone-explore-screen-chevron" aria-hidden="true">
                    <ChevronRightIcon size={14} />
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
