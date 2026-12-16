import "./screen-tab.css";

export function CoachReplaySection({ onReplay }: { onReplay: () => void }) {
  return (
    <section aria-label="화면 안내" className="sys-screen-row">
      <div className="sys-screen-row-text">
        <h3>화면 안내</h3>
        <p>기능과 레이아웃 틀·관심종목 묶음·키 연결 위치를 다시 둘러봅니다</p>
      </div>
      <button type="button" className="btn btn-sm" aria-label="화면 안내 다시 보기" onClick={onReplay}>
        다시 보기
      </button>
    </section>
  );
}
