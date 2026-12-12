# 데스크톱 앱 빌드와 실행

`desktop/`은 Tauri 2 껍데기다. 창이 원격 화면(`https://tikk.trading`)을 그대로 열고, 화면과 WASM 주문 엔진·키 금고는 웹과 같은 것을 쓴다. 껍데기는 `vally-server` 자식 프로세스를 띄우지 않으며, 창·이동 가드·연결 안내 화면·사용자 에이전트 표식·로그인 넘겨주기·한투 다리·껍데기 업데이트만 맡는다.

## 준비 패키지

Linux 빌드에는 WebKitGTK 개발 패키지가 필요하다. 사람이 `sudo`로 설치한다. 작업자는 설치하지 않는다.

```sh
sudo apt install libwebkit2gtk-4.1-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev build-essential file
pkg-config --exists webkit2gtk-4.1 libsoup-3.0 javascriptcoregtk-4.1 && echo ok
```

연기 시험은 `xvfb-run`, `strace`, `xwininfo`, `dbus-daemon`, `unshare`(사용자·네트워크 이름공간)도 쓴다. Node와 pnpm은 `@tauri-apps/cli`로 번들을 만들 때만 필요하다. `cargo`만으로 빌드·시험·실행이 된다.

## 구성

| 자리 | 내용 |
|---|---|
| `desktop/src-tauri/` | 앱 크레이트. 자기 `[workspace]`와 `Cargo.lock`이 있어 루트 워크스페이스에 들지 않는다. `tauri`, `tauri-build`, `tauri-plugin-opener`, `tauri-plugin-single-instance`, `tauri-plugin-updater`는 정확한 판을 고정했다 |
| `desktop/ui/` | 연결 안내 화면("서버에 연결하는 중"·"서버에 연결할 수 없습니다"·다시 시도)과 업데이트 알림 창. `frontendDist`가 `web/dist`에 기대지 않는다 |
| `desktop/package.json`, `pnpm-lock.yaml` | `@tauri-apps/cli` 2.12.6 고정 |
| `desktop/scripts/cargo.py` | 공통 컴파일 잠금과 작업 수 4 아래에서 `build`·`clippy`·`test`·`check`를 돈다 |
| `desktop/scripts/smoke.sh`, `smoke.py` | 연기 시험 진입점 |
| `desktop/scripts/smoke_harness.py`, `smoke_x11.py` | 연기 시험 공통 도구(합성 HTTP 서버, 앱 실행, X11 창 조작). `update_smoke.py`도 쓴다 |
| `desktop/scripts/smoke_window.py`, `smoke_bridge.py`, `smoke_vault.py` | 연기 시험 시나리오(창·이동 가드·갱신 무음, 로그인 넘겨주기·한투 다리, 금고·엔진) |

## 빌드와 실행

저장소 루트에서 실행한다.

```sh
python3 desktop/scripts/cargo.py build
desktop/src-tauri/target/debug/tikk-desktop
```

앱 이름과 식별자는 `tikk` / `trading.tikk.desktop`이다. 첫 배포 뒤에는 식별자와 웹뷰 저장소 경로 설정을 바꾸지 않는다. 창이 여는 주소의 기본값은 `https://tikk.trading/`이다. 디버그 빌드에서만 환경 변수 `TIKK_DESKTOP_APP_URL`로 대상을 바꿀 수 있고, 릴리스 빌드는 이 환경 변수를 읽지 않는다. Linux 개발 환경에서 별도 포트의 금고 iframe을 시험할 때는 디버그 빌드 전용 `TIKK_DESKTOP_VAULT_URL`로 금고 출처를 지정한다.

시험과 검사는 PR CI의 `desktop` 작업과 같은 검사를 로컬에서 하는 명령이다.

```sh
python3 desktop/scripts/cargo.py check
```

`clippy --locked --all-targets -- -D warnings`와 `cargo test --locked`를 기본 빌드와 `--features bench` 빌드로 차례로 돌고, 성능 문서 대조와 릴리스 도구 시험까지 실행한다. 컴파일은 저장소 공통 잠금과 작업 수 4를 따르고 `VALLY_COMPILE_LANE=gate`이면 `compile-gate.lock`을 잡는다. 시험 실행은 잠금 밖이다. 이 크레이트의 `target`은 `desktop/src-tauri/target`이다.

### 번들

화면 파일과 엔진 실행 파일을 설치본에 넣지 않으므로 번들에는 껍데기만 들어간다.

```sh
cd desktop && pnpm install --frozen-lockfile --ignore-workspace && pnpm tauri build
```

Windows 설치본 빌드, 코드 서명, 자동 업데이트, 릴리스 올리기는 [데스크톱 앱 릴리스와 자동 업데이트](desktop-release.md)에 있다.

## 원격 창·이동 가드·표식

- **사용자 에이전트 표식.** 창을 열기 전에 웹뷰의 기본 사용자 에이전트 문자열을 읽어 끝에 `TikkDesktop/<판>`을 덧붙인다(Linux WebKitGTK는 `SettingsExt::user_agent` / `set_user_agent`, Windows WebView2는 `ICoreWebView2Settings2::UserAgent` / `SetUserAgent`). `window.open`으로 여는 같은 출처 새 창도 같은 표식을 붙인다.
- **이동 가드.** 최상위 이동(`on_navigation`)은 앱 출처와 내부 로컬 화면만 허용한다. 앱 출처 밖의 `http`/`https` 주소는 웹뷰 이동을 막고 기본 브라우저(`tauri-plugin-opener`)로 연다. `file:`·`javascript:` 등 다른 스킴은 차단한다. `window.open`(`on_new_window`)은 같은 출처만 새 앱 창으로 열고, 외부 `http`/`https`는 기본 브라우저로 넘긴다. Linux WebKitGTK는 `decide-policy`가 iframe 이동에도 호출되므로 금고 출처(`vault.<앱 호스트>` 또는 디버그 전용 `TIKK_DESKTOP_VAULT_URL`)를 허용한다.
- **연결 안내 화면.** 앱 주소 이동이 네트워크 오류 등으로 실패하면(이동 가드 취소가 아닐 때) 로컬 연결 안내 화면으로 돌아가 `"서버에 연결할 수 없습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요."`와 `[다시 시도]` 단추를 보인다.
- **로그인 넘겨주기.** 원격 앱 출처(`https://tikk.trading/*`)에는 `capabilities/remote.json`으로 `begin_login`과 `shell_info` 두 명령만 허용한다(로컬 연결 안내·업데이트 명령은 `capabilities/local.json`으로 로컬 화면에만 준다). `begin_login(provider)`는 PKCE 검증값·S256 도전값과 `state`를 만들고 `127.0.0.1` 빈 포트(1024 이상)에 한 번짜리 리스너를 연 뒤 기본 브라우저로 `/v1/app-login/start`를 연다. `/done` 콜백의 `state`를 상수 시간 비교로 확인한 뒤 앱 창을 앞으로 가져오고 같은 출처에서 `/v1/app-login/finish`로 `code`·`verifier`를 POST해 웹과 같은 세션 쿠키를 받는다.
- **한투 다리와 `shell_info`.** 껍데기는 시작할 때 `127.0.0.1` 빈 포트에 HTTP·WebSocket 다리를 열고 32바이트 실행별 입장권(base64url)을 만든다. 원격 화면은 `shell_info`로 `{ version, kisBridgePort, kisBridgeTicket }`을 받아 금고 iframe에 `shell_bridge` 메시지로 넘긴다. 다리가 받는 경로는 `/kis/real/rest/<경로>`, `/kis/mock/rest/<경로>`, `/kis/real/ws`, `/kis/mock/ws` 넷뿐이며 가는 곳은 빌드 상수(`openapi.koreainvestment.com:9443`, `openapivts.koreainvestment.com:29443`, `ops.koreainvestment.com:21000`, `ops.koreainvestment.com:31000`)다. 디버그 빌드에서만 `TIKK_DESKTOP_KIS_{REAL,MOCK}_{REST,WS}_URL`로 합성 서버를 주입한다. 다리는 ① `Origin`이 금고 출처(`https://vault.tikk.trading`)일 것, ② 실행별 입장권(REST 헤더 `x-tikk-bridge-ticket`, WebSocket `Sec-WebSocket-Protocol: tikk-bridge.<입장권>`), ③ REST 앞부분 허용 목록(`/oauth2/`, `/uapi/`)과 헤더 허용 목록(`content-type`, `accept`, `authorization`, `appkey`, `appsecret`, `tr_id`, `tr_cont`, `custtype`, `hashkey`, `gt_uid`)을 강제한다. 입장권·`Origin`·비허용 헤더는 상류로 넘기지 않고, 로그에는 경로 종류·상태 코드·걸린 시간만 남기며 헤더·본문·입장권은 기록하지 않는다.
- **단일 실행.** 두 번째 실행은 새 창을 띄우지 않고 기존 창을 앞으로 가져온다(`tauri-plugin-single-instance`).

## 연기 시험

```sh
xvfb-run -a desktop/scripts/smoke.sh
```

`smoke.sh`가 앱을 빌드한 뒤 사용자·네트워크 이름공간(루프백만 있다) 안에서 `smoke.py`를 돈다. 합성 로컬 HTTP 서버와 임시 앱 자료 폴더(`target/desktop-smoke/<실행>/xdg-data`), 전용 D-Bus 세션 버스, 임시 `xdg-open` 기록 스크립트를 쓴다. Wayland 세션에서도 창이 가상 화면에만 뜨도록 `GDK_BACKEND=x11`을 준다. 단정하는 것은 다음이다.

- `vally-server` 자식 프로세스를 띄우지 않는다.
- 원격 앱 주소와 금고 iframe 요청의 `User-Agent` 끝에 `TikkDesktop/<판>` 표식이 붙고 기본 브라우저 문자열이 유지된다.
- 원격 화면에 `window.__TAURI_INTERNALS__`가 보이고, 껍데기 로컬 명령(`connection_status`) 호출은 ACL로 거절된다.
- 같은 출처 `window.open`은 새 앱 창으로 열리고 표식을 유지한다.
- 외부 출처 `window.open`과 최상위 이동은 웹뷰가 직접 요청하지 않고 기본 브라우저(`xdg-open`)로 넘긴다.
- `begin_login("google")`가 기본 브라우저로 `/v1/app-login/start`를 열고, 루프백 리스너가 `/favicon.ico`(404)와 잘못된 `state`(400)를 거절한 뒤 올바른 콜백을 받아 앱 창이 같은 출처 `/v1/app-login/finish` POST(S256 검증)와 세션 쿠키로 `/`를 다시 연다. 로그에 코드·verifier·state가 남지 않는다.
- `shell_info`가 판·한투 다리 포트·입장권을 돌려주고, 앱 출처의 직접 요청은 `Origin` 검사로 거절되며, 금고 iframe이 CORS 사전 요청과 함께 한투 다리를 통해 합성 한투 응답과 `tr_cont`를 받는다. 상류에는 허용 헤더만 전달되고 앱 로그에는 앱키·시크릿·입장권이 남지 않는다.
- 두 번째 실행은 곧바로 정상 종료하고 기존 창은 그대로 떠 있으며, `WM_DELETE_WINDOW`로 창을 닫으면 앱이 정상 종료한다.
- 닫힌 포트로 연결이 실패해도 앱이 죽지 않고 창이 연결 안내 화면으로 유지된다.
- 기본 설정 앱은 원격 앱 주소 밖으로 연결하지 않으며 갱신 확인도 보내지 않는다.

연기 시험은 PR CI에 넣지 않는다.
