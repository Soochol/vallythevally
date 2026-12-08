# 공용 서버의 공개 입구는 Cloudflare Tunnel로 여는 `https://tikk.trading`이다

- (2026-12-07 사실 정정) 2026-11-30 개정이 적은 "`rt.`·`gw.`·`vault.`는 Cloudflare를 지나지 않고 서울 원본이 TLS를 직접 끝낸다"는 실제 배포에서 이뤄지지 않았다. 네 호스트 모두 Cloudflare Tunnel로 들어온다(2026-12-07 실측: KT 회선에서 Cloudflare LA 거점 경유, 요청 한 번에 0.28~0.46초). 그래서 엣지 평문 한계는 네 호스트 모두에 적용된다. 입구는 집 원본 직접 연결로 고치기로 했고(2026-12-07 결정, [`docs/cloud.md`](../cloud.md)), 전환할 때 이 ADR을 다시 개정한다.
- (2026-11-30 개정) Cloudflare Tunnel과 `https://tikk.trading`은 정적 자산과 로그인·문서 API의 입구로 남는다. 실시간(`rt.`), 계좌·주문(`gw.`), 키 봉투, 금고 번들(`vault.`)은 Cloudflare를 지나지 않고 서울 원본이 TLS를 직접 끝낸다. 그래서 아래 받아들일 한계(엣지 평문)는 이 길에 미치지 않는다. [ADR 0060](0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md).

[ADR 0040](0040-the-public-listener-serves-browser-logins-and-shared-data-apart-from-the-operator-listener.md)은 공개 리스너의 인터넷 입구로 Tailscale Funnel을 전제했고, [ADR 0036](0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md)의 tailnet 이름 규칙과 맞물려 `*.ts.net` 호스트 이름을 쓰기로 했다. [ADR 0045](0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md)와 [ADR 0048](0048-personal-engine-child-process-run-secret-keychain-and-loopback-login.md)에서 웹 공개판은 운영하지 않기로 정해, 공개 리스너는 데스크톱 앱이 붙는 **공용 서버**의 입구로 남는다.

Tailscale Funnel은 `*.ts.net` 호스트 이름만 내보내므로 사용자 도메인 `tikk.trading`을 연결할 수 없다. Google·네이버 OAuth 동의 화면과 검수에서도 소유한 도메인이 필요하다. 사용자가 2026-11-30에 핸드오프 제안을 승인해 공용 서버의 공개 입구를 Cloudflare Tunnel과 `https://tikk.trading`으로 확정했다.

## 정한 것

- **공개 입구는 Cloudflare Tunnel(`cloudflared`)이다.** 서버 PC에서 `cloudflared`가 바깥으로 연결해 `https://tikk.trading` 요청을 공개 리스너의 루프백 포트(`VALLY_PUBLIC_BIND`, 예 `127.0.0.1:<공개 포트>`)로만 넘긴다. 서버 PC에 외부 인바운드 포트를 열지 않는다. 운영자 리스너(`VALLY_BIND`)는 `cloudflared` ingress에 넣지 않고 기존대로 `tailscale serve`(tailnet 전용, [ADR 0036](0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md))로만 받는다.
- **공용 서버 출처는 `https://tikk.trading`이다.** 서버 PC의 `VALLY_PUBLIC_ORIGIN`과 데스크톱 앱(개인 엔진)의 `VALLY_ACCOUNT_SERVER_URL` 모두 `https://tikk.trading`을 쓴다. `PublicOrigin::parse`(`crates/server/src/public/settings.rs`)와 `PublicUrl::parse`(`crates/account-server/src/config.rs`)는 이미 이 형식을 받는다. `cloudflared`는 원래 `Host: tikk.trading` 헤더를 그대로 넘기고, 공개 리스너는 모든 요청의 `Host`와 `Origin`이 `tikk.trading`과 일치하는지 검사한다.
- **IdP callback 등록값은 `/v1/auth/{provider}/callback`을 유지한다.**
  - Google Cloud OAuth 클라이언트("웹 애플리케이션" 유형): 승인된 리디렉션 URI `https://tikk.trading/v1/auth/google/callback`, 자바스크립트 원본 비움, 범위 `openid`만 요청한다. 이메일과 프로필은 요청하지 않는다.
  - 네이버 개발자센터(PC 웹): 서비스 URL `https://tikk.trading`, Callback URL `https://tikk.trading/v1/auth/naver/callback`, 회원 고유 번호(`response.id`)만 쓴다. 네이버 `id`는 애플리케이션마다 다르므로 운영 앱은 하나만 만들어 유지하고 개발용 앱을 따로 둔다.
  - 공개 리스너 문(`crates/server/src/public/gate.rs` `kind_of`)은 `/api/*`를 세션 필요 경로로 분류한다. `/api/auth/{provider}/callback`으로 바꾸면 로그인 전 callback이 `401`을 받는다. `PublicUrl::callback_url`이 만드는 `/v1/auth/{provider}/callback`을 커넥터 흐름과 브라우저 흐름에 공통으로 유지한다.
- **도메인 단위 출처 분리와 엣지 보안 규칙을 둔다.** 공개 출처(`tikk.trading`)와 운영자 tailnet 이름(`*.ts.net`)은 서로 다른 등록 도메인이다. 브라우저는 둘을 다른 사이트(`cross-site`)로 구분하고 `__Host-` 쿠키는 `tikk.trading` 호스트에만 묶인다. Cloudflare 엣지에는 DNSSEC, CAA 레코드, TLS 1.2 이상, HTTP에서 HTTPS로의 301 강제, HSTS(`max-age=31536000`), `/v1/*`와 `/api/*` 캐시 금지를 설정한다.
- **클라이언트 IP 제한은 엣지 규칙으로 먼저 걸고 서버 안 버킷은 후속 작업으로 붙인다.** 엣지에서 `/v1/auth/*/start`와 `/v1/session/*/start`를 IP당 분당 10회 안팎으로 제한한다. 공개 리스너가 루프백에만 묶여 있고 `cloudflared`만 연결하므로 신뢰할 단일 IP 헤더(`CF-Connecting-IP`)를 설정으로 읽는 서버 안 IP별 버킷은 후속 작업(`public-client-ip`)에서 더한다. 헤더 설정이 없으면 지금처럼 IP 헤더를 믿지 않는다.
- **운영 기본 흐름은 앱 루프백 로그인이다.** [ADR 0048](0048-personal-engine-child-process-run-secret-keychain-and-loopback-login.md)의 루프백 PKCE와 Bearer 커넥터 토큰을 쓴다. 공개 리스너가 커넥터 경로(`/v1/auth/{provider}/start`, `/v1/auth/token`, `/v1/me`, `/v1/setup/*`)와 Bearer 주체를 받는 작업은 `docs/desktop-engine.md` 11절의 `public-bearer`가 맡는다. 기존 브라우저 세션 쿠키(`__Host-vally_session`) 경로는 앱 로그인이 병합된 뒤 걷어 낸다. 실제 DNS 이전, `cloudflared` 설치, IdP 콘솔 등록, 비밀값 입력과 배포는 운영 단계에서 사용자 승인 뒤에 한다.

## 바꾸는 것

- **ADR 0036**: 운영자 리스너의 `tailscale serve`와 `VALLY_TAILNET_HOSTS` 규칙은 그대로 두고, 공개 리스너의 인터넷 입구가 Tailscale Funnel이 아니라 Cloudflare Tunnel과 `https://tikk.trading`임을 개정 줄로 남긴다.
- **ADR 0040**: 공개 리스너의 인터넷 입구 전제(Tailscale Funnel, 별도 `tailscaled` 노드 443 또는 같은 호스트 8443, `*.ts.net` 출처)를 Cloudflare Tunnel과 `https://tikk.trading`으로 바꾼다. 운영자 리스너와 같은 `ts.net` 사이트를 공유한다는 전제도 바뀐다. IP를 몰라 미뤄 둔 로그인 시작 IP별 제한은 엣지 규칙과 후속 `public-client-ip` 작업으로 푼다. 허용 목록 라우터, 계정 서버 라이브러리 내장, 가입 상한·차단, 버킷·동시 처리·격리, `VALLY_SHARED_DATA_DIR` 전용 공용 자료 규칙은 그대로 유지한다.

## Considered Options

- **Tailscale Funnel 유지(`*.ts.net`)**: 사용자 도메인 `tikk.trading`을 연결할 수 없다. Google·네이버 OAuth 동의 화면과 검수에 맞지 않는다.
- **VPS + Caddy(Let's Encrypt) → tailnet 중계**: TLS를 직접 끝내고 `{remote_host}`로 클라이언트 IP를 직접 얻는다. 대신 별도 VM 관리, 패치, 구간 하나가 늘고 서버 PC에서 tailnet 쪽 포트를 열어야 한다. Cloudflare가 엣지에서 TLS를 복호화하는 전제를 피해야 할 때 전환할 대안으로 남긴다.
- **서버 PC 직접 노출(공유기 443 포트 포워딩 + Caddy)**: 서버 PC의 공인 IP가 드러나고 ISP가 80·443 포트를 막을 수 있으며, 운영자 리스너가 도는 같은 기계가 인터넷에 직접 열린다.
- **callback 경로를 `/api/auth/{provider}/callback`으로 변경**: 공개 리스너 문이 `/api/*`를 세션 필요 경로로 분류하므로 로그인 전 callback이 `401`을 받는다. 커넥터 흐름, 브라우저 흐름, 기존 시험을 모두 바꿔야 하고 얻는 이점이 없다.

## Consequences

- 서버 PC에 외부 인바운드 포트를 열지 않고 `https://tikk.trading`으로 공용 서버를 열 수 있다.
- `tikk.trading`과 운영자 `*.ts.net`이 다른 사이트가 되어 호스트 전용 쿠키와 출처가 도메인 단위로 분리된다. 운영자 리스너의 `Host`·`Origin`·`Sec-Fetch-Site` 출처 검사는 그대로 두어 방어층을 유지한다.
- Cloudflare Tunnel을 켜면 `CF-Connecting-IP` 헤더를 신뢰할 근거가 생겨, 후속 `public-client-ip` 작업에서 앱 안 IP별 로그인 시작 버킷을 붙일 수 있다.
- 받아들일 한계는 둘이다. 첫째, Cloudflare가 엣지에서 TLS를 끝내므로 요청 본문, 쿠키, Bearer 토큰이 Cloudflare 엣지를 평문으로 지나며 서울 PoP 경유 구간이 하나 더해진다. 둘째, `cloudflared` 자격 증명 파일(권한 600)이 유출되면 `tikk.trading` 트래픽을 가로챌 수 있으므로 대시보드 회전 절차를 [공개 리스너 운영](../public-operations.md)에 둔다.
- 실제 도메인 이전, `cloudflared` 구동, Google·네이버 콘솔 등록과 배포는 이 ADR에 포함하지 않고 운영 승인 뒤 진행한다.
