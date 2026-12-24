import { Fragment } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { Kbd } from "../ui/Kbd";
import "./screen-tab.css";

const ZOOM_KEYS = ["+", "−", "0"] as const;

const isApplePlatform = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function ZoomHintSection() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  if (!desktop) return null;
  const modifier = isApplePlatform() ? "⌘" : "Ctrl";
  return (
    <section aria-label="화면 배율" className="sys-screen-row sys-screen-row-quiet" title="전체 크기는 확대/축소로 바꿉니다. 목록 밀도와 곱해집니다">
      <div className="sys-screen-row-text">
        <h4>화면 배율</h4>
        <p>전체 크기는 확대/축소로 바꿉니다. 목록 밀도와 곱해집니다</p>
      </div>
      <div className="sys-screen-row-keys">
        {ZOOM_KEYS.map((key, index) => (
          <Fragment key={key}>
            {index > 0 && <span aria-hidden="true">·</span>}
            <span className="sys-screen-keypair">
              <Kbd variant="box">{modifier}</Kbd>
              <Kbd variant="box">{key}</Kbd>
            </span>
          </Fragment>
        ))}
      </div>
    </section>
  );
}
