import { useId } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { chooseContextMenuLook, CONTEXT_MENU_LOOKS, useChosenContextMenuLook } from "../../persist/contextMenuLook";
import { Segmented } from "../ui/Segmented";
import "./screen-tab.css";

const CONTEXT_MENU_LABEL = "우클릭 메뉴";

export function ContextMenuSection() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const look = useChosenContextMenuLook();
  const description = useId();
  if (!desktop) return null;
  return (
    <section aria-label={CONTEXT_MENU_LABEL} className="sys-screen-row">
      <div className="sys-screen-row-text">
        <h4>{CONTEXT_MENU_LABEL}</h4>
        <p id={description}>반전은 고른 줄의 흑백이 뒤집히고, 돋보기는 고른 줄의 글자가 커집니다</p>
      </div>
      <Segmented label={CONTEXT_MENU_LABEL} options={CONTEXT_MENU_LOOKS} value={look} onChange={chooseContextMenuLook} size="sm" variant="plain" describedBy={description} />
    </section>
  );
}
