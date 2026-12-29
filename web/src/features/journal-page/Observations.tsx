import { appendToMemo } from "./review";

export function Observations({ lines, memo, onMemo }: { lines: readonly string[]; memo: string; onMemo(memo: string): void }) {
  if (lines.length === 0) return null;
  return (
    <section className="jrn-observations" aria-label="눈에 띄는 점">
      <h3><span className="page-part-title">눈에 띄는 점</span></h3>
      <ul>
        {lines.map((line) => {
          const added = memo.includes(line);
          return (
            <li key={line}>
              <span>{line}</span>
              <button type="button" className="jrn-icon-btn" aria-label={added ? "메모에 넣었습니다" : "메모에 넣기"} title={added ? "메모에 넣었습니다" : "메모에 넣기"} data-hover-tooltip="" disabled={added} onClick={() => onMemo(appendToMemo(memo, line))}>
                {added ? "✓" : "+"}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
