import type { WindowId } from "../../layout/kinds";
import { IndexIntradayIcon } from "../../ui/icons";
import { Segmented } from "../ui/Segmented";
import { useWatchView, useWatchViewStore, type WatchView } from "./watchView";

const VIEW_OPTIONS = [
  { value: "list", label: "목록" },
  { value: "overlay", label: "겹쳐 보기" },
] as const satisfies readonly { value: WatchView["mode"]; label: string }[];

export function WatchViewSwitch({ window, narrow }: { readonly window: WindowId; readonly narrow: boolean }) {
  const { mode } = useWatchView(window);
  const show = useWatchViewStore((s) => s.show);
  if (!narrow) return <Segmented label="관심종목 보기" options={VIEW_OPTIONS} value={mode} size="xs" onChange={(next) => show(window, { mode: next })} />;
  const overlaid = mode === "overlay";
  return (
    <button
      type="button"
      className={`btn-ghost btn-sm h-[var(--ctl-s)] flex-none rounded-m ${overlaid ? "bg-accent-soft text-text" : ""}`}
      title="겹쳐 보기"
      aria-label="겹쳐 보기"
      aria-pressed={overlaid}
      onClick={() => show(window, { mode: overlaid ? "list" : "overlay" })}
    >
      <IndexIntradayIcon size={14} />
    </button>
  );
}
