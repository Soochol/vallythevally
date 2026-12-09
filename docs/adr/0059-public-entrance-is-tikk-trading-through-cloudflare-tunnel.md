# 공용 서버의 공개 입구는 집 원본이 TLS를 직접 끝내는 `https://tikk.trading`이고, Cloudflare Tunnel은 비상 입구다

- (2026-12-10 개정, **적용 예정**) 입구 Caddy 뒤가 서빙 프로세스 하나이고, Caddy는 TLS와 입구만 맡는다. 호스트 가르기·경로 가드·정적 파일·응답 헤더는 서빙 프로세스의 edge 모듈이 맡는다. [ADR 0089](0089-serving-is-one-process-and-the-planes-stay-as-module-boundaries.md). 전환 전까지 Caddy 뒤는 지금처럼 `tikk-api`·`feed-hub`가 따로 선다.
- (2026-12-07 개정, **적용 예정·전환일 미정**) 공개 입구를 Cloudflare Tunnel에서 **집 원본 직접 연결**로 바꾼다. `tikk.trading`·`rt.`·`gw.`·`vault.` 네 호스트는 프록시를 끈 A 레코드(TTL 60)로 서버 PC의 공인 IP를 가리키고, 공유기의 443 고정 포워딩을 거쳐 서버 PC의 Caddy가 Let's Encrypt 인증서로 TLS를 끝낸다. Cloudflare Tunnel은 지우지 않고 **비상 입구(방패 모드)**로 남긴다. 까닭은 실측이다. 터널 길은 KT 회선에서 Cloudflare LA 거점을 돌아 요청 한 번에 0.28~0.46초가 걸렸다(2026-12-07). 2026-11-30 개정이 적은 "`rt.`·`gw.`·`vault.`는 Cloudflare를 지나지 않는다"도 실제 배포에서는 지켜지지 않았다(세 호스트 모두 터널 경유). 전환하면 그 서술이 사실이 된다. 전환 전까지 실제 길은 Cloudflare Tunnel이다. 설정과 절차는 [입구 운영](../cloud-entry.md), 단계는 [`docs/cloud.md`](../cloud.md)에 있다.
- (2026-12-07 사실 정정) 2026-11-30 개정이 적은 "`rt.`·`gw.`·`vault.`는 Cloudflare를 지나지 않고 서울 원본이 TLS를 직접 끝낸다"는 실제 배포에서 이뤄지지 않았다. 네 호스트 모두 Cloudflare Tunnel로 들어온다(2026-12-07 실측: KT 회선에서 Cloudflare LA 거점 경유, 요청 한 번에 0.28~0.46초). 그래서 엣지 평문 한계는 네 호스트 모두에 적용된다. 입구는 집 원본 직접 연결로 고치기로 했다(2026-12-07 결정, [`docs/cloud.md`](../cloud.md)). 그 내용은 위의 같은 날 개정이고, 전환 전까지는 이 줄이 지금 상태다.
- (2026-11-30 개정) Cloudflare Tunnel과 `https://tikk.trading`은 정적 자산과 로그인·문서 API의 입구로 남는다. 실시간(`rt.`), 계좌·주문(`gw.`), 키 봉투, 금고 번들(`vault.`)은 Cloudflare를 지나지 않고 서울 원본이 TLS를 직접 끝낸다. 그래서 아래 받아들일 한계(엣지 평문)는 이 길에 미치지 않는다. [ADR 0060](0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md).

[ADR 0040](0040-the-public-listener-serves-browser-logins-and-shared-data-apart-from-the-operator-listener.md)은 공개 리스너의 인터넷 입구로 Tailscale Funnel을 전제했고, [ADR 0036](0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md)의 tailnet 이름 규칙과 맞물려 `*.ts.net` 호스트 이름을 쓰기로 했다. [ADR 0045](0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md)와 [ADR 0048](0048-personal-engine-child-process-run-secret-keychain-and-loopback-login.md)에서 웹 공개판은 운영하지 않기로 정해, 공개 리스너는 데스크톱 앱이 붙는 **공용 서버**의 입구로 남는다.

Tailscale Funnel은 `*.ts.net` 호스트 이름만 내보내므로 사용자 도메인 `tikk.trading`을 연결할 수 없다. Google·네이버 OAuth 동의 화면과 검수에서도 소유한 도메인이 필요하다. 사용자가 2026-11-30에 핸드오프 제안을 승인해 공용 서버의 공개 입구를 Cloudflare Tunnel과 `https://tikk.trading`으로 확정했다.

## 정한 것

아래는 전환 뒤의 모양이다.

- **공개 입구는 서버 PC의 Caddy다.** 네 호스트의 TLS를 서버 PC에서 끝내고 루프백의 `tikk-api`·`feed-hub`로만 넘긴다. 서버 PC에 여는 외부 인바운드 포트는 공유기가 넘겨주는 입구 포트 하나다. 운영자 리스너(`VALLY_BIND`)는 지금처럼 `tailscale serve`(tailnet 전용, [ADR 0036](0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md))로만 받고 Caddy의 호스트 목록에 없다.
- **집 IP는 유동이라 DDNS로 따라간다.** 서버 PC의 타이머가 공인 IP를 두 곳에서 확인해 같을 때만 Cloudflare DNS API로 네 레코드를 고친다. 토큰 권한은 이 영역의 DNS 편집과 영역 읽기뿐이고 서버 PC 파일(권한 600)에만 둔다.
- **Cloudflare Tunnel은 비상 입구다.** `cloudflared`는 평시에도 붙어 있고 Caddy의 루프백 평문 리스너로 넘긴다. 대량 공격이나 입구 장애 때 사람이 네 레코드를 프록시 켬(터널)으로 바꾼다. 자동 전환은 두지 않는다. 방패 모드 동안에는 아래 엣지 평문 한계가 다시 적용된다.
- **공용 서버 출처는 `https://tikk.trading`이다.** 서버 PC의 `VALLY_PUBLIC_ORIGIN`과 데스크톱 앱(개인 엔진)의 `VALLY_ACCOUNT_SERVER_URL` 모두 `https://tikk.trading`을 쓴다. `PublicOrigin::parse`(`crates/server/src/public/settings.rs`)와 `PublicUrl::parse`(`crates/account-server/src/config.rs`)는 이미 이 형식을 받는다. 두 입구 모두 원래 `Host: tikk.trading` 헤더를 그대로 넘기고, 공개 리스너는 모든 요청의 `Host`와 `Origin`이 `tikk.trading`과 일치하는지 검사한다.
- **IdP callback 등록값은 `/v1/auth/{provider}/callback`을 유지한다.**
  - Google Cloud OAuth 클라이언트("웹 애플리케이션" 유형): 승인된 리디렉션 URI `https://tikk.trading/v1/auth/google/callback`, 자바스크립트 원본 비움, 범위 `openid`만 요청한다. 이메일과 프로필은 요청하지 않는다.
  - 네이버 개발자센터(PC 웹): 서비스 URL `https://tikk.trading`, Callback URL `https://tikk.trading/v1/auth/naver/callback`, 회원 고유 번호(`response.id`)만 쓴다. 네이버 `id`는 애플리케이션마다 다르므로 운영 앱은 하나만 만들어 유지하고 개발용 앱을 따로 둔다.
  - 공개 리스너 문(`crates/server/src/public/gate.rs` `kind_of`)은 `/api/*`를 세션 필요 경로로 분류한다. `/api/auth/{provider}/callback`으로 바꾸면 로그인 전 callback이 `401`을 받는다. `PublicUrl::callback_url`이 만드는 `/v1/auth/{provider}/callback`을 커넥터 흐름과 브라우저 흐름에 공통으로 유지한다.
- **도메인 단위 출처 분리를 둔다.** 공개 출처(`tikk.trading`)와 운영자 tailnet 이름(`*.ts.net`)은 서로 다른 등록 도메인이다. 브라우저는 둘을 다른 사이트(`cross-site`)로 구분하고 `__Host-` 쿠키는 `tikk.trading` 호스트에만 묶인다.
- **엣지 보안 규칙 가운데 DNS에 속한 것(DNSSEC)은 그대로다.** HSTS는 Caddy가 붙인다(`max-age=63072000; includeSubDomains`). 80 포트는 열지 않으므로 HTTP에서 HTTPS로의 301은 없다. CAA 레코드를 둘 때는 Let's Encrypt를 허용한다.
- **클라이언트 IP 제한은 서버 안 버킷이 맡는다.** 엣지 규칙은 평시 길에 없다. Caddy가 직접 입구에서는 원격 주소를, 터널 입구(루프백에서 온 연결)에서는 `CF-Connecting-IP`를 클라이언트 IP 헤더로 덮어써 넘기고 `tikk-api`는 설정한 헤더 하나만 읽는다(`TIKK_API_CLIENT_IP_HEADER`, public-open-sqlite guard G1). 이 제한이 배포되기 전에는 직접 입구를 열지 않는다.
- **운영 기본 흐름은 앱 루프백 로그인이다.** [ADR 0048](0048-personal-engine-child-process-run-secret-keychain-and-loopback-login.md)의 루프백 PKCE와 Bearer 커넥터 토큰을 쓴다. 공개 리스너가 커넥터 경로(`/v1/auth/{provider}/start`, `/v1/auth/token`, `/v1/me`, `/v1/setup/*`)와 Bearer 주체를 받는 작업은 `docs/desktop-engine.md` 11절의 `public-bearer`가 맡는다. 기존 브라우저 세션 쿠키(`__Host-vally_session`) 경로는 앱 로그인이 병합된 뒤 걷어 낸다. 실제 DNS 이전, `cloudflared` 설치, IdP 콘솔 등록, 비밀값 입력과 배포는 운영 단계에서 사용자 승인 뒤에 한다.

## 바꾸는 것

- **ADR 0036**: 운영자 리스너의 `tailscale serve`와 `VALLY_TAILNET_HOSTS` 규칙은 그대로 두고, 공개 리스너의 인터넷 입구가 Tailscale Funnel이 아니라 Cloudflare Tunnel과 `https://tikk.trading`임을 개정 줄로 남긴다.
- **ADR 0040**: 공개 리스너의 인터넷 입구 전제(Tailscale Funnel, 별도 `tailscaled` 노드 443 또는 같은 호스트 8443, `*.ts.net` 출처)를 Cloudflare Tunnel과 `https://tikk.trading`으로 바꾼다. 운영자 리스너와 같은 `ts.net` 사이트를 공유한다는 전제도 바뀐다. IP를 몰라 미뤄 둔 로그인 시작 IP별 제한은 엣지 규칙과 후속 `public-client-ip` 작업으로 푼다. 허용 목록 라우터, 계정 서버 라이브러리 내장, 가입 상한·차단, 버킷·동시 처리·격리, `VALLY_SHARED_DATA_DIR` 전용 공용 자료 규칙은 그대로 유지한다.

## Considered Options

- **Tailscale Funnel 유지(`*.ts.net`)**: 사용자 도메인 `tikk.trading`을 연결할 수 없다. Google·네이버 OAuth 동의 화면과 검수에 맞지 않는다.
- **VPS + Caddy → tailnet 중계**: 다음 단계다. 가입 상한을 1,000으로 올리기 전, 바깥 홍보 전, 또는 공격·회선 포화로 수집기가 한 번이라도 영향받으면 옮긴다. 옮길 때 포워딩을 닫고 집 IP를 새로 받는다.
- **서버 PC 직접 노출(공유기 443 포트 포워딩 + Caddy)**: 2026-12-07에 채택했다. 처음 버린 까닭 셋 가운데 "ISP가 443을 막을 수 있다"는 실측으로 풀렸다(KT 회선, 휴대폰 LTE에서 접속 성공, CGNAT 아님). "운영자 리스너가 도는 기계가 직접 열린다"는 여는 포트를 입구 하나로 묶고 운영자 서버를 은퇴시키는 것으로 줄였다. "공인 IP가 드러난다"는 남는다(아래 한계).
- **Cloudflare Tunnel만 쓰기(2026-11-30의 결정)**: 집 IP가 숨고 엣지가 공격을 받아 준다. 그러나 요청마다 0.3초가 더해졌다. 비상 입구로 남긴다.
- **callback 경로를 `/api/auth/{provider}/callback`으로 변경**: 공개 리스너 문이 `/api/*`를 세션 필요 경로로 분류하므로 로그인 전 callback이 `401`을 받는다. 커넥터 흐름, 브라우저 흐름, 기존 시험을 모두 바꿔야 하고 얻는 이점이 없다.

## Consequences

- 평시에는 요청 본문·쿠키·Bearer 토큰이 제3자 엣지를 평문으로 지나지 않는다(**엣지 평문 한계 해소**). 방패 모드 동안에만 되살아난다.
- "서버 PC에 외부 인바운드 포트를 열지 않는다"는 더 이상 성립하지 않는다.
- `tikk.trading`과 운영자 `*.ts.net`이 다른 사이트가 되어 호스트 전용 쿠키와 출처가 도메인 단위로 분리된다. 운영자 리스너의 `Host`·`Origin`·`Sec-Fetch-Site` 출처 검사는 그대로 두어 방어층을 유지한다.
- 받아들일 한계는 넷이다. 첫째, 집 공인 IP가 드러난다. 둘째, 대량 공격은 사용자 서비스와 함께 수집기의 회선을 막는다. 방패 모드로 서비스는 돌릴 수 있어도 이미 알려진 IP로 오는 공격은 IP를 바꿔야 멈춘다. 셋째, IP가 바뀌면 DDNS 주기와 DNS TTL만큼(2~3분) 끊긴다. 넷째, DNS 토큰이 유출되면 도메인을 다른 곳으로 돌릴 수 있으므로 회전 절차를 [입구 운영](../cloud-entry.md)에 둔다. `cloudflared` 자격 증명 파일(권한 600)이 유출되면 `tikk.trading` 트래픽을 가로챌 수 있다는 한계는 그대로이고, 대시보드 회전 절차는 [공개 리스너 운영](../public-operations.md)에 있다.
- 실제 도메인 이전, `cloudflared` 구동, Google·네이버 콘솔 등록과 배포는 이 ADR에 포함하지 않고 운영 승인 뒤 진행한다.
