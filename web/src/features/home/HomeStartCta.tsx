import { HomeLoginButton } from "./HomeLoginButton";

export function HomeStartCta() {
  return (
    <section className="home-section home-start" data-home-section="start" aria-label="시작하기">
      <h2 className="home-start-title">시세를 본 그 자리에서 바로 시작</h2>
      <p className="home-start-sub">로그인하면 작업 영역에서 차트·호가·관심종목을 한 화면에 놓고 씁니다.</p>
      <HomeLoginButton className="home-start-login" />
    </section>
  );
}
