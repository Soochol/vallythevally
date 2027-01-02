import { dayShortLabel } from "./journalEngine";

interface Props {
  readonly nearest: string | null;
  readonly year: string;
  readonly demoOffered: boolean;
  readonly onNearest: (day: string) => void;
  readonly onDemo: () => void;
}

export function NoTradesState({ nearest, year, demoOffered, onNearest, onDemo }: Props) {
  return (
    <div className="jrn-detail-empty" data-testid="journal-empty-state">
      <p>이 기간에는 매매가 없습니다</p>
      {nearest !== null ? (
        <button type="button" className="jrn-route-btn" data-testid="journal-nearest-trade" onClick={() => onNearest(nearest)}>
          {`${nearest.startsWith(year) ? dayShortLabel(nearest) : nearest.replaceAll("-", ".")} 매매 보기`}
        </button>
      ) : demoOffered && (
        <button type="button" className="jrn-route-btn jrn-route-primary" data-testid="journal-enable-demo" onClick={onDemo}>예시로 보기</button>
      )}
    </div>
  );
}
