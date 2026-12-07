# 데스크톱 앱은 웹과 같은 화면과 같은 WASM 엔진을 쓰는 원격 창이고, 껍데기는 로그인 넘겨주기·한투 다리·업데이트만 맡는다

사용자가 2026-12-07에 정했다. "브라우저 기준으로 데스크톱 앱을 만든다." 운영자 서버가 은퇴하면 `vally-server`를 실행 파일로 붙드는 이유가 앱의 개인 엔진 하나만 남는데, 그 엔진은 Windows에서 빌드되지 않고(`std::os::unix` 21개 파일) 웹의 WASM 엔진과 두 벌이라 버그와 시험도 두 벌이다. 사용자는 설계에서 성능을 가장 중요하게 본다. 근거 숫자와 대안 비교는 `handoffs/desktop-web-engine/design.md`에 있다.

## 정한 것

- **앱 창은 `https://tikk.trading`을 그대로 연다.** 화면 파일을 설치본에 넣지 않는다. 쿠키·CSP·금고 출처 격리는 웹과 같은 것이 그대로 걸린다. 앱 출처 밖으로 가는 이동은 기본 브라우저로 넘긴다.
- **엔진은 금고 출처 SharedWorker의 `direct-engine`(WASM) 한 벌이다.** 앱 안의 네이티브 개인 엔진(자식 프로세스 `vally-server`)은 없다. 주문 장부·키 주인·결과 모름 규칙은 웹과 같은 코드가 하고 자리만 `app`으로 보낸다.
- **껍데기가 맡는 일은 넷이다.** 창과 이동 가드, 앱 로그인 넘겨주기, 한투 다리, 껍데기 업데이트다. 껍데기는 키·토큰·주문을 저장하지 않는다. 원격 화면에 주는 껍데기 명령은 `shell_info`와 `begin_login`뿐이다.
- **앱 로그인은 기본 브라우저와 루프백 리다이렉트(RFC 8252, PKCE)로 하고, `api`가 일회용 코드로 웹 세션 쿠키를 앱 창에 넘긴다.** 커넥터 토큰과 엔진 입장권은 쓰지 않는다.
- **금고 CSP의 루프백 허용은 앱 창에서 연 금고에만 붙인다.** 앱은 금고를 앱 전용 경로(`/app/vault.html`)로 열고 껍데기가 사용자 에이전트에 표식(`TikkDesktop/<판>`)을 붙이며, 서버는 표식 없는 요청에 그 경로를 주지 않는다. 헤더는 `web/src/vault/headers.ts` 한 곳에서 두 변형(`web`·`app`)으로 만든다. 웹 브라우저의 금고 헤더는 바뀌지 않는다.
- **한투는 껍데기의 한투 다리를 지나 같은 WASM 엔진이 직결한다.** 다리는 `127.0.0.1`에만 열고, 가는 곳은 빌드 상수 넷이며, 금고 출처의 `Origin`과 실행마다 바뀌는 입장권을 요구하고, 지나가는 헤더·본문을 기록하지 않는다. 범위는 주문·계좌·체결 알림이다. 한투 키만 있는 사용자의 시세는 공용 시세다. 키움은 다리를 지나지 않는다.
- **키 보관은 웹 금고 그대로다.** OS 키체인은 쓰지 않는다. 선택 잠금 비밀번호는 웹·앱 공통으로 뒤에 더한다.
- **모으기는 앱이 켜져 있는 동안 엔진 워커가 실행한다.** 규칙과 이력은 서버 문서이고, 실행 전에 키 주인을 확인하고 `(규칙, 관측일)` 회차를 서버에 먼저 기록한다. 창을 닫으면 멈춘다.
- **로그인하지 않은 앱은 없다.**
- **첫 지원 OS는 Windows 10/11 x64다.** 첫 배포 전에 앱 이름과 식별자를 `tikk`·`trading.tikk.desktop`로 바꾼다. macOS는 Windows 첫 배포 뒤 한투 다리 방식을 다시 정한다. Linux는 개발용이다.

## 바꾸는 것

- [ADR 0041](0041-browser-keys-are-locked-by-default-and-the-kiwoom-engine-runs-in-the-browser-as-wasm.md): 앱에서도 WASM 엔진·SharedWorker·Web Locks를 쓴다.
- [ADR 0045](0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md): 네이티브 개인 엔진과 "화면은 개인 엔진의 루프백만 부른다"는 기대값을 대체한다. Tauri 2와 Windows 먼저는 그대로다.
- [ADR 0048](0048-personal-engine-child-process-run-secret-keychain-and-loopback-login.md): 자식 프로세스, 엔진 입장권·엔진 쿠키, 키체인 자료 키, 커넥터 토큰은 쓰지 않는다. 루프백 리다이렉트와 PKCE만 남고, 받는 것은 웹 세션이다.
- [ADR 0052](0052-stock-accumulation-runs-in-the-server-scheduler.md): 앱 모으기는 서버 스케줄러와 로컬 SQLite 규칙이 아니라 엔진 워커가 실행한다. 규칙·이력은 서버 문서이고 `(규칙, 관측일)` 회차를 서버에 먼저 기록한다. 판단 순서·놓친 회차·15:40 정산은 그대로이고 텔레그램 알림은 없다.
- [ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md): "앱은 개인 엔진(네이티브)이 맡는다"와 "로그인하지 않은 앱은 PC에만 기록한다"를 바꾼다. `crates/server/src/engine_host.rs`는 앱의 호스트가 아니다. 앱의 한투 키는 시세에 쓰지 않는다.

## Considered Options

- **화면을 설치본에 묶기.** 서명된 화면 코드를 얻지만 앱 출처가 교차 사이트가 되어 세션 쿠키(`SameSite=Lax`)가 실리지 않고, CSP·배포 meta·금고 프로토콜을 한 벌 더 관리하며, 서버가 옛 설치본과 계속 맞아야 한다. Windows에서 iframe의 커스텀 프로토콜 요청이 거부되는 열린 버그 위에 금고 격리를 올려야 한다.
- **네이티브 개인 엔진 유지.** Windows 빌드(21개 파일), 종료 신호, 키체인, 루프백 API 보호, 공용 자료 중계를 새로 지어야 하고 엔진이 두 벌로 남는다.
- **한투만 네이티브로.** 엔진이 다시 두 벌이 된다.
- **한투 다리를 Tauri IPC로.** 워커가 IPC를 못 쓰고 iframe IPC가 플랫폼마다 달라 키가 화면 코드를 지나게 된다. 루프백이 막힐 때의 예비로만 둔다.
- **OS 키체인 한 겹.** 금고에 앱 전용 갈래가 생기고 같은 사용자 악성 프로그램은 막지 못한다. 잠금 비밀번호가 웹·앱 한 벌로 더 넓게 막는다.

## Consequences

- 서버가 멈추면 앱 창도 열리지 않는다. 화면 코드는 서버를 믿는다(웹과 같다).
- 웹이 배포되면 앱도 바뀐다. 설치본은 껍데기가 바뀔 때만 새로 낸다.
- [`docs/desktop-engine.md`](../desktop-engine.md) 11절의 후속(`engine-guard`·`engine-windows-build`·`engine-keychain` 등)은 취소한다.
- `crates/server`는 라이브러리로 남는다. `vally-server` 실행 파일과 화면의 로컬 모드는 운영자 서버 은퇴 뒤 별도 작업이 정한다.
- **받아들일 한계.** Windows 값은 사용자 PC 실측 전까지 추정이다. 루프백 다리가 웹뷰 정책(LNA)에 막히면 예비 길로 바꾼다. 같은 사용자로 도는 악성 프로그램은 막지 않는다.
