import { useEffect, useRef, useState } from "react";
import { MAX_THEME_NAME_CHARS } from "../../lib/heatmapThemes";
import { useWatchlistStore } from "../../stores/watchlist";
import { EmptyState } from "../overlay/State";

interface FirstUseEmptyProps {
  onCreate(name: string): { ok: true; id: string } | { ok: false; problem: string };
  onImport(listId: string): string[];
}

export function FirstUseEmpty({ onCreate, onImport }: FirstUseEmptyProps) {
  const lists = useWatchlistStore((state) => state.lists);
  const [mode, setMode] = useState<"idle" | "import" | "create">("idle");
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (mode === "create") nameInput.current?.focus();
  }, [mode]);

  return (
    <EmptyState title="테마가 없습니다">
      <p className="hm-empty-hint">히트맵은 내가 고른 종목 묶음인 테마마다 목록과 지도를 보여 줍니다. 관심종목 그룹을 그대로 테마로 가져오거나, 빈 테마를 만들어 종목을 넣어 보세요.</p>
      <div className="hm-empty-actions">
        <button
          type="button"
          className="btn-primary"
          aria-expanded={mode === "import"}
          onClick={() => {
            setMode((current) => (current === "import" ? "idle" : "import"));
            setProblem(null);
            setNotices([]);
          }}
        >
          관심종목 그룹에서 가져오기
        </button>
        <button
          type="button"
          className="btn"
          aria-expanded={mode === "create"}
          onClick={() => {
            setMode("create");
            setProblem(null);
            setNotices([]);
            nameInput.current?.focus();
          }}
        >
          테마 직접 만들기
        </button>
      </div>
      {mode === "import" && (
        <div className="hm-empty-panel" role="group" aria-label="관심종목 그룹에서 가져오기">
          {lists.map((list) => (
            <button key={list.id} type="button" className="btn btn-sm" onClick={() => setNotices(onImport(list.id))}>
              {list.name} · 그룹 {list.groups.length}개
            </button>
          ))}
        </div>
      )}
      {mode === "create" && (
        <form
          className="hm-empty-panel"
          onSubmit={(event) => {
            event.preventDefault();
            const result = onCreate(name);
            if (result.ok) {
              setName("");
              setProblem(null);
            } else {
              setProblem(result.problem);
            }
          }}
        >
          <input
            ref={nameInput}
            className="ui-field hm-empty-input"
            aria-label="새 테마 이름"
            placeholder={`새 테마 이름 (${MAX_THEME_NAME_CHARS}자까지)`}
            value={name}
            autoComplete="off"
            onChange={(event) => {
              setName(event.target.value);
              setProblem(null);
            }}
          />
          <button type="submit" className="btn-primary btn-sm">테마 추가</button>
        </form>
      )}
      {problem && <p className="hm-add-pop-error" role="alert">{problem}</p>}
      {notices.length > 0 && (
        <ul className="hm-add-pop-notices" role="status" aria-label="가져오기 결과">
          {notices.map((notice) => <li key={notice}>{notice}</li>)}
        </ul>
      )}
      <p className="hm-empty-hint">가져와도 관심종목은 그대로 남습니다.</p>
    </EmptyState>
  );
}
