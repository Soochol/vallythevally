import { Fragment, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { pathOfPage } from "../page-rail/pages";
import { ParticleField } from "./ParticleField";
import { ParticleStill } from "./ParticleStill";
import { buildParticleField, MIN_PARTICLES, resolveHeroTagText, stageRect } from "./particleField";
import { SLIDES, type Slide, type SlideBodySegment, type SlideFact } from "./slides";
import type { FieldLayoutSummary } from "./useParticleField";

const DEFAULT_LAYOUT_WIDTH = 1440;
const DEFAULT_LAYOUT_HEIGHT = 900;

let cachedFallbackLayout: FieldLayoutSummary | null = null;

function fallbackFieldLayout(): FieldLayoutSummary {
  if (!cachedFallbackLayout) {
    const field = buildParticleField({
      width: DEFAULT_LAYOUT_WIDTH,
      height: DEFAULT_LAYOUT_HEIGHT,
      stage: stageRect(DEFAULT_LAYOUT_WIDTH, DEFAULT_LAYOUT_HEIGHT),
      count: MIN_PARTICLES,
      compact: false,
    });
    cachedFallbackLayout = { annotations: field.annotations, heroes: field.heroes };
  }
  return cachedFallbackLayout;
}

function formatIndex(index: number): string {
  return String(index + 1).padStart(2, "0");
}

function renderBodySegment(segment: SlideBodySegment, index: number) {
  switch (segment.kind) {
    case "text":
      return <Fragment key={index}>{segment.text}</Fragment>;
    case "up":
      return <span key={index} className="landing-lead-up">{segment.text}</span>;
    default: {
      const exhaustive: never = segment;
      return exhaustive;
    }
  }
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
  reduced: boolean;
  signedOut: boolean;
  ctaLoginRef: RefObject<HTMLButtonElement | null>;
  ctaLoginOpen: boolean;
  onToggleCtaLogin(): void;
}

function SlideItem({ slide, index, reduced, signedOut, ctaLoginRef, ctaLoginOpen, onToggleCtaLogin }: SlideItemProps) {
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
      <p className="landing-lead">{slide.body.map(renderBodySegment)}</p>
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
}: Props) {
  const heroTagRef = useRef<HTMLSpanElement>(null);
  const [fieldLayout, setFieldLayout] = useState<FieldLayoutSummary | null>(null);
  const activeIndex = Math.max(0, Math.min(SLIDES.length - 1, step - 1));
  const activeSlide = SLIDES[activeIndex] ?? SLIDES[0];

  useEffect(() => {
    if (reduced || fieldLayout !== null) return;
    const story = storyRef.current;
    if (story && story.clientWidth > 0 && story.clientHeight > 0) return;
    setFieldLayout(fallbackFieldLayout());
  }, [reduced, fieldLayout, storyRef]);

  useLayoutEffect(() => {
    const tag = heroTagRef.current;
    if (!tag || reduced || tag.dataset.live === "1" || fieldLayout === null) return;
    tag.textContent = resolveHeroTagText(activeIndex, fieldLayout, progressRef.current);
  }, [activeIndex, fieldLayout, progressRef, reduced]);

  return (
    <div className="landing-pin" data-reduced={reduced || undefined}>
      <section ref={storyRef} aria-label="스크롤 이야기" className="landing-story" data-step={reduced ? undefined : step}>
        {!reduced && (
          <ParticleField
            containerRef={containerRef}
            storyRef={storyRef}
            progressRef={progressRef}
            heroTagRef={heroTagRef}
            onFieldLayout={setFieldLayout}
          />
        )}
        <div aria-hidden="true" className="landing-scrim" />
        {!reduced && (
          <div aria-hidden="true" className="landing-annotations">
            {SLIDES.map((slide, sceneIndex) => (
              <div key={slide.chapter} className="landing-annotations-group" data-scene={sceneIndex}>
                {(fieldLayout?.annotations[sceneIndex] ?? []).map((annotation) => (
                  <span
                    key={`${annotation.label}-${annotation.x}-${annotation.y}`}
                    className="landing-annotation"
                    data-align={annotation.align}
                    data-tone={annotation.tone}
                    style={{ left: Math.round(annotation.x), top: Math.round(annotation.y) }}
                  >
                    {annotation.label}
                    {annotation.sub && <small>{annotation.sub}</small>}
                  </span>
                ))}
              </div>
            ))}
          </div>
        )}
        {!reduced && (
          <span ref={heroTagRef} className="landing-hero-tag" data-testid="landing-hero-tag" aria-hidden="true" />
        )}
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
            />
          ))}
        </div>
        {!reduced && (
          <ol className="landing-rail" aria-label="장 이동">
            {SLIDES.map((slide, index) => (
              <li key={slide.chapter}>
                <button
                  type="button"
                  aria-label={`${formatIndex(index)} ${slide.railLabel}`}
                  aria-current={step === index + 1 ? "step" : undefined}
                  onClick={() => onSelectStep(index)}
                >
                  {formatIndex(index)} <span>{slide.railLabel}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
        {!reduced && activeSlide && (
          <p className="landing-caption" aria-hidden="true">
            <b>{activeSlide.caption.figure}</b> {activeSlide.caption.label}
          </p>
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
