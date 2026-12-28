import { useQuery } from "@tanstack/react-query";
import { screensQuery } from "../../../api/screener";
import { useOpenInBacktest } from "./incoming";
import { screenName } from "./origin";

export function ScreenPicker({ onOpened }: { onOpened: () => void }) {
  const { data, isError, refetch } = useQuery({ ...screensQuery, refetchOnMount: "always" });
  const { open, pending, refusal } = useOpenInBacktest(onOpened);
  return (
    <section aria-label="조건검색에서 고르기" className="bt-new-screens">
      <h3 className="drop-list-label">조건검색</h3>
      {data === undefined ? (
        isError ? (
          <p className="drop-list-note" role="alert">
            조건식 목록을 읽지 못했습니다{" "}
            <button type="button" className="btn btn-sm" onClick={() => void refetch()}>
              다시 읽기
            </button>
          </p>
        ) : (
          <p className="drop-list-note">조건식 목록을 읽는 중입니다</p>
        )
      ) : data.screens.length === 0 ? (
        <p className="drop-list-note">저장한 조건식이 없습니다. 조건검색에서 조건식을 저장하면 여기서 고릅니다.</p>
      ) : (
        <ul>
          {data.screens.map((screen) => (
            <li key={screen.id}>
              <button type="button" className="drop-list-row" aria-label={`${screenName(screen.name)} 조건식으로 시작`} disabled={pending} onClick={() => void open(screen)}>
                <b>{screenName(screen.name)}</b>
                <span>조건 {screen.conditions.length}개</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {refusal && (
        <div className="bt-refusal" role="alert">
          <p>백테스트로 열 수 없습니다</p>
          <ul>
            {refusal.reasons.map((reason, at) => (
              <li key={at}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
