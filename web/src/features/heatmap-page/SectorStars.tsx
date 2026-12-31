import { type CSSProperties, useId, useRef } from "react";
import type { LeadingSectorStars } from "../../api/generated/LeadingSectorStars";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { useTipOpening } from "../ui/useTipOpening";
import { STAR_QUESTIONS, starCount } from "./leadingSectors";

const STAR_PATH = "M12 2.6l2.9 5.9 6.5.95-4.7 4.6 1.1 6.5L12 17.5l-5.8 3.05 1.1-6.5-4.7-4.6 6.5-.95z";
const SILVER_ID = "hm-lead-silver";

export function Star({ filled, order = 0 }: { filled: boolean; order?: number }) {
  return (
    <svg viewBox="0 0 24 24" className="hm-lead-star" data-filled={filled ? "" : undefined} style={{ "--star-order": order } as CSSProperties} aria-hidden="true">
      <path d={STAR_PATH} strokeLinejoin="round" {...(filled && { fill: `url(#${SILVER_ID})`, stroke: `url(#${SILVER_ID})` })} />
    </svg>
  );
}

export function SilverFill() {
  return (
    <svg className="hm-lead-silver" width="0" height="0" aria-hidden="true">
      <defs>
        <linearGradient id={SILVER_ID} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--text)" />
          <stop offset="1" stopColor="var(--text)" stopOpacity="0.55" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function SectorStars({ name, stars }: { name: string; stars: LeadingSectorStars }) {
  const button = useRef<HTMLButtonElement>(null);
  const { open, close, triggerProps } = useTipOpening(button);
  const id = useId();
  const count = starCount(stars);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="hm-lead-stars"
        aria-label={`${name} 호재 별 다섯 개 가운데 ${count}개, 이유 보기`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        {...triggerProps}
      >
        {STAR_QUESTIONS.map(([key], index) => <Star key={key} filled={index < count} order={index} />)}
      </button>
      {open && (
        <Popover id={id} role="tooltip" className="hm-lead-why" anchor={button} focus={false} restoreFocus={false} blockChartKeys={false} consumeOutside={false} onClose={close}>
          <PopoverFrame>
            <ul className="hm-lead-why-list">
              {STAR_QUESTIONS.map(([key, label]) => (
                <li key={key} data-met={stars[key].met ? "" : undefined}>
                  <Star filled={stars[key].met} />
                  <b>{label}</b>
                  <span>{stars[key].reason}</span>
                </li>
              ))}
            </ul>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
