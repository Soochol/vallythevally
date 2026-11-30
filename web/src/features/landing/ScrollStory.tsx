import type { Ref, RefObject } from "react";
import { Link } from "react-router";
import { pathOfPage } from "../page-rail/pages";
import { SLIDES, type Slide, type SlideFact } from "./slides";

const CHART_LINE = "M0 540 L80 520 L160 530 L240 470 L320 490 L400 420 L480 440 L560 360 L640 390 L720 320 L800 340 L880 260 L960 290 L1040 210 L1120 230 L1200 150 L1280 170 L1360 100 L1440 80";
const GRID_LINES = [160, 320, 480];
const GRID_COLUMNS = [360, 720, 1080];

function formatIndex(index: number): string {
  return String(index + 1).padStart(2, "0");
}

function factKey(fact: SlideFact): string {
  switch (fact.kind) {
    case "text":
      return fact.text;
    case "emphasized":
      return `${fact.before ?? ""}${fact.strong}${fact.after ?? ""}`;
    default: {
      const exhaustive: never = fact;
      return exhaustive;
    }
  }
}

function renderFact(fact: SlideFact) {
  switch (fact.kind) {
    case "text":
      return fact.text;
    case "emphasized":
      return (
        <>
          {fact.before}
          <b>{fact.strong}</b>
          {fact.after}
        </>
      );
    default: {
      const exhaustive: never = fact;
      return exhaustive;
    }
  }
}

interface SlideItemProps {
  slide: Slide;
  index: number;
  signedOut: boolean;
  ctaLoginRef: RefObject<HTMLButtonElement | null>;
  ctaLoginOpen: boolean;
  onToggleCtaLogin(): void;
  onViewNote(): void;
}

function SlideItem({ slide, index, signedOut, ctaLoginRef, ctaLoginOpen, onToggleCtaLogin, onViewNote }: SlideItemProps) {
  const Heading = index === 0 ? "h1" : "h2";
  const [first, last] = slide.lines;
  return (
    <div className="landing-slide" data-slide={index + 1}>
      <p className="landing-eyebrow">
        <b>{formatIndex(index)}</b> / {String(SLIDES.length).padStart(2, "0")} <span>{slide.chapter}</span>
      </p>
      <Heading className="landing-heading">
        {first}
        <br />
        {slide.mutedLast ? <span className="landing-heading-muted">{last}</span> : last}
      </Heading>
      <p className="landing-lead">{slide.body}</p>
      {slide.facts && slide.facts.length > 0 && (
        <ul className="landing-facts">
          {slide.facts.map((fact) => (
            <li key={factKey(fact)}>{renderFact(fact)}</li>
          ))}
        </ul>
      )}
      {slide.hasCta && (
        <div className="landing-cta-row">
          {signedOut ? (
            <button
              ref={ctaLoginRef}
              type="button"
              aria-expanded={ctaLoginOpen}
              className="landing-cta"
              onClick={onToggleCtaLogin}
            >
              로그인하고 시작하기
            </button>
          ) : (
            <Link to={pathOfPage("workspace")} className="landing-cta">작업 영역 열기</Link>
          )}
          <a
            className="landing-cta-sub"
            href="#landing-note"
            onClick={(event) => {
              event.preventDefault();
              onViewNote();
            }}
          >
            서버에 가는 것 보기
          </a>
        </div>
      )}
    </div>
  );
}

interface Props {
  reduced: boolean;
  step: number;
  storyRef: Ref<HTMLElement>;
  signedOut: boolean;
  ctaLoginRef: RefObject<HTMLButtonElement | null>;
  ctaLoginOpen: boolean;
  onToggleCtaLogin(): void;
  onSelectStep(index: number): void;
  onViewNote(): void;
}

export function ScrollStory({
  reduced,
  step,
  storyRef,
  signedOut,
  ctaLoginRef,
  ctaLoginOpen,
  onToggleCtaLogin,
  onSelectStep,
  onViewNote,
}: Props) {
  return (
    <div className="landing-pin" data-reduced={reduced || undefined}>
      <section ref={storyRef} aria-label="스크롤 이야기" className="landing-story" data-step={reduced ? undefined : step}>
        <svg aria-hidden="true" viewBox="0 0 1440 640" preserveAspectRatio="none" className="landing-chart">
          <g stroke="var(--grid)">
            {GRID_LINES.map((y) => <line key={y} x1="0" y1={y} x2="1440" y2={y} />)}
            {GRID_COLUMNS.map((x) => <line key={x} x1={x} y1="0" x2={x} y2="640" />)}
          </g>
          <path
            className="landing-line"
            pathLength="1000"
            d={CHART_LINE}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="4"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <div aria-hidden="true" className="landing-scrim" />
        {!reduced && <div aria-hidden="true" className="landing-progress" />}
        <div className="landing-slides">
          {SLIDES.map((slide, index) => (
            <SlideItem
              key={slide.chapter}
              slide={slide}
              index={index}
              signedOut={signedOut}
              ctaLoginRef={ctaLoginRef}
              ctaLoginOpen={ctaLoginOpen}
              onToggleCtaLogin={onToggleCtaLogin}
              onViewNote={onViewNote}
            />
          ))}
        </div>
        {!reduced && (
          <ol className="landing-rail" aria-label="장 이동">
            {SLIDES.map((slide, index) => (
              <li key={slide.chapter}>
                <button
                  type="button"
                  aria-current={step === index + 1 ? "step" : undefined}
                  onClick={() => onSelectStep(index)}
                >
                  {formatIndex(index)} <span>{slide.railLabel}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
        {!reduced && (
          <p aria-hidden="true" className="landing-hint">
            스크롤
            <svg width="16" height="16" viewBox="0 0 16 16">
              <path d="M8 2v11M3.5 8.5L8 13l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
            </svg>
          </p>
        )}
      </section>
    </div>
  );
}
