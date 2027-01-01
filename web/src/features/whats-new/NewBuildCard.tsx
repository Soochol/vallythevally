import { useNewBuildStore } from "../../stores/newBuild";
import "./whats-new.css";

export function NewBuildCard() {
  const version = useNewBuildStore((s) => s.version);
  if (version === null) return null;
  return (
    <section aria-label="새 버전" className="release-build">
      <div>
        <b>새 버전이 나왔습니다</b>
        <p>새로 고침해도 창 배치는 그대로입니다</p>
      </div>
      <button type="button" className="btn btn-sm" onClick={() => location.reload()}>새로 고침</button>
    </section>
  );
}
