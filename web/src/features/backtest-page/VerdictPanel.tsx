import type { BacktestCandidates } from "../../api/generated/BacktestCandidates";
import type { NeighborCell } from "./verdict";
import { TableHead } from "../ui/ColHead";

export type CandidatesState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; data: BacktestCandidates }
  | { status: "error"; message: string };

function neighborText(value: number | null): string {
  if (value === null) return "·";
  return `${(value * 100).toFixed(1).replace("-", "−")}%`;
}

export function NeighborGrid({ cells }: { cells: ReadonlyArray<NeighborCell> }) {
  return (
    <div className="bt-neighbor-grid" role="group" aria-label="둘레 검증 구간" data-rows={cells.length > 3 ? "3" : "1"}>
      {cells.map((cell) => (
        <span
          key={`${cell.dx},${cell.dy}`}
          className="bt-neighbor-cell bt-num"
          data-center={cell.isCenter ? "" : undefined}
          data-dir={cell.value === null || cell.value === 0 ? undefined : cell.value > 0 ? "up" : "down"}
          data-empty={cell.value === null ? "" : undefined}
          title={cell.isCenter ? "현재 값" : `(${cell.dx >= 0 ? `+${cell.dx}` : cell.dx}, ${cell.dy >= 0 ? `+${cell.dy}` : cell.dy})`}
        >
          {neighborText(cell.value)}
        </span>
      ))}
    </div>
  );
}

export function CandidatesPanel({ state, onClose }: { state: Exclude<CandidatesState, { status: "idle" }>; onClose: () => void }) {
  return (
    <section className="bt-candidates" aria-label="최근 진입 후보">
      <div className="bt-candidates-head">
        <div className="bt-candidates-title">
          <h3 className="bt-section-title page-part-title">최근 진입 후보</h3>
          <span className="bt-muted">
            {state.status === "ready"
              ? `${state.data.day ?? "기준일 없음"} 기준 · ${state.data.candidates.length.toLocaleString("ko-KR")}종목 · 읽기 전용`
              : "읽기 전용 · 주문을 내지 않습니다"}
          </span>
        </div>
        <button type="button" className="bt-tool" onClick={onClose}>
          닫기
        </button>
      </div>
      {state.status === "loading" && (
        <p className="bt-muted" role="status">
          마지막 봉 진입 후보를 계산하고 있습니다.
        </p>
      )}
      {state.status === "error" && (
        <p className="bt-banner bt-banner-danger" role="alert">
          {state.message}
        </p>
      )}
      {state.status === "ready" &&
        (state.data.candidates.length === 0 ? (
          <p className="bt-muted" role="status">
            {state.data.day ? `${state.data.day} 마지막 봉에서 진입 신호가 뜬 종목이 없습니다.` : "계산할 수 있는 마지막 봉이 없습니다."}
          </p>
        ) : (
          <div className="bt-candidates-scroll">
            <table className="bt-candidates-table" aria-label="최근 진입 후보 목록">
              <TableHead data-surface="page">
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">종목코드</th>
                  <th scope="col">종목명</th>
                  <th scope="col">순위 값</th>
                </tr>
              </TableHead>
              <tbody>
                {state.data.candidates.map((item, index) => (
                  <tr key={item.code} data-code={item.code}>
                    <td className="bt-num">{index + 1}</td>
                    <td className="bt-num">{item.code}</td>
                    <td>{item.name || "—"}</td>
                    <td className="bt-num">{item.rank !== null ? item.rank.toLocaleString("ko-KR", { maximumFractionDigits: 4 }) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  );
}
