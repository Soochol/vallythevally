import { bookReplayAvailable, useBookReplayAccess } from "../../api/bookReplay";
import { exitActiveReplay, useTickReplayStore } from "../../stores/tickReplay";
import { useBookReplayPref, useUiStore } from "../../stores/ui";
import { ClockIcon } from "../icons";

export function BookReplayToggle() {
  const access = useBookReplayAccess();
  const bookEnabled = useBookReplayPref();
  const tickActive = useTickReplayStore((state) => state.state.kind === "active");
  const setBookReplay = useUiStore((state) => state.setBookReplay);
  if (!bookReplayAvailable(access)) return null;
  const active = bookEnabled || tickActive;
  const mode = tickActive ? "tick" : bookEnabled ? "explore" : "idle";
  const title = tickActive ? "호가 복기 끄기 (틱 재생 중)" : bookEnabled ? "호가 복기 끄기 (포인터 탐색 중)" : "호가 복기";
  const toggle = () => {
    if (active) {
      exitActiveReplay();
    } else {
      setBookReplay(true);
    }
  };
  return (
    <button
      type="button"
      className="tb-btn book-replay-toggle"
      aria-label="호가 복기"
      aria-pressed={active}
      data-replay-mode={mode}
      title={title}
      onClick={toggle}
    >
      <ClockIcon size={16} />
      <span className="topbar-label-xl">호가 복기</span>
    </button>
  );
}
