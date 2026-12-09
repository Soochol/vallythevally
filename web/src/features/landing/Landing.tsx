import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "../../lib/media";
import { useAccountStore } from "../../stores/account";
import { usePersistStore } from "../../stores/persist";
import { LEGAL_PATHS } from "../account/LegalLinksSection";
import { BrandWordmark } from "../brand";
import { LandingBar } from "./LandingBar";
import { LoginPopover } from "./LoginPopover";
import { PageShortcuts } from "./PageShortcuts";
import { ScrollStory } from "./ScrollStory";
import { chapterScrollTop } from "./scrollProgress";
import { SERVER_NOTES } from "./slides";
import { useLoginStart } from "./useLoginStart";
import { useScrollStory } from "./useScrollStory";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type LoginTrigger = "bar" | "cta";

export function Landing() {
  const signedOut = useAccountStore((s) => s.status?.state === "signed_out");
  const restoring = usePersistStore((s) => s.phase.kind === "restoring");
  const [failure] = useState(() => useAccountStore.getState().loginFailure);
  useEffect(() => useAccountStore.getState().showLoginFailure(null), []);
  const reduced = useMediaQuery(REDUCED_MOTION_QUERY);
  const [loginSource, setLoginSource] = useState<LoginTrigger | null>(() => (failure !== null ? "bar" : null));
  const container = useRef<HTMLDivElement>(null);
  const story = useRef<HTMLElement>(null);
  const barLogin = useRef<HTMLButtonElement>(null);
  const ctaLogin = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLElement>(null);
  const { leaving, error, login } = useLoginStart();
  const { step, progressRef } = useScrollStory(container, story, !reduced);

  const toggleLogin = (source: LoginTrigger) => {
    setLoginSource((current) => (current === source ? null : source));
  };

  const selectStep = (index: number) => {
    const scroller = container.current;
    const pin = story.current?.parentElement;
    if (!scroller || !pin) return;
    scroller.scrollTo({
      top: chapterScrollTop(index, pin.offsetTop, pin.offsetHeight, scroller.clientHeight),
      behavior: "smooth",
    });
  };

  const viewNote = () => {
    noteRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
  };

  return (
    <div ref={container} data-testid="landing" className="landing">
      <LandingBar
        signedOut={signedOut}
        restoring={restoring}
        loginOpen={loginSource === "bar"}
        loginRef={barLogin}
        onToggleLogin={() => toggleLogin("bar")}
      />
      <main>
        <ScrollStory
          reduced={reduced}
          step={step}
          containerRef={container}
          storyRef={story}
          progressRef={progressRef}
          signedOut={signedOut}
          ctaLoginRef={ctaLogin}
          ctaLoginOpen={loginSource === "cta"}
          onToggleCtaLogin={() => toggleLogin("cta")}
          onSelectStep={selectStep}
          onViewNote={viewNote}
        />
        {!signedOut && <PageShortcuts />}
        <section id="landing-note" ref={noteRef} aria-label="키와 개인정보" className="landing-note-wrap">
          <div className="landing-note">
            <h2 className="landing-note-title">서버에 가는 것은<br />셋업뿐입니다.</h2>
            <dl className="landing-note-list">
              {SERVER_NOTES.map((note) => (
                <div key={note.title}>
                  <dt className="text-l font-semibold">{note.title}</dt>
                  <dd className="mt-2">{note.body}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      </main>
      <footer className="landing-footer">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <BrandWordmark className="text-m text-text-2" />
          <nav aria-label="약관 및 정책" className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <a href={LEGAL_PATHS.terms} className="inline-flex min-h-8 items-center text-text-2 underline-offset-4 hover:text-text hover:underline phone:min-h-[var(--touch-min)]">
              이용약관
            </a>
            <a href={LEGAL_PATHS.privacy} className="inline-flex min-h-8 items-center text-text-2 underline-offset-4 hover:text-text hover:underline phone:min-h-[var(--touch-min)]">
              개인정보처리방침
            </a>
          </nav>
        </div>
        <span>시세는 사용자 PC의 증권사 API 연결에서만 가져옵니다.</span>
      </footer>
      {signedOut && loginSource !== null && (
        <LoginPopover
          key={loginSource}
          anchor={loginSource === "cta" ? ctaLogin : barLogin}
          failure={failure}
          leaving={leaving}
          error={error}
          onLogin={(provider) => void login(provider)}
          onClose={() => setLoginSource(null)}
        />
      )}
    </div>
  );
}
