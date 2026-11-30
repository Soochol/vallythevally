import { type RefObject, useRef } from "react";
import { Link } from "react-router";
import { pathOfPage } from "../page-rail/pages";
import { ParticleField } from "./ParticleField";
import { ParticleStill } from "./ParticleStill";
import { formatReplayClock } from "./particleField";
import { SLIDES, type Slide, type SlideCaption, type SlideFact } from "./slides";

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

function renderCaption(caption: SlideCaption, clockRef: RefObject<HTMLSpanElement | null>) {
  switch (caption.kind) {
    case "static":
      return (
        <p className="landing-caption" aria-hidden="true">
          <b>{caption.figure}</b> {caption.label}
        </p>
      );
    case "clock":
      return (
        <p className="landing-caption" aria-hidden="true">
          <b>{caption.figure}</b> {caption.label}{" "}
          <span ref={clockRef} className="landing-clock">{formatReplayClock(0)}</span>
        </p>
      );
    default: {
      const exhaustive: never = caption;
      return exhaustive;
    }
  }
}

interface SlideItemProps {
  slide: Slide;
  index: number;
  reduced: boolean;
  signedOut: boolean;
  ctaLoginRef: RefObject<HTMLButtonElement | null>;
  ctaLoginOpen: boolean;
  onToggleCtaLogin(): void;
  onViewNote(): void;
}

function SlideItem({ slide, index, reduced, signedOut, ctaLoginRef, ctaLoginOpen, onToggleCtaLogin, onViewNote }: SlideItemProps) {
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
      {reduced && <ParticleStill formIndex={index} />}
    </div>
  );
}

interface Props {
  reduced: boolean;
  step: number;
  containerRef: RefObject<HTMLElement | null>;
  storyRef: RefObject<HTMLElement | null>;
  progressRef: RefObject<number>;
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
  containerRef,
  storyRef,
  progressRef,
  signedOut,
  ctaLoginRef,
  ctaLoginOpen,
  onToggleCtaLogin,
  onSelectStep,
  onViewNote,
}: Props) {
  const clockRef = useRef<HTMLSpanElement>(null);
  const activeSlide = SLIDES[step - 1] ?? SLIDES[0];
  return (
    <div className="landing-pin" data-reduced={reduced || undefined}>
      <section ref={storyRef} aria-label="스크롤 이야기" className="landing-story" data-step={reduced ? undefined : step}>
        {!reduced && <ParticleField containerRef={containerRef} storyRef={storyRef} progressRef={progressRef} clockRef={clockRef} />}
        <div aria-hidden="true" className="landing-scrim" />
        {!reduced && <div aria-hidden="true" className="landing-progress" />}
        <div className="landing-slides">
          {SLIDES.map((slide, index) => (
            <SlideItem
              key={slide.chapter}
              slide={slide}
              index={index}
              reduced={reduced}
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
        {!reduced && activeSlide && renderCaption(activeSlide.caption, clockRef)}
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
