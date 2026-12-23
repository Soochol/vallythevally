import { type RefObject, useRef } from "react";
import { ChevronIcon } from "../../ui/icons";
import { useLoginPrompt } from "../landing/loginPrompt";

export function HomeLead({ leadRef, onLeave }: { readonly leadRef: RefObject<HTMLElement | null>; readonly onLeave: () => void }) {
  const prompt = useLoginPrompt();
  const loginRef = useRef<HTMLButtonElement>(null);
  return (
    <section className="home-lead" ref={leadRef} data-page-lead="" aria-labelledby="home-lead-title">
      <h2 id="home-lead-title" className="home-lead-title">오늘 돈은 어디로 갔을까요</h2>
      <p className="home-lead-text">누가 팔고 누가 샀는지, 그 돈이 어느 업종을 지나갔는지 봅니다.</p>
      {prompt !== null && (
        <>
          <button ref={loginRef} type="button" className="home-lead-login" aria-expanded={prompt.openedBy !== null && prompt.openedBy === loginRef.current} onClick={(event) => prompt.toggle(event.currentTarget)}>
            로그인하고 시작하기
          </button>
          <p className="home-lead-note">Google 또는 네이버 계정으로 시작합니다</p>
        </>
      )}
      <button type="button" className="home-lead-down" aria-label="시장 화면으로 내려가기" onClick={onLeave}>
        <ChevronIcon size={48} />
      </button>
    </section>
  );
}
