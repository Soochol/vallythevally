import { Fragment } from "react";
import { Kbd } from "../ui/Kbd";

const ZOOM_KEYS = ["+", "−", "0"] as const;

const isApplePlatform = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function ZoomHintSection() {
  const modifier = isApplePlatform() ? "⌘" : "Ctrl";
  return (
    <section aria-label="화면 배율" className="flex flex-col gap-3 border-t border-line bg-transparent py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-m font-semibold">화면 배율</h3>
          <p className="text-s text-text-2">전체 크기는 확대/축소로 바꿉니다. 목록 밀도와 곱해집니다</p>
        </div>
        <div className="flex flex-none flex-wrap items-center gap-1.5 text-s text-text-2">
          {ZOOM_KEYS.map((key, index) => (
            <Fragment key={key}>
              {index > 0 && <span aria-hidden="true" className="text-text-3">·</span>}
              <span className="inline-flex items-center gap-1">
                <Kbd>{modifier}</Kbd>
                <Kbd>{key}</Kbd>
              </span>
            </Fragment>
          ))}
        </div>
      </div>
    </section>
  );
}
