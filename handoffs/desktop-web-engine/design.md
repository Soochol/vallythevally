# 데스크톱 앱을 브라우저판 기준으로 다시 짓기 — 설계 제안

작업 desktop-web-engine · 2026-12-07 · 설계(구현·운영 변경 없음). 사용자 결정(2026-12-07) "브라우저 기준으로 데스크톱 타우리 앱을 만들고 싶다"에 따른 제안이고, 사용자 확인을 받은 뒤에만 구현한다. 구현은 직결 통합 PR #1532가 머지된 뒤 시작한다.

- 코드 인용은 직결 통합 브랜치 `bolt/direct-feed-policy-opus`(#1532, `066b5ad2`) 기준이다.
- **실측**이라고 적은 것만 잰 값이다. 이번 작업에서 새로 잰 것은 6.3의 배포 이력 확인과 1.1의 파일 수뿐이고, 성능 숫자는 저장소 문서에 있는 실측값을 다시 쓴다(출처를 옆에 적는다). 나머지는 **추정**이고 4.3의 Windows 실측으로 확정한다.
- 웹뷰·Tauri·브라우저 정책 사실은 2026-12-07에 조사 에이전트 3개가 공식 문서와 공식 저장소를 열어 확인한 것이다(9절 출처). 내가 한 번 더 대조하지는 않았다. "미확인"은 문서에서 찾지 못한 것이다.
- 코드·서버 PC·운영 서비스는 바꾸지 않았다. 증권사 호출도 하지 않았다.

## 한 장 요약

**결론 한 줄: 앱은 "tikk.trading을 여는 전용 창"이 된다. 화면도 주문 엔진도 키 금고도 웹과 똑같은 것을 쓰고, 앱 껍데기는 웹이 못 하는 세 가지(로그인 넘겨주기, 한투 연결 다리, 앱 업데이트)만 한다. 앱 안에서 따로 돌던 서버 프로그램(vally-server)은 앱에서 뺀다.**

### 무엇이 바뀌나

| | 지금 계획(ADR 0045·0048·0082) | 새 구조 |
|---|---|---|
| 화면 | 앱에 넣은 화면 파일을 앱 안 서버가 보여 줌 | 웹과 같은 주소(tikk.trading)를 그대로 엶 |
| 주문 엔진 | 앱 안에서 따로 도는 서버 프로그램(네이티브) | 웹과 같은 엔진(금고 쪽 WASM) |
| 엔진 벌 수 | 웹용 1벌 + 앱용 1벌 | **1벌** |
| 키 보관 | PC 파일(지금은 암호화 없음, 키체인 계획만 있음) | 웹과 같은 금고(암호화) |
| Windows에서 | 엔진이 빌드되지 않음(고칠 파일 21개) | 걸림돌 없음(엔진이 웹 기술이라 그대로 돎) |
| 앱 업데이트 | 화면·엔진이 바뀔 때마다 설치본을 새로 받아야 함 | 웹이 배포되면 앱도 바로 새 화면. 설치본은 껍데기가 바뀔 때만 |
| 설치본 크기 | 껍데기 + 서버 프로그램 | 껍데기만(수 MB, 추정) |
| 한투 주문 | 앱 안 서버 프로그램이 함 | 같은 WASM 엔진이 하고, 껍데기는 한투로 가는 길만 이어 줌 |
| 모으기 | 앱 안 서버 프로그램의 예약 실행 | 같은 WASM 엔진이 앱이 켜져 있는 동안 실행 |
| 로그인 안 하고 쓰기 | 됨(PC에만 기록) | **없앰**(웹과 같이 로그인 필수) |

### 앱 껍데기가 하는 일과 안 하는 일

| 한다 | 안 한다 |
|---|---|
| tikk.trading을 창에 띄움, 다른 주소로 가는 이동은 기본 브라우저로 넘김 | 화면 파일을 갖고 있지 않음 |
| 로그인: 기본 브라우저에서 로그인하고 그 결과를 앱 창에 넘겨줌 | 키·토큰을 저장하지 않음 |
| 한투 다리: 한투 주소 4곳으로만 가는 통로. 지나가는 내용은 기록하지 않음 | 주문 판단, 주문 기록, 시세 해석을 하지 않음(전부 WASM 엔진) |
| 껍데기 자신의 업데이트(서명 확인) | 서버 프로그램을 띄우지 않음 |
| 연결이 안 될 때 안내 화면 | 키움 쪽에는 관여하지 않음(웹과 같은 길) |

### 성능 (첫 축)

| 구간 | 웹 엔진 값 | 앱 전용 엔진과 견주면 |
|---|---|---|
| 주문 단추 → 엔진이 증권사로 보냄(서버 기록 왕복 제외) | p50 0.6ms / p99 1.2ms (실측, 개발 PC, 2026-12-07) | 차이 1ms 안쪽(추정). 실제 주문 시간은 서버 기록 왕복과 증권사 왕복이 정한다 |
| 호가·체결이 화면 저장소에 닿기까지 | p50 0.7~5.0ms / p99 2.8~8.6ms (실측, 한가함·장 시작 몰림) | 몇 ms 느릴 수 있음(추정). 화면은 어차피 16.7ms마다 한 번 그린다 |
| 차트 그리기 | Windows에서는 웹(Edge)과 같은 엔진 | 같음 |
| 메모리 | 재지 않음 | 서버 프로그램 프로세스 하나가 사라짐. 크기는 Windows에서 잰다 |

정직하게 적으면 **빨라지는 설계가 아니라, 느려지지 않으면서 두 벌을 한 벌로 줄이는 설계**다. Windows에서 실제로 재서 통과선(4.3)을 넘지 못하면 다시 본다.

### 받아들일 것

- 서버(tikk.trading)가 멈추면 앱도 열리지 않는다. 지금도 로그인한 앱은 서버가 멈추면 주문이 멈추므로(ADR 0082) 달라지는 것은 "창은 뜨는가"뿐이다.
- 화면 코드를 서버가 내려 주므로, 서버가 뚫리면 앱도 웹과 똑같이 위험하다. 설치본 서명이 화면 코드를 지켜 주던 이점은 없어진다.
- 맥은 뒤로 미룬다. 한투 다리 방식이 맥의 화면 엔진에서 될지 문서로 확인되지 않았다.
- 한투를 WASM 엔진에 새로 넣어야 한다. 지금 WASM 엔진은 키움만 한다.

### 정해 주실 것 (권장안 포함, 자세한 내용은 7절)

| Q | 질문 | 권장 |
|---|---|---|
| Q1 | 화면을 어디서 싣나 | 원격(tikk.trading 그대로) |
| Q2 | 한투 다리 방식 | 껍데기가 이 PC 안에서만 여는 통로(루프백) |
| Q3 | 앱의 한투 범위 | 주문·계좌·체결 알림만. 시세는 지금 웹처럼 공용 시세 |
| Q4 | 앱 로그인 | 기본 브라우저에서 로그인하고 일회용 코드로 앱 창에 넘겨주기 |
| Q5 | 키 보관 | 웹 금고 그대로. 잠금 비밀번호는 웹·앱 공통 후속 |
| Q6 | 모으기 | 앱이 켜져 있는 동안 WASM 엔진이 실행 |
| Q7 | 창을 닫아도 모으기를 돌릴까(트레이 상주) | 아니오(지금과 같음) |
| Q8 | 로그인 안 한 앱 | 없앰 |
| Q9 | vally-server 실행 파일 삭제 | 이번에는 앱에서만 뺌. 삭제는 운영자 서버 은퇴 단계 B 뒤 별도 작업 |
| Q10 | 맥 | Windows 첫 배포 뒤 따로 설계 |
| Q11 | Windows 실측을 할 PC와 때 | 사용자 Windows PC, 4.3의 순서로 |
| Q12 | 앱 이름·식별자 | 첫 배포 전에 tikk로 바꿈 |
| Q13 | 금고 보안 헤더에 "이 PC 안 통로" 허용을 웹에도 같이 줄까 | 예(헤더 한 벌) |

## 1. 지금 앱과 웹의 차이

### 1.1 구조 차이

| 항목 | 지금 앱(`desktop/` + `vally-server`) | 웹(#1532) |
|---|---|---|
| 화면 서빙 | 껍데기가 `vally-server`를 자식 프로세스로 띄우고 창이 `http://127.0.0.1:<포트>/`를 연다(`main.rs`, `engine.rs`) | `https://tikk.trading` |
| 서버 모드 | `local`(`/api/server-mode`). 화면에서 서버 모드를 보는 74개 파일(`isPublicMode`·`serverMode`)이 로컬 갈래를 탄다 | `public` |
| 엔진 | `crates/server`의 `trading`·`kiwoom`·`kis` + `engine_host.rs`(토큰만 `direct-engine`이 쥔다. `docs/desktop-engine.md` 13절) | `vault.` 출처 SharedWorker 안의 `direct-engine`(WASM). 토큰·REST·소켓·주문 전부 |
| 엔진 ↔ 화면 | 루프백 HTTP·WebSocket(`/api/*`, `/api/ws`) | 교차 출처 `MessagePort`(`docs/vault.md`) |
| 키 보관 | `%APPDATA%` 아래 평문 JSON(`PrivateFile`). 키체인 암호화는 계획만 있다(ADR 0048, 미구현) | 금고 출처 IndexedDB, `extractable: false` AES-GCM-256 |
| 로그인 | 계정 서버 커넥터 토큰(루프백 PKCE) → `api` 세션으로 교환(`POST /v1/session/connector`) | `api` 세션 쿠키(`__Host-tikk_session`, `SameSite=Lax`) |
| 주문 기록 | 로그인하면 `api` 감사 먼저 + PC 저널(`order_commands`), 로그인 안 하면 PC 저널만 | 서버 장부 하나(ADR 0083). 워커는 디스크에 주문을 쓰지 않는다 |
| 키 주인 | `key_owner_client.rs`(`place: app`) | 웹 조정기(`place: web`, Web Lock `tikk-key-owner`) |
| 수명 | 창을 닫으면 엔진 종료. Linux `PR_SET_PDEATHSIG`, Windows Job Object(`lifetime.rs`, Windows 미검증) | 탭이 닫히면 워커가 끝난다 |
| 업데이트 | `tauri-plugin-updater`. Windows는 설치 전에 엔진을 멈춰야 한다(`docs/desktop-release.md`) | 웹 배포 |
| Windows 빌드 | 엔진이 안 된다. `std::os::unix`가 21개 파일에 있다(실측: `rg -l 'std::os::unix' crates/server/src`, 이 브랜치). Windows에서는 종료 요청이 닿지 않는다(`engine.rs`의 `ask_to_end`) | 해당 없음 |

### 1.2 앱에만 있는 것과 새 구조에서의 처리

| 앱에만 있는 것 | 새 구조 | 근거·절 |
|---|---|---|
| 한투 주문·계좌(ADR 0082 "한투는 앱에서만 직결") | **남긴다.** 같은 WASM 엔진이 하고 껍데기가 한투 다리로 길만 잇는다 | 2.4 |
| 한투 시세(키움 키가 없을 때만 쓰던 것) | **공용 시세로 대신한다**(지금 웹의 한투 키와 같다). 권장안 Q3 | 2.4 |
| 모으기(`crates/server/src/accumulate`, ADR 0052) | **남긴다.** 판단 코어를 엔진 옆으로 옮겨 앱이 켜져 있는 동안 워커가 실행한다 | 2.5 |
| 로그인 안 한 앱(PC 전용 기록) | **없앤다.** 서버 장부가 유일한 진실(ADR 0083)이라는 규칙과 두 벌이 된다 | 2.7 |
| OS 키체인 계획(ADR 0048, 미구현) | **하지 않는다.** 웹 금고 그대로. 잠금 비밀번호는 웹·앱 공통 후속 | 2.6 |
| PC 저널·명령 목록(`/api/trading/commands`) | 없앤다. 서버 장부와 워커 캐시가 대신한다(#1532) | ADR 0083 |
| 자동 주문(`/api/trading/auto-orders`), 체결 포렌식, 지난 기간 체결 내역, 거래소별 실시간 봉, 시간외 합계, 5쪽 넘는 순위 | **웹을 따른다.** 웹에 생기면 앱에도 생긴다. 지금 웹에 없는 것은 앱에서도 없다(`docs/multiuser-feature-checklist.md`의 "빈 칸") | 배포된 앱이 없어 빼앗기는 사용자가 없다(6.3) |
| 개인 스크리너 저장소·백테스트 실행·전략 저장 | 웹을 따른다(공용 서버의 것) | 같다 |
| 엔진 수명 장치(Job Object, 부모 죽음 신호, 다시 띄우기) | 없앤다. 엔진이 웹뷰 안에 있다 | 3절 |
| 앱 자료 폴더의 서버 파일(`vally.db`, 토큰·키 파일 등 13개 경로) | 없앤다. 남는 것은 웹뷰 저장소 폴더뿐이다 | 2.6 |
| 시작 화면(`desktop/ui`), 업데이트 알림 창, 단일 실행 | 남긴다(시작 화면은 "연결 중·연결 안 됨" 화면으로 바뀐다) | 2.1 |

### 1.3 문서 차이

| 문서 | 처리 |
|---|---|
| `docs/desktop-engine.md`(510줄) | 맨 위에 "대체됨" 줄을 달고 남긴다. 12절(키 정책)의 결정은 #1532의 웹 문서(`direct-trading.md`)에 이미 있다 |
| `docs/desktop-builds.md` | 다시 쓴다(원격 창, 엔진 환경 규칙·자료 폴더 표 삭제, 연기 시험 갱신) |
| `docs/desktop-release.md` | 고친다(엔진 sidecar 빌드·설치 전 엔진 정지 단계 삭제) |
| `docs/desktop-performance.md` | 측정 방법은 남기고 Windows 결과 절을 더한다 |
| `docs/plans/desktop-app.md` | 맨 위에 대체 줄 |
| `docs/vault.md`, `docs/direct-trading.md`, `docs/engine-core.md` | 한투 다리·앱 자리·한투 엔진 절을 더한다 |
| ADR 0041·0045·0048·0052·0082 | 개정 줄(5절). 새 ADR 하나 |

## 2. 새 구조

### 2.0 그림

```
[앱 창 — Tauri 2 껍데기의 WebView]
  https://tikk.trading  (화면: 웹과 같은 파일, 같은 쿠키, 같은 CSP)
     └ iframe https://vault.tikk.trading/vault.html  (금고: 키 보관, 엔진 띄우기)
          └ SharedWorker tikk-engine  (direct-engine WASM: 토큰·주문·계좌·내 종목 실시간)
               ├─ 키움: https://api.kiwoom.com, wss://api.kiwoom.com:10000   (웹과 같은 길)
               ├─ 주문 장부·키 주인: https://tikk.trading/v1/*               (웹과 같은 길)
               └─ 한투: http://127.0.0.1:<포트>/kis/*  ──▶ [껍데기 한투 다리] ──▶ 한투 REST·WS

[껍데기(Rust, desktop/src-tauri)]
  창·이동 가드 / 앱 로그인 넘겨주기 / 한투 다리 / 껍데기 업데이트 / 연결 안내 화면
  (vally-server 자식 프로세스 없음)
```

### 2.1 화면을 어디서 싣나 (Q1)

| 축 | (가) 원격: `https://tikk.trading`를 그대로 연다 — **권장** | (나) 묶음: 웹 빌드를 설치본에 넣고 커스텀 프로토콜로 연다 |
|---|---|---|
| 뜨거운 경로 성능(시세·주문) | 웹과 같다 | 같다(엔진·화면 코드가 같다) |
| 첫 화면 | `index.html` 한 번은 네트워크다. 지금 입구로는 요청 한 번이 0.28~0.46초다(실측, cloud-architecture 설계). 자산은 웹뷰 HTTP 캐시에서 온다. 지금 Caddy는 `Cache-Control` 없이 ETag만 주므로 자산마다 재검증 요청이 난다(serving-consolidation 2.3의 실측). 서빙 통합의 edge가 `/assets/*`에 `immutable`을 붙이면 재검증이 사라진다 | 디스크에서 바로 뜬다 |
| 업데이트 주기 | 웹 배포 즉시. 앱과 서버의 계약(엔진 판 `ENGINE_VERSION`, 장부 스냅샷 모양, 생성 타입)이 항상 맞는다 | 설치본을 새로 받아야 한다(사용자가 눌러야 설치). 서버는 옛 설치본의 화면·엔진과 계속 맞아야 한다. 지금 웹은 하루에도 여러 번 바뀐다 |
| 오프라인 | 창에 "연결할 수 없습니다" 화면. 쓸 수 있는 기능 없음 | 화면은 뜨지만 로그인·공용 자료·주문(의도 기록 먼저)이 모두 서버를 요구해 쓸 수 있는 기능이 없다 |
| 쿠키·세션 | 웹과 같다. `__Host-tikk_session`(`SameSite=Lax`)이 같은 출처라 그대로 실린다. 금고 워커의 장부 호출(`credentials: "include"`)도 같은 사이트라 그대로다 | 앱 출처(`http://tauri.localhost`)에서 `tikk.trading`은 교차 사이트다. Lax 쿠키는 교차 사이트 `fetch`에 실리지 않는다(문서: MDN `Set-Cookie`). 쿠키를 `SameSite=None`으로 바꾸거나 토큰 인증 갈래를 새로 만들어야 하고, `api`·`rt.`의 CORS·Origin 허용 목록에 앱 출처를 더해야 한다 |
| CSP | 서버 응답 헤더 그대로(웹과 한 벌). Tauri 설정의 CSP는 묶은 파일에만 붙는다(문서: Tauri 스키마·`protocol/tauri.rs`) | Tauri 설정에 같은 CSP를 한 벌 더 관리한다. 배포 meta(`tikk-vault`·`tikk-rt-feed`·`tikk-direct`) 주입도 앱 빌드에서 한 번 더 한다 |
| 금고 출처 격리 | 웹과 같다(2.2) | 금고용 커스텀 프로토콜 출처가 따로 필요하다. Windows에서 iframe이 커스텀 프로토콜을 부르면 연결 거부가 나는 열린 버그가 있다(tauri #11505, wry #949). 사용자 등록 커스텀 프로토콜은 Tauri 권한에서 로컬로 취급된다(tauri #16653) |
| 화면 코드 무결성 | 서버를 믿는다(웹과 같다) | 설치본 서명이 화면 코드를 지킨다. **이 안의 유일한 큰 이점이다** |
| 지금 구조와의 거리 | 창 URL 한 줄 | 인증 갈래·CORS·CSP·meta 주입·금고 프로토콜을 새로 만든다 |

**권장 (가).** 사용자의 뜻("웹과 같은 화면, 같은 엔진")을 가장 적은 갈래로 이룬다. (나)는 화면이 한 벌이어도 인증·보안 헤더·배포가 두 벌이 되고, Windows의 열린 버그 위에 금고 격리를 올려야 한다. (나)의 이점인 서명된 화면 코드는 "받아들일 것"에 적었다.

원격 안에서 껍데기가 하는 일:

- 창 URL은 빌드 상수다(기본 `https://tikk.trading`). 개발·시험 빌드만 환경 변수로 바꾼다. 릴리스 빌드는 읽지 않는다.
- **이동 가드.** `on_navigation`에서 앱 출처 밖으로 가는 최상위 이동을 막고 기본 브라우저로 연다(`tauri-plugin-opener`). `window.open`은 같은 출처만 새 앱 창으로 허용한다. 창이 여럿이어도 웹뷰 자료 폴더가 같아 탭 여러 개와 같은 상태다(같은 자료 폴더는 브라우저 프로세스를 함께 쓴다 — 문서: WebView2 프로세스 모델. SharedWorker 공유는 추정이라 W8에서 확인한다).
- **껍데기 명령은 둘뿐이다.** 원격 출처 `https://tikk.trading/*`에 허용하는 명령은 `shell_info`(껍데기 판, 한투 다리 포트·입장권)와 `begin_login`(2.3)이다. 원격 출처는 capability에 적지 않으면 어떤 명령도 못 부른다(문서: Tauri capabilities). 업데이트 명령은 지금처럼 껍데기가 가진 로컬 화면(알림 창)에만 준다.
- **연결 안내 화면.** 첫 이동이 실패하면 껍데기가 가진 로컬 화면에 "서버에 연결할 수 없습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요."와 [다시 시도]를 보인다. 증권사 이름·점검 표현은 쓰지 않는다.
- **웹 쪽 변화.** 화면은 `window.__TAURI_INTERNALS__`가 있으면 "앱 안"으로 본다(`web/src/shell/` 한 곳). 달라지는 곳은 로그인 단추(2.3), 한투 계좌의 잠금 띠(2.4), 모으기 페이지(2.5) 셋이다.

### 2.2 금고 출처 격리

**웹과 같은 격리를 그대로 쓴다.** 앱 창의 최상위 문서가 `https://tikk.trading`이고 금고가 `https://vault.tikk.trading` iframe이므로 브라우저의 동일 출처 정책, `frame-ancestors`, `Origin-Agent-Cluster`, 금고 CSP가 웹과 같은 바이트로 걸린다. 커스텀 프로토콜 출처를 만들지 않는다.

| 격리 요소 | 웹 | 앱(원격) |
|---|---|---|
| 화면 코드가 금고 IndexedDB·입력 칸을 못 읽음 | 동일 출처 정책 | 같다 |
| 금고는 앱 출처의 부모 창 메시지만 받음 | `postMessage` 출처 검사, `frame-ancestors` | 같다 |
| 키·토큰이 포트 메시지에 없음 | `portProtocol.ts` 입구 검증 | 같다 |
| 껍데기 명령이 금고에 닿는가 | 해당 없음 | 금고 출처에는 capability를 주지 않는다. Windows는 초기화 스크립트가 하위 프레임에도 들어가지만 권한 검사는 보낸 프레임의 URL로 한다(문서: wry `webview2/mod.rs`). Linux는 iframe과 최상위를 구분하지 못한다(문서: Tauri capabilities 주의). 그래서 원격 출처에 주는 두 명령은 금고가 불러도 해가 없는 것만 둔다 |
| 저장소 위치 | 브라우저 프로필 | 웹뷰 자료 폴더(Windows `%LOCALAPPDATA%` 아래). 교차 출처 iframe의 저장소는 최상위 사이트로 나뉘는데(Chrome 115 이후) 앱에서는 최상위가 늘 `tikk.trading`이라 한 칸이다 |

### 2.3 로그인 (Q4)

웹뷰 안에서 OAuth 로그인을 하지 않는다. RFC 8252 8.12가 내장 사용자 에이전트를 금하고, Google은 내장 웹뷰의 로그인 요청을 막는다(문서: Google OAuth 정책. WKWebView는 명시, WebView2는 명시 없음). ADR 0048의 루프백 PKCE 꼴은 그대로 쓰되, 받는 것이 커넥터 토큰이 아니라 **웹 세션**이다.

1. 화면의 로그인 단추가 앱 안에서는 껍데기 명령 `begin_login(provider)`를 부른다.
2. 껍데기가 PKCE 검증값·도전값과 `state`를 만들고 `127.0.0.1`의 빈 포트에 한 번짜리 리스너를 연 뒤, 기본 브라우저로 `https://tikk.trading/v1/app-login/start?provider=…&challenge=…&port=…&state=…`를 연다.
3. `api`는 지금 웹 로그인과 같은 IdP 왕복을 한다. IdP에 등록한 돌아올 주소는 바뀌지 않는다. 돌아오면 브라우저에 세션 쿠키를 심지 않고, 60초짜리 일회용 넘겨주기 코드를 만들어 `http://127.0.0.1:<포트>/done?code=…&state=…`로 보낸다. 브라우저에는 "앱으로 돌아가세요" 문서가 남는다.
4. 껍데기가 `state`를 확인하고 앱 창을 `https://tikk.trading/v1/app-login/finish`로 보낸다(코드와 PKCE 검증값을 POST). `api`가 코드·검증값을 확인하고 웹과 같은 `__Host-tikk_session` 쿠키를 응답에 실은 뒤 `/`로 돌려보낸다.

| | 값 |
|---|---|
| 새 `api` 경로 | `GET /v1/app-login/start`, `POST /v1/app-login/finish` |
| 코드 | 32바이트 난수, 60초, 한 번, 도전값에 묶임. 저장은 메모리 |
| 막는 것 | 코드를 가로챈 다른 프로그램은 PKCE 검증값이 없어 세션을 못 얻는다. `port`는 1024 이상 숫자만 받고 돌아갈 곳은 `127.0.0.1` 고정이다 |
| 없어지는 것 | 계정 서버 커넥터 토큰, `POST /v1/session/connector` 교환, 엔진 입장권·엔진 쿠키(ADR 0048), 앱 모드 `/auth/complete`. 삭제는 3.3 |
| 로그아웃·기기 키 | 웹과 같다(같은 화면 코드, 같은 쿠키) |

### 2.4 한투 다리 (Q2·Q3)

한투는 브라우저에서 직접 부를 수 없다(REST 사전 요청 501, 실시간은 평문 `ws://` — ADR 0045의 조사, 2026-11-22). 앱에서도 화면 엔진은 브라우저라 같은 벽이 있다. 그래서 껍데기가 **길만** 이어 준다. 엔진은 WASM 한 벌 그대로다.

**다리의 모양(권장: 루프백 통로)**

- 껍데기가 `127.0.0.1`의 빈 포트에 HTTP·WebSocket 리스너 하나를 연다. IPv4 루프백에만 묶는다.
- 받는 경로는 넷뿐이고, 가는 곳은 빌드 상수다(지금 `crates/server/src/config.rs`의 값과 같다).

| 다리 경로 | 가는 곳 |
|---|---|
| `/kis/real/rest/<경로>` | `https://openapi.koreainvestment.com:9443/<경로>` |
| `/kis/mock/rest/<경로>` | `https://openapivts.koreainvestment.com:29443/<경로>` |
| `/kis/real/ws` | `ws://ops.koreainvestment.com:21000` |
| `/kis/mock/ws` | `ws://ops.koreainvestment.com:31000` |

- **지키는 것 셋.** ① `Origin` 헤더가 금고 출처(`https://vault.tikk.trading`)여야 한다. 브라우저 안의 다른 페이지는 이 헤더를 속이지 못한다. ② 실행마다 바뀌는 32바이트 입장권(REST는 헤더, WebSocket은 `Sec-WebSocket-Protocol`). 브라우저가 아닌 로컬 프로그램은 `Origin`을 마음대로 적을 수 있어서 입장권이 필요하다. ③ REST 경로 앞부분 허용 목록(`/oauth2/`, `/uapi/`)과 넘기는 헤더 허용 목록.
- **키는 지나가기만 한다.** 한투는 요청마다 앱키·시크릿·토큰을 헤더로 받는다. 다리는 요청·응답을 메모리에서 넘길 뿐 파일·로그·오류 문구에 헤더와 본문을 남기지 않는다. 로그에 남기는 것은 경로 종류, 상태 코드, 걸린 시간뿐이다. 시험이 로그에 앱키 낱말이 없음을 단정한다.
- **입장권을 금고에 건네는 길.** 화면(앱 출처)이 `shell_info`로 포트·입장권을 받아 금고 iframe에 창 메시지(`shell_bridge`)로 넘기고, 금고가 워커에 넘긴다. 화면 코드가 입장권을 알아도 화면의 `Origin`은 앱 출처라 다리가 거절한다. 다리를 쓰려면 한투 키가 있어야 하는데 키는 금고 밖으로 나오지 않는다.
- **CSP.** 금고 문서와 워커 스크립트의 `connect-src`에 `http://127.0.0.1:* ws://127.0.0.1:*`를 더한다(Q13: 웹에도 같은 헤더를 준다. 브라우저에서는 다리가 없어 쓸 곳이 없다).

**왜 루프백인가 — 다른 길과 견줌**

| 길 | 판정 | 이유 |
|---|---|---|
| **루프백 통로(권장)** | 고름 | 워커가 표준 `fetch`·`WebSocket`으로 직접 붙는다. 키가 화면 코드를 지나지 않는다. 루프백 WebSocket은 초당 3,000건에서 손실 0, p99 0.63ms였다(실측, `docs/desktop-performance.md`, WebKitGTK) |
| Tauri IPC 중계 | 예비 | 워커는 Tauri IPC를 못 쓴다(문서: tauri #3308). 페이지가 중계해야 하는데, iframe IPC는 플랫폼마다 다르고(Windows만 하위 프레임 주입, 응답이 부모로 가는 열린 이슈 #6204) 최상위 화면이 중계하면 키가 화면 코드를 지난다 |
| 커스텀 프로토콜 | 버림 | 응답을 한 번에 돌려주는 방식뿐이고 스트리밍·WebSocket이 없다(문서: wry #1022·#1404). 체결 알림 소켓을 못 싣는다 |
| 웹 보안 끄기(`--disable-web-security`) | 버림 | 금고 격리가 통째로 사라진다 |
| 한투만 네이티브 엔진 | 버림 | 엔진이 다시 두 벌이 된다 |

**루프백 통로의 알려진 위험 둘(Windows 실측 W3으로 확인)**

1. *로컬 네트워크 접근 권한(LNA).* Chrome 142부터 공개 https 페이지가 루프백을 부르면 권한을 묻는다. WebView2는 지금 이 검사가 꺼져 있고, 켜질 때는 앱이 `PermissionRequested`의 `LoopbackNetwork` 종류로 허용할 수 있다. SharedWorker는 권한이 이미 저장돼 있어야 한다(문서: WebView2Announcements #126, `CoreWebView2PermissionKind`, Chrome LNA 안내). 대책: 첫 다리 요청(연결 확인)은 금고 **문서**가 보내고 그 뒤에 워커가 쓴다. 껍데기는 이 권한 요청을 금고 출처에만 허용한다. Tauri가 이 권한 종류를 넘겨주지 않으면 창 옵션 `additionalBrowserArgs`로 검사를 끈다(앱 웹뷰에만 적용).
2. *혼합 콘텐츠.* 명세는 `http://127.0.0.1`을 신뢰할 수 있는 출처로 보아 https 페이지에서 막지 않는다(문서: W3C Mixed Content·Secure Contexts). `ws://127.0.0.1`은 명세에 직접 문장이 없다(미확인). Chromium은 허용하는 것으로 알려져 있으나 공식 문서로 확인하지 못했다. WebKit은 명세를 따르지 않는다(문서: WebKit bug 171934). 그래서 **맥은 이 방식이 될지 모른다**(Q10).

W3이 실패하면 예비 길(금고 iframe이 Tauri IPC로 중계, Windows 한정)로 바꾼다. 워커 쪽 한투 운반은 한 파일(`kisBridge.ts`)이라 바꾸는 범위가 그 파일과 껍데기다.

**엔진 쪽(새로 짓는 것)**

지금 `direct-engine`은 키움만 한다(`AddKey`에 키움이 아닌 키는 `Unsupported`. `docs/engine-core.md`). `kis-core`는 약 690줄의 해석 조각이고 한투 주문·토큰·소켓은 `crates/server/src/kis`(6,975줄, 시세·순위 포함)에 있다. 옮기는 범위는 권장안 Q3에 따라 좁힌다.

| 조각 | 내용 |
|---|---|
| `kis-core` | 토큰·접속키 발급, 주문·정정·취소, 잔고·보유·미체결·당일 체결·주문 가능 조회, 체결 알림(해석과 복호화)을 sans-IO로. 시각은 입력 |
| `direct-engine` | 한투 키를 풀에 받는다. `HttpCall`에 증권사와 헤더 목록을 싣는다. 호스트 능력(`HostCapabilities { kis: bool }`)을 입력으로 받아, 다리가 없는 호스트(브라우저)에서는 지금처럼 `Unsupported`다. 닫힌 열거형·`match` 한 번 규칙(ADR 0080)은 그대로다 |
| 워커 호스트(`web/src/vault/engine/`) | 한투 호출을 다리 주소로 보내는 운반 한 파일. 금고가 `shell_bridge`를 받았을 때만 능력을 켠다 |
| 화면 | 앱 안이고 다리가 준비되면 `placement.web = app_only` 계좌를 직결 계좌로 다룬다(`DirectCaller`의 한 분기). 브라우저에서는 지금처럼 "이 계좌는 데스크톱 앱에서 주문할 수 있습니다" 띠 |
| 주문 장부·키 주인 | 웹과 같은 코드. 자리만 `origin: app`, `place: app`로 보낸다(계약에 이미 있다: `OrderAuditOrigin::App`, `KeyOwnerPlace::App`). 키움 키도 앱에서는 `app` 자리다. 그래서 키 주인 대화가 "앱·다른 브라우저"를 지금처럼 가른다 |

**한투 범위(Q3).** 권장은 주문·계좌·체결 알림만이다. 한투 키만 가진 사용자의 시세는 지금 웹처럼 공용 시세(허브, 계정당 100종목)로 받는다. 한투 실시간 등록 수는 세션당 수십 건이라 얻는 것이 작고(지금 앱 코드의 한도는 구현 때 `crates/server/src/kis/stream.rs`에서 확인한다), 시세·순위·분봉까지 옮기면 6,975줄 대부분이 대상이 된다. 한투 시세를 엔진에 싣는 것은 뒤에 따로 정할 수 있다(다리는 소켓 경로를 이미 갖는다).

**키움은 웹과 같은 길이다.** 다리를 지나지 않는다.

### 2.5 모으기 (Q6·Q7)

| 안 | 내용 | 판정 |
|---|---|---|
| **(가) 앱이 켜져 있는 동안 WASM 엔진 워커가 실행** | 판단 코어(ADR 0052의 "한 회차의 판단 순서" 순수 함수와 일정 계산)를 sans-IO 크레이트로 옮겨 WASM에 싣는다. 워커가 예정 시각에 깨어 실행한다 | **권장** |
| (나) 껍데기의 네이티브 예약 실행 | 지금 `crates/server/src/accumulate`(3,575줄)를 껍데기에 싣는다 | 버림. 키가 금고 밖(네이티브)으로 나와야 하고 엔진이 두 벌이 된다 |
| (다) 서버 예약 실행(임대, ADR 0065) | 서버가 봉한 키를 연다 | 버림. "서버는 사용자 키를 받지 않는다"와 어긋난다(ADR 0082가 끝냄) |
| (라) 모으기를 없앤다 | | 사용자가 원하면 고른다 |

(가)의 규칙:

- **규칙과 이력은 서버 문서다.** 규칙은 서명된 `accumulate_rules` 문서, 실행 이력은 `/v1/accumulate/runs`다(둘 다 `api`에 이미 있다). PC의 SQLite 규칙(ADR 0052)은 쓰지 않는다. 기기를 바꿔도 규칙이 따라온다.
- **이중 매수를 세 겹으로 막는다.** ① 키 주인: 그 키의 주인인 기기만 실행한다(ADR 0082 "실행 전에 키 주인 확인" 그대로). ② 회차 선점: 주문 전에 `api`에 (규칙, 관측일) 회차를 먼저 기록한다. 이미 있으면 그날은 실행하지 않는다(ADR 0052의 `UNIQUE (rule_id, trading_day)`를 서버로 옮긴 것이다. ADR 0052가 셋업 동기화를 버린 이유였던 "두 PC가 각자 발주"가 여기서 막힌다). ③ 결정적 멱등 키: 주문 의도의 멱등 키를 규칙과 관측일로 만들어 서버 장부가 같은 주문을 한 번만 받는다(ADR 0083).
- **판단 순서·놓친 회차·15:40 정산은 ADR 0052 그대로다.** 달력·VI·거래정지 입력은 공용 자료(`shared-reads`)와 허브에서 받는다.
- **알림.** 텔레그램 설정 파일 재사용은 없앤다(PC에 그 파일이 없다). 건너뜀·실패는 이력과 화면 알림으로 보인다.
- **실행 자리.** 모으기 페이지와 예약 실행은 앱 안에서만 켠다(브라우저 탭은 백그라운드에서 타이머가 멈출 수 있고, ADR 0082가 웹 예약 실행을 끈 결정을 바꾸지 않는다). 코드는 한 벌이고 켜는 조건만 "앱 안"이다.
- **창을 닫으면 멈춘다(Q7 권장).** 지금 계획과 같다(`docs/desktop-engine.md` 8절: 트레이에 남지 않는다). 도움말에 "앱이 켜져 있는 동안에만 실행됩니다"를 적는다. 트레이 상주를 원하면 뒤에 설정 하나로 더한다.

### 2.6 키 보관 (Q5)

| 안 | 내용 | 판정 |
|---|---|---|
| **(가) 웹 금고 그대로** | 금고 출처 IndexedDB + `extractable: false` AES-GCM-256. 위치는 웹뷰 자료 폴더(Windows `%LOCALAPPDATA%`, 로밍되지 않는다) | **권장** |
| (나) OS 키체인에 금고 해제 키를 한 겹 더 | 껍데기가 Windows 자격 증명 관리자에서 32바이트를 읽어 금고에 넘기고, 금고가 그 값을 섞어 감싼다 | 뒤로 미룸 |

- (가)가 지금 앱보다 낫다. 지금 앱은 `%APPDATA%`(로밍)에 평문이다. ADR 0048의 키체인 암호화는 구현되지 않았다.
- (가)의 한계는 웹과 같다. 웹뷰 자료 폴더를 통째로 복사해 간 사람은 감싼 키와 감싸는 키를 함께 가진다. 같은 사용자로 도는 악성 프로그램은 (나)에서도 키체인을 읽는다(ADR 0048이 받아들인 한계와 같다).
- (나)는 금고 코드에 앱 전용 갈래를 만들고 비밀값을 IPC로 웹뷰에 넘긴다. 폴더 복사를 막는 더 나은 수단은 `docs/vault.md` "아직 없는 것"의 **선택 잠금 비밀번호**다. 웹과 앱에 한 번에 들어가고 PC를 통째로 훔쳐도 지킨다. 그것을 공통 후속으로 둔다.
- 웹뷰 자료 폴더를 지우면(앱 삭제 때 "자료도 삭제") 키를 다시 넣어야 한다. 금고 동기화(ADR 0066)를 켠 사용자는 비밀번호로 되살린다.
- Tauri 설정 `useHttpsScheme`·`additionalBrowserArgs`·`dataDirectory`를 릴리스 사이에 바꾸면 저장소 위치가 바뀔 수 있다(문서: Tauri 스키마). 첫 배포 전에 값을 고정하고 그 뒤로 바꾸지 않는다. 앱 식별자도 같다(Q12).

### 2.7 로그인 안 한 앱 (Q8)

**없앤다(권장).** 웹 엔진은 로그인 상태에서만 포트를 연다(`docs/direct-trading.md` "켜는 조건"). 미해결 주문의 진실은 서버 장부 하나이고 워커는 주문을 디스크에 쓰지 않는다(ADR 0083). 로그인 안 한 갈래를 남기려면 PC 저널·불확정 대조·키 주인 없는 2겹 폴백을 WASM 엔진에 한 벌 더 지어야 한다. 그것이 지금 버리려는 "두 벌"이다. 화면·공용 자료·레이아웃 저장도 모두 계정 문서라 로그인 없이는 쓸 것이 없다.

### 2.8 웹뷰 엔진별 지원

| 기능 | Windows WebView2 (1순위) | macOS WKWebView | Linux WebKitGTK (개발용) |
|---|---|---|---|
| SharedWorker | 된다. WebView2는 Edge와 같은 웹 플랫폼이고 공식 "다른 점"에 없다(문서) | Safari 16.0부터(문서). macOS WKWebView에서도 된다는 직접 문장은 못 찾음(추정: macOS 13 이상) | 도입 판을 문서에서 못 찾음(미확인) |
| WebAssembly | 된다 | 이번 조사에서 직접 근거를 못 찾음(추정: 된다) | 미확인 |
| IndexedDB | 된다 | 된다(문서: WebKit 저장소 정책). 비브라우저 앱의 쿼터는 디스크의 15% | 2.25.1부터(문서: NEWS) |
| Web Locks | 된다(Chromium 69+) | Safari 15.4부터(문서) | 미확인 |
| 저장소 지속 | 자료 폴더에 남는다. 앱이 수명을 관리한다(문서) | ITP의 7일 삭제가 WKWebView 앱에 걸리는지 문서에 없다(미확인) | — |
| 화면 엔진 갱신 | Evergreen 런타임이 스스로 갱신한다. Windows 11은 기본 설치, Windows 10도 대부분 설치돼 있다(문서) | OS 업데이트를 따른다 | 배포판 패키지 |
| 한투 다리(루프백) | 될 것으로 본다. LNA·`ws://127.0.0.1`은 W3으로 확인 | WebKit이 명세를 안 따른다. 될지 모른다 | 개발용 확인만 |
| 알려진 버그 | 새로고침(F5) 뒤 SharedWorker가 응답하지 않는다는 열린 보고가 있다(tauri #15896). 원격 https에서도 나는지 W1로 확인한다 | — | 차트 그리기 CPU가 Chromium의 9~10배(실측, 소프트웨어 그리기) |

읽는 법: Windows는 웹(Edge)과 같은 엔진이라 #1532의 e2e가 본 동작과 같을 것으로 본다(추정, W1·W2로 확인). 맥과 Linux는 엔진이 다르다. 화면 코드는 이미 `no_shared_worker`·`load_failed`를 "직결 못 씀 → 공용 시세"로 처리하므로(`docs/vault.md`) 엔진이 안 떠도 화면은 열린다.

## 3. 지우는 것

### 3.1 껍데기에서 (`desktop/`)

| 대상 | 처리 |
|---|---|
| `src/engine.rs`(258줄), `lifetime.rs`(86), `loopback.rs`(44), `environment.rs`(128), `layout.rs`(100), `tail.rs`(79), `locations.rs`(28) | 삭제. 자식 프로세스·환경·자료 폴더·로그 꼬리가 모두 엔진용이다 |
| `tauri.bundle.conf.json`의 `externalBin`(vally-server)과 `resources`(web/dist) | 삭제 |
| `Cargo.toml`의 `libc`, `windows-sys`(Job Object) | 삭제 |
| `updates.rs`의 "설치 전 엔진 정지"(`engine_stopped_for_install`, `InstallFailed.engine_stopped`) | 삭제. 덮어쓸 실행 파일이 껍데기뿐이다 |
| `desktop/ui/start.*`의 "엔진을 시작하는 중" | "연결 중·연결할 수 없습니다" 화면으로 바꾼다 |
| `desktop/scripts/smoke.py`의 엔진 단정(환경 누수, strace, 부모 죽음) | 원격 창·이동 가드·다리 단정으로 바꾼다 |
| `desktop/bench` | 남긴다(차트·통신 측정). IPC 채널 측정은 예비 길 판단에 쓴다 |

### 3.2 후속 작업 목록에서 (`docs/desktop-engine.md` 11절·13.7)

| 후속 | 처리 | 이유 |
|---|---|---|
| `engine-guard`, `engine-windows-build`, `engine-keychain`, `engine-lifetime`, `engine-footprint` | **취소** | 앱에 엔진 프로세스가 없다 |
| `engine-relay`, `shared-revision`(앱 중계 몫), `engine-no-duckdb`, `theme-push-now` | **취소** | 화면이 공용 서버를 직접 부른다 |
| `public-bearer`, `app-login` | **취소** → 2.3의 넘겨주기 로그인이 대신한다 | 커넥터 토큰이 없다 |
| `public-mode-retire` | **뒤집힘** | 공개 모드 화면이 유일한 화면이 된다. 걷을 것은 로컬 모드 쪽이다(3.3) |
| `trading-port`, desk-2b·2c·2d(주문·소켓·토큰 관리자를 코어로) | **취소** | 네이티브 주문 경로를 앱이 쓰지 않는다 |
| `windows-bench` | **대체** → 4.3 | 재는 대상이 바뀐다 |
| `third-broker` | 방향 바뀜 | 새 증권사는 `<증권사>-core` + `direct-engine` + (직접 못 부르면) 다리 허용 주소 추가다 |

### 3.3 `crates/server`와 `vally-server` 실행 파일 (Q9)

**사실.**

- `crates/server`는 **라이브러리로 남는다.** `api`, `shared-reads`, `feed-hub`, `feed-ingest`, `collector`, `broker-gw`가 `server = { path = "../server", default-features = false }`로 쓴다(이 브랜치의 `Cargo.toml`). 서빙 통합 설계의 `tikk-server`도 이 라이브러리 위에 선다.
- `vally-server` **실행 파일**을 붙드는 이유는 지금 셋이다. ① 서버 PC의 운영자 서버(운영자 은퇴 단계 B에서 내려감), ② 앱의 개인 엔진(이 설계로 사라짐), ③ 개발·시험 도구(`scripts/dev.py`, `scripts/dev-preview.sh`, `deploy/systemd/vally-dev.service`, verify-vally 스킬, `crates/server/tests/integration`). 웹 e2e는 `node e2e/serve.mjs`를 쓰고 이 실행 파일을 쓰지 않는다.
- 그래서 이 설계와 운영자 은퇴가 끝나면 실행 파일의 남은 쓰임은 ③뿐이고, 화면의 로컬 모드 갈래(서버 모드를 보는 74개 파일)도 ③만을 위해 남는다.

**권장.** 이 계획에서는 **앱에서 빼는 것까지만** 한다. 실행 파일과 로컬 모드, 앱 모드 전용 코드(`engine_host.rs`, `key_owner_client.rs`, `order_audit/`, `accumulate/`, `account/` 커넥터, `crates/account-server`, `api`의 `connector.rs`)의 삭제는 운영자 은퇴 단계 B 뒤에 별도 작업 `local-mode-retire`로 설계한다. 이유는 셋이다. 운영자 서버가 아직 그 코드로 돈다. 개발 도구를 무엇으로 바꿀지(합성 서버 묶음으로 갈지)가 따로 정할 일이다. 서빙 통합·SQLite·운영자 은퇴 트랙이 같은 파일(`crates/server/src/{app,config,lib}.rs`)을 고치고 있어 지금 끼어들면 겹친다.

**서빙 통합 설계와의 관계.** serving-consolidation 2.2는 "코드는 남는다. `crates/server`는 데스크톱 앱의 개인 엔진이고…"라고 적었다. 이 설계가 승인되면 그 문장의 앞 절반(개인 엔진)이 사라지고 뒤 절반(라이브러리)만 남는다. 그 설계의 구조·트랙은 바뀌지 않는다. 겹치는 파일은 `deploy/multiuser/Caddyfile`(금고 CSP, 그쪽 X3이 Caddy를 없앤다)과 `crates/api/src/app.rs`(라우트 등록)다. 8절의 touch-set에 적었다.

## 4. 성능

### 4.1 숫자 (실측과 추정을 가른다)

| 구간 | 웹 엔진(WASM, 새 앱이 쓰는 것) | 네이티브 엔진(지금 앱 계획) | 판단 |
|---|---|---|---|
| 주문 단추 → 엔진 전송, 서버 기록 왕복 제외 | p50 0.6 / p95 0.9 / p99 1.2ms (**실측**, 200표본, 개발 PC, 2026-12-07 재측정, `docs/direct-trading.md`) | 재지 않았다. 화면 → 루프백 HTTP → `trading` 점검 → 전송. 루프백 한 홉이 1ms 아래(**실측**: WebSocket p99 0.63ms)라 합쳐 1ms 안팎(**추정**) | 차이는 1ms 안쪽(추정) |
| 서버 의도 기록 왕복 | p50 2.8 / p99 4.1ms (**실측**, 합성 `api`, 같은 PC) | 같은 왕복 1회(`docs/desktop-engine.md` 14.2) | 같다. 실제 값은 입구가 정한다(지금 입구로 요청 한 번 0.28~0.46초, **실측**, cloud-architecture) |
| 주문 단추 → 엔진 전송, 기록 포함 | p50 3.5 / p99 5.2ms (**실측**) | 재지 않았다 | 통과선 p50 ≤ 5.3 / p99 ≤ 14.5ms를 그대로 쓴다 |
| 시세: 소켓 수신 → 화면 저장소(t1→t5) | 한가함 p50 0.8~0.9 / p99 2.8~5.4ms, 장 시작 몰림 p50 5.0 / p99 8.6ms, 200종목 고르게 p50 0.7~0.9 / p99 11.2~28.5ms (**실측**, 2026-12-06, 마지막 것은 장비 부하 평균 30 근처) | 해석 4~11µs/건(**실측**, ADR 0038) + 루프백 WebSocket p99 0.63ms(**실측**) + 화면 처리 | WASM 쪽에 금고 포트 홉(t3→t4 p50 0.3~0.4ms / p99 2.3~4.9ms, **실측**)과 4ms 묶음 창이 더해진다. 꼬리에서 몇 ms 느릴 수 있다(추정) |
| 시세: 화면 반영까지(t1→t6) | 호가 창 한가함 p50 9.4 / p99 19.5ms (**실측**, 예산 20ms 통과) | 재지 않았다 | 화면은 프레임(16.7ms)마다 한 번 그린다. 엔진 쪽 몇 ms는 한 프레임 안이다 |
| 차트 그리기 | Windows는 Edge와 같은 엔진(**추정**: Chromium 줄에 가깝다) | 같은 웹뷰 | 같다 |
| 화면 ↔ 껍데기 IPC | 뜨거운 경로에 없다. `shell_info` 1회, `begin_login`뿐이다 | 뜨거운 경로에 없다(루프백) | 같다 |
| 한투 다리 홉 | 루프백 1홉. 초당 3,000건에서 p99 0.63ms(**실측**, WebKitGTK). 한투는 주문·조회·체결 알림뿐이라 건수가 작다 | 없음(프로세스 안) | 한투 왕복(수십 ms, 추정)에 견줘 작다 |
| 메모리 | 재지 않았다. 워커 하나 + WASM 선형 메모리(**추정**: 수십 MB) | 앱 모드 엔진의 상주 메모리는 잰 적이 없다(`engine-footprint` 미착수). 참고로 서버 PC의 `vally-server`는 RSS 2.6GB이고 그중 스크리너 메모리 판이 849MB다(**실측**, serving-consolidation. 운영자 구성이라 앱 값이 아니다) | 프로세스 하나가 사라진다. 크기는 W6으로 잰다 |
| 시작 | `index.html` 네트워크 1회 + 자산 캐시(2.1) | 엔진을 띄우고 응답을 기다린다(60초 한도, 평소 값은 잰 적 없음) | W6으로 잰다 |
| 설치본 | 껍데기만(**추정**: 수 MB) | 껍데기 + 엔진 실행 파일 | 작아진다 |

### 4.2 읽는 법

- 엔진을 무엇으로 짓느냐가 주문 시간에 주는 차이는 1ms 안쪽이다(추정). 주문 한 건의 실제 시간은 서버 의도 기록 왕복과 증권사 왕복이 정하고, 둘 다 엔진 종류와 무관하다.
- WASM 쪽이 구조로 더 내는 비용은 금고 격리의 포트 홉(중앙값 0.3~0.4ms)과 묶음 창(4ms)이다. 이것은 #1532가 웹에서 이미 받아들인 비용이고 앱이 새로 내는 것이 아니다.
- 얻는 것은 속도가 아니라 **한 벌**이다. 성능 개선(예: `ChartController` 선행 프레임, 포트 꼬리)을 한 번 하면 웹과 앱이 같이 빨라진다.
- 위 실측은 Linux 개발 PC의 Chromium·WebKitGTK 값이다. Windows WebView2 값이 아니다.

### 4.3 Windows 실측 계획 (사용자 Windows PC 필요, Q11)

실제 증권사는 부르지 않는다. 합성 서버 묶음(`web/e2e`의 합성 키움·합성 허브·합성 `api`와 새로 짓는 합성 한투)을 그 PC에서 띄우고, 측정 빌드의 창 주소를 그쪽으로 돌린다. 한 번에 한 항목만 돌린다.

| 번호 | 재는 것 | 방법 | 통과선 |
|---|---|---|---|
| W1 | 금고 iframe에서 SharedWorker·WASM·IndexedDB·Web Lock·BroadcastChannel이 뜨는가. 새로고침·창 다시 열기 뒤에도 엔진이 `ready`인가(tauri #15896) | 앱 창에서 `vault-engine` e2e 장면을 손으로 또는 CDP로 돈다 | 전부 됨. 새로고침 20회에 `ready` 20회 |
| W2 | 주문·시세 구간 시간 | `tikk-measure` meta를 켠 합성 묶음에서 `direct-measure`와 같은 부하 세 꼴. 결과는 `window.__tikkMeasure`를 파일로 내려받는다 | 주문 기록 제외 p99 ≤ 20ms, 기록 포함 p50 ≤ 5.3 / p99 ≤ 14.5ms(지금 통과선 그대로). 시세 t1→t5 p50 ≤ 4ms / p99 ≤ 8ms. 측정 바닥 p99 ≤ 17ms가 아니면 그 회차는 버린다 |
| W3 | 한투 다리 닿기: https 문서와 SharedWorker에서 `http://127.0.0.1` fetch, `ws://127.0.0.1` 소켓. 권한 창이 뜨는가 | 다리만 켠 측정 빌드로 공개 https 쪽을 열고 확인 스니펫을 돈다 | 사용자에게 권한 창 없이 닿음. 안 되면 2.4의 대책 순서(문서 첫 요청 → 껍데기 권한 허용 → 브라우저 인자)를 차례로 시험하고, 모두 실패면 예비 길로 바꾼다 |
| W4 | 다리 지연과 손실 | 합성 한투 소켓으로 초당 100·1,000건 30초 | 손실 0, p99 ≤ 2ms |
| W5 | 차트 그리기 | 지금 `desktop/bench/run.py`(GPU 켬) | 놓친 프레임 비율이 같은 PC의 Edge보다 나쁘지 않음 |
| W6 | 메모리와 시작 시간 | 로그인·키 2개·200종목 구독 10분 뒤 웹뷰 프로세스 묶음의 작업 집합 합, 실행부터 첫 화면까지 시간(차가운 시작·따뜻한 시작) | 기록만 한다(기준선). 같은 PC의 Edge 탭과 견줘 적는다 |
| W7 | 저장소 지속 | 앱 종료·재시작·껍데기 업데이트 뒤 금고 키와 세션이 남는가 | 남음 |
| W8 | 창 둘이 엔진 하나를 쓰는가 | 창 둘에서 토큰 발급 수 | 키당 발급 1건 |
| W9 | 로그인 넘겨주기 | 합성 IdP로 한 바퀴. 기본 브라우저가 Edge·Chrome일 때 각각 | 앱 창이 로그인 상태가 됨 |
| W10 | 절전·복귀 | 덮개 닫기 5분 뒤 복귀 | 엔진이 다시 연결되고 결과 모름 주문 규칙이 그대로 돎 |

결과는 `desktop/bench/results/windows-<이름>.json`과 `docs/desktop-performance.md`에 적는다. W1·W3이 실패하면 첫 배포를 미루고 이 설계의 2.4·2.8을 다시 본다.

## 5. ADR 초안

### 5.1 새 ADR (초안 번호 0084, 머지할 때의 다음 번호를 쓴다)

> # 데스크톱 앱은 웹과 같은 화면과 같은 WASM 엔진을 쓰는 원격 창이고, 껍데기는 로그인 넘겨주기·한투 다리·업데이트만 맡는다
>
> 사용자가 2026-12-07에 정했다. "브라우저 기준으로 데스크톱 앱을 만든다." 운영자 서버가 은퇴하면 `vally-server`를 실행 파일로 붙드는 이유가 앱의 개인 엔진 하나만 남는데, 그 엔진은 Windows에서 빌드되지 않고(`std::os::unix` 21개 파일) 웹의 WASM 엔진과 두 벌이라 버그와 시험도 두 벌이다. 사용자는 설계에서 성능을 가장 중요하게 본다. 근거 숫자와 대안 비교는 `handoffs/desktop-web-engine/design.md`에 있다.
>
> ## 정한 것
>
> - **앱 창은 `https://tikk.trading`을 그대로 연다.** 화면 파일을 설치본에 넣지 않는다. 쿠키·CSP·금고 출처 격리는 웹과 같은 것이 그대로 걸린다. 앱 출처 밖으로 가는 이동은 기본 브라우저로 넘긴다.
> - **엔진은 금고 출처 SharedWorker의 `direct-engine`(WASM) 한 벌이다.** 앱 안의 네이티브 개인 엔진(자식 프로세스 `vally-server`)은 없다. 주문 장부·키 주인·결과 모름 규칙은 웹과 같은 코드가 하고 자리만 `app`으로 보낸다.
> - **껍데기가 맡는 일은 넷이다.** 창과 이동 가드, 로그인 넘겨주기, 한투 다리, 껍데기 업데이트. 껍데기는 키·토큰·주문을 저장하지 않는다. 원격 화면에 주는 껍데기 명령은 `shell_info`와 `begin_login`뿐이다.
> - **앱 로그인은 기본 브라우저와 루프백 리다이렉트(RFC 8252, PKCE)로 하고, `api`가 일회용 코드로 웹 세션 쿠키를 앱 창에 넘긴다.** 커넥터 토큰과 엔진 입장권은 쓰지 않는다.
> - **한투는 껍데기의 한투 다리를 지나 같은 WASM 엔진이 직결한다.** 다리는 `127.0.0.1`에만 열고, 가는 곳은 빌드 상수 넷이며, 금고 출처의 `Origin`과 실행마다 바뀌는 입장권을 요구하고, 지나가는 헤더·본문을 기록하지 않는다. 범위는 주문·계좌·체결 알림이다. 한투 키만 있는 사용자의 시세는 공용 시세다. 키움은 다리를 지나지 않는다.
> - **키 보관은 웹 금고 그대로다.** OS 키체인은 쓰지 않는다. 선택 잠금 비밀번호는 웹·앱 공통으로 뒤에 더한다.
> - **모으기는 앱이 켜져 있는 동안 엔진 워커가 실행한다.** 규칙과 이력은 서버 문서이고, 실행 전에 키 주인을 확인하고 (규칙, 관측일) 회차를 서버에 먼저 기록한다.
> - **로그인하지 않은 앱은 없다.**
> - **첫 지원 OS는 Windows 10/11 x64다.** macOS는 Windows 첫 배포 뒤 한투 다리 방식을 다시 정한다. Linux는 개발용이다.
>
> ## 바꾸는 것
>
> ADR 0045(개인 엔진, 화면이 루프백만 부른다는 기대값), ADR 0048(자식 프로세스·엔진 입장권·키체인 자료 키·커넥터 토큰), ADR 0052(서버 스케줄러와 로컬 SQLite 규칙), ADR 0082("앱은 개인 엔진(네이티브)", "로그인하지 않은 앱은 PC에만 기록"), ADR 0041(다시 유효: 앱에서도 WASM·SharedWorker·Web Locks).
>
> ## Considered Options
>
> - **화면을 설치본에 묶기.** 서명된 화면 코드를 얻지만 앱 출처가 교차 사이트가 되어 세션 쿠키(`SameSite=Lax`)가 실리지 않고, CSP·배포 meta·금고 프로토콜을 한 벌 더 관리하며, 서버가 옛 설치본과 계속 맞아야 한다. Windows에서 iframe의 커스텀 프로토콜 요청이 거부되는 열린 버그 위에 금고 격리를 올려야 한다.
> - **네이티브 개인 엔진 유지.** Windows 빌드(21개 파일), 종료 신호, 키체인, 루프백 API 보호, 공용 자료 중계를 새로 지어야 하고 엔진이 두 벌로 남는다.
> - **한투만 네이티브로.** 엔진이 다시 두 벌이 된다.
> - **한투 다리를 Tauri IPC로.** 워커가 IPC를 못 쓰고 iframe IPC가 플랫폼마다 달라 키가 화면 코드를 지나게 된다. 루프백이 막힐 때의 예비로만 둔다.
> - **OS 키체인 한 겹.** 금고에 앱 전용 갈래가 생기고 같은 사용자 악성 프로그램은 막지 못한다. 잠금 비밀번호가 웹·앱 한 벌로 더 넓게 막는다.
>
> ## Consequences
>
> - 서버가 멈추면 앱 창도 열리지 않는다. 화면 코드는 서버를 믿는다(웹과 같다).
> - 웹이 배포되면 앱도 바뀐다. 설치본은 껍데기가 바뀔 때만 새로 낸다.
> - `docs/desktop-engine.md` 11절의 후속(`engine-guard`·`engine-windows-build`·`engine-keychain` 등)은 취소한다.
> - `crates/server`는 라이브러리로 남는다. `vally-server` 실행 파일과 화면의 로컬 모드는 운영자 서버 은퇴 뒤 별도 작업이 정한다.
> - 받아들일 한계: Windows 값은 사용자 PC 실측 전까지 추정이다. 루프백 다리가 웹뷰 정책(LNA)에 막히면 예비 길로 바꾼다. 같은 사용자로 도는 악성 프로그램은 막지 않는다.

### 5.2 개정 줄 초안

| ADR | 맨 위에 다는 줄 |
|---|---|
| 0045 | (2026-12-07 개정) 앱은 웹과 같은 화면과 같은 WASM 엔진을 쓰는 원격 창이다. 개인 엔진(네이티브, 자식 프로세스)과 "화면은 개인 엔진의 루프백만 부른다"는 기대값은 대체된다. 한투는 껍데기의 한투 다리를 지나 같은 엔진이 직결한다. Tauri 2와 Windows 먼저는 그대로다. ADR 0084. |
| 0048 | (2026-12-07 개정) 자식 프로세스, 엔진 입장권·엔진 쿠키, 키체인 자료 키, 커넥터 토큰은 쓰지 않는다. 남는 것은 루프백 리다이렉트와 PKCE이고, 받는 것은 웹 세션이다. ADR 0084. |
| 0052 | (2026-12-07 개정) 앱 모으기는 서버 스케줄러와 로컬 SQLite가 아니라 엔진 워커가 실행한다. 규칙·이력은 서버 문서이고 (규칙, 관측일) 회차를 서버에 먼저 기록한다. 판단 순서·놓친 회차·15:40 정산은 그대로다. 텔레그램 알림은 없다. ADR 0084. |
| 0082 | (2026-12-07 개정) "앱은 개인 엔진(네이티브)이 맡는다"는 "앱도 금고 출처의 엔진 워커(WASM)가 맡는다"로 바뀐다. 코어 층의 `server/src/engine_host.rs`는 앱의 호스트가 아니다. "로그인하지 않은 앱은 PC에만 기록한다"는 없어진다. 한투는 앱에서 한투 다리를 지나 직결하고, 앱의 한투 키는 시세에 쓰지 않는다. ADR 0084. |
| 0041 | (2026-12-07 개정) 앱에서도 WASM 엔진·SharedWorker·Web Locks를 쓴다. ADR 0084. |

GLOSSARY에 더할 말: **껍데기**(Tauri 창 프로그램. 화면·엔진·키를 갖지 않는다), **한투 다리**(껍데기가 이 PC 안에서만 여는 한투행 통로), **앱 로그인 넘겨주기**. 고칠 말: **개인 엔진**(대체됨 표시), **엔진 입장권**(대체됨 표시), **데스크톱 앱**.

## 6. 이전 단계와 되돌리기

### 6.1 단계

| 단계 | 내용 | 운영 변경 | 되돌리기 |
|---|---|---|---|
| P0 | ADR·문서(새 ADR, 개정 줄, 대체 표시) | 없음 | 문서 revert |
| P1 | 껍데기를 원격 창으로(엔진 자식 삭제, 이동 가드, 연결 안내). 이때 키움은 웹과 같게 된다 | 없음(앱은 배포된 적 없다) | 껍데기 PR revert. 서버 쪽은 손대지 않았다 |
| P2 | 로그인 넘겨주기(`api` 경로 2개 + 껍데기) | `api` 배포 1회(경로 추가만) | 경로는 쓰는 곳이 앱뿐이라 남겨도 해가 없다. 껍데기 PR revert |
| P3 | 한투: 코어 → 엔진 → 다리 → 화면 | 웹 배포(금고 CSP에 루프백 추가) | 다리가 없으면 능력이 꺼져 웹과 같은 상태다. CSP 줄은 revert 한 번 |
| P4 | 모으기 | `api` 배포 1회(회차 선점) | 앱 안 조건을 끄면 페이지가 사라진다 |
| P5 | Windows 실측(4.3) → 서명·설치본 → 첫 배포 | 릴리스(사용자 승인 뒤, `docs/desktop-release.md`) | 릴리스를 내린다 |

단계마다 따로 머지·되돌릴 수 있다. 서버 쪽 변경은 모두 더하기(경로 추가, CSP 한 줄)라 웹 사용자에게 닿는 되돌리기가 없다.

### 6.2 넘겨받을 상태

없다. 지금 앱의 PC 파일(키 목록, 토큰, `vally.db`, PC 저널, 모으기 규칙)을 새 앱으로 옮기지 않는다. 배포된 앱이 없기 때문이다(6.3). 개발자가 뼈대 앱에 넣어 둔 키는 새 앱의 금고에 다시 넣는다. 앱 식별자를 바꾸면(Q12) 옛 자료 폴더는 그대로 남으므로 개발 PC에서 손으로 지운다.

### 6.3 지금 배포된 앱 사용자가 있는지 확인하는 방법

| 확인 | 결과·방법 |
|---|---|
| GitHub Release | **0건**(실측 2026-12-07: `gh release list` 빈 출력, `gh api repos/{owner}/{repo}/releases --jq length` = 0) |
| git 태그 | **0개**(실측: `git tag` 빈 출력) |
| 문서 | `docs/desktop-builds.md` "이 뼈대는 배포하지 않는다. 루프백 API 보호가 아직 없다", `docs/desktop-release.md` "Release 만들기·서명 키 생성은 모두 사용자 승인 뒤의 일" |
| 업데이트 설정 | 저장소의 `tauri.conf.json`에 `plugins.updater`가 없다. 릴리스 설정과 서명 키가 만들어진 적이 있는지는 사용자만 안다 |
| 서버 흔적(오케스트레이터가 서버 PC에서 읽기 전용으로) | ① `audit_log`에서 주문 출처 `app` 건수, ② 키 주인 표에서 자리 `app` 행 수, ③ `tikk-api` 로그의 `/v1/session/connector` 호출 수. 셋 다 0이면 로그인한 앱을 쓴 사람이 없다. 서버 PC는 아직 main 코드라 ①·②의 칸이 없을 수 있다. 그 경우 ③만 본다 |

위 실측으로 **공개 배포는 없었다**고 본다. 남는 가능성은 사용자가 직접 빌드해 넘겨준 설치본뿐이고 그것은 사용자에게 묻는다(Q8과 함께 확인).

## 7. 결정 필요 질문

| Q | 질문 | 선택지 | 권장 | 권장 이유 |
|---|---|---|---|---|
| Q1 | 화면을 어디서 싣나 | A 원격(`tikk.trading`) / B 설치본에 묶음 | **A** | 인증·보안 헤더·배포가 한 벌. B는 쿠키·CORS·CSP·금고 프로토콜을 새로 짓고 Windows 열린 버그 위에 선다(2.1). A의 값: 서버가 멈추면 창도 안 뜨고, 화면 코드는 서버를 믿는다 |
| Q2 | 한투 다리 방식 | A 루프백 통로 / B Tauri IPC 중계 | **A**, B는 W3 실패 때의 예비 | 키가 화면 코드를 지나지 않고 표준 웹 API만 쓴다(2.4) |
| Q3 | 앱의 한투 범위 | A 주문·계좌·체결 알림만(시세는 공용) / B 시세 소켓까지 | **A** | 옮길 코드가 크게 준다. 얻는 실시간 종목 수가 작다. 뒤에 B로 넓힐 수 있다 |
| Q4 | 앱 로그인 | A 기본 브라우저 + 루프백 PKCE + 일회용 코드로 웹 세션 넘겨주기 / B 앱 창 안에서 로그인 | **A** | B는 RFC 8252·Google 정책에 어긋나 언제든 막힐 수 있다 |
| Q5 | 키 보관 | A 웹 금고 그대로(잠금 비밀번호는 웹·앱 공통 후속) / B OS 키체인 한 겹 추가 | **A** | 한 벌. B는 폴더 복사만 막고 앱 전용 갈래가 생긴다(2.6). 값: ADR 0048의 키체인 계획을 버린다 |
| Q6 | 모으기 | A 앱이 켜져 있는 동안 엔진 워커가 실행 / B 모으기를 앱에서도 없앰 | **A** | 키가 금고를 떠나지 않고 서버 선점으로 이중 매수를 막는다(2.5) |
| Q7 | 창을 닫아도 모으기를 돌릴까 | A 아니오(창을 닫으면 끝) / B 설정으로 트레이 상주 | **A** | 지금 계획과 같다. B는 사용자가 모르게 증권사 연결이 남는다. 뒤에 더할 수 있다 |
| Q8 | 로그인 안 한 앱 | A 없앰 / B 남김 | **A** | 남기면 PC 저널·대조를 WASM에 한 벌 더 짓는다(2.7). 함께 확인: 직접 넘겨준 설치본을 쓰는 사람이 있는가 |
| Q9 | `vally-server` 실행 파일·로컬 모드 삭제 | A 이번에는 앱에서만 빼고, 삭제는 운영자 은퇴 단계 B 뒤 별도 작업 / B 이 계획에 넣음 | **A** | 운영자 서버가 아직 그 코드로 돌고 진행 중인 트랙과 파일이 겹친다(3.3) |
| Q10 | 맥 | A Windows 첫 배포 뒤 따로 설계 / B 지금 같이 | **A** | 맥 화면 엔진에서 루프백 다리·SharedWorker 지속이 문서로 확인되지 않는다(2.8) |
| Q11 | Windows 실측 | 사용자 Windows PC에서 4.3의 W1~W10. 언제 할 수 있는지 | W1·W3은 껍데기 3번째 PR(다리)이 머지된 직후, 나머지는 화면 3번째 PR 뒤 | W1·W3이 구조를 가른다 |
| Q12 | 앱 이름·식별자 | A 첫 배포 전에 `tikk` / `trading.tikk.desktop`로 바꿈 / B 지금 `vally` / `com.vallythevally.desktop` 유지 | **A** | 식별자를 뒤에 바꾸면 웹뷰 자료 폴더(금고 키)가 따라오지 않는다. 지금은 배포 전이라 값이 없다. 이름은 사용자가 정한다 |
| Q13 | 금고 CSP의 루프백 허용을 웹에도 같이 줄까 | A 헤더 한 벌(웹에도 같은 줄) / B 앱에만(사용자 에이전트로 갈라 줌) | **A** | B는 서버에 갈래가 생긴다. 브라우저에는 다리가 없어 쓸 곳이 없고, 금고 코드만 그 줄을 쓴다. 값: 웹 금고의 연결 허용 범위가 "이 PC 안"만큼 넓어진다 |

## 8. bolt plan용 트랙 표

구현은 승인 뒤, #1532가 머지된 뒤 시작한다. PR 16개, 트랙 6개.

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
|---|---|---|---|---|
| `adr` | adr-1: 새 ADR, 0041·0045·0048·0052·0082 개정 줄, GLOSSARY, `desktop-engine.md`·`plans/desktop-app.md` 대체 표시 | 없음 | `docs/adr/**`, `GLOSSARY.md`, `docs/desktop-engine.md`, `docs/plans/desktop-app.md` | 병렬 |
| `shell` | shell-1: 원격 창·이동 가드·연결 안내, 엔진 자식 삭제, 연기 시험 → shell-2: 로그인 넘겨주기(루프백 리스너·PKCE·기본 브라우저) → shell-3: 한투 다리(REST·WS, 허용 주소, 입장권, `Origin` 검사, 기록 금지 시험)와 `shell_info` → shell-4: 업데이트 순서 단순화, 식별자(Q12), 릴리스 문서 → shell-5: Windows 실측 결과(W1~W10, 사용자 PC) | shell-2 ← login-1 / shell-5 ← web-3 | `desktop/**`, `docs/desktop-builds.md`, `docs/desktop-release.md`, `docs/desktop-performance.md` | 순차(트랙 안), 다른 트랙과 병렬 |
| `login` | login-1: `/v1/app-login/start`·`finish`, 일회용 코드, 시험 | 없음 | `crates/api/src/app_login.rs`, `crates/api/tests/app_login.rs`, `docs/public-operations.md` + 이음매: `crates/api/src/app.rs` 라우트 등록 한 줄, `crates/api/src/lib.rs` 모듈 한 줄 | 병렬 |
| `kis-engine` | kis-1: `kis-core`에 토큰·접속키·주문·조회·체결 알림(sans-IO) → kis-2: `direct-engine`이 한투 키를 받음(`HostCapabilities`, `HttpCall` 헤더), `engine-wasm` 노출 → kis-3: 한투 결과 모름 대조·요청 한도 | 없음 | `crates/kis-core/**`, `crates/direct-engine/**`, `crates/engine-wasm/**`, `crates/broker-core/**`, `crates/server/src/engine_host.rs`(`HttpCall` 모양 맞춤만), `docs/engine-core.md` | 순차(트랙 안), 병렬 |
| `web-app` | web-1: 앱 안 판별(`web/src/shell/**`), 로그인 단추 → web-2: 금고·워커의 한투 운반(`kisBridge.ts`, `shell_bridge`), 자리 `app`, 금고 CSP → web-3: 앱 안 한투 계좌의 조회·주문 열기, 모으기 등록 자리(빈 훅), 합성 한투 e2e | web-1 ← shell-1 / web-2 ← kis-2, shell-3 | `web/src/shell/**`, `web/src/vault/**`, `web/src/vault-client/**`, `web/src/gateway/**`, `web/src/feed/**`, `web/src/features/landing/**`, `web/src/features/order/**`, `web/src/features/portfolio/**`, `web/src/features/key-wizard/**`, `web/src/public-mode/session.ts`, `web/e2e/**`, `deploy/multiuser/Caddyfile`, `docs/vault.md`, `docs/direct-trading.md` | 순차(트랙 안), 병렬 |
| `accumulate` | acc-1: 판단·일정 코어를 sans-IO 크레이트로(`crates/accumulate-core`) → acc-2: `api` 회차 선점과 `origin: app` 실행 기록 → acc-3: 워커 예약 실행과 앱 안 모으기 페이지 | acc-3 ← web-3, kis-3 | `crates/accumulate-core/**`, `crates/api/src/accumulate.rs`, `crates/api/tests/accumulate*.rs`, `web/src/accumulate-engine/**`, `web/src/features/accumulate-page/**`, `web/src/features/page-rail/**`, `Cargo.toml`·`Cargo.lock`(크레이트 등록) | 순차(트랙 안), 병렬 |

**트랙 사이 겹침 확인.** 여섯 touch-set은 앞부분이 겹치지 않는다. 이음매는 셋이다. ① `crates/api/src/app.rs`·`lib.rs`의 등록 한 줄씩(login-1). acc-2는 이미 있는 `accumulate.rs` 안에서만 고쳐 등록 줄을 건드리지 않는다. ② 워커의 모으기 등록 자리는 web-3이 빈 훅으로 만들고 acc-3은 `web/src/accumulate-engine/**`만 채운다(`web/src/vault/**`를 건드리지 않는다). ③ `Cargo.toml`·`Cargo.lock`은 acc-1만 선언한다. kis 트랙이 새 의존을 더해 `Cargo.lock`이 바뀌면 오케스트레이터가 kis-1을 acc-1 앞에 둔다.

**다른 진행 중 작업과의 겹침(오케스트레이터가 순서를 정한다).** `crates/api/src/app.rs`(public-open-sqlite, serving-consolidation, operator-parity), `deploy/multiuser/Caddyfile`(serving-consolidation X3이 Caddy를 없애면 금고 CSP는 edge 모듈 한 곳으로 간다. web-2가 그 뒤라면 touch-set의 Caddyfile을 edge의 CSP 파일로 바꾼다), `crates/server/src/engine_host.rs`(운영자 은퇴 트랙이 건드리면 kis-2와 순서).

**승인 뒤 실행할 선언.**

```sh
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task desktop-web-engine \
  --track adr:1 --track shell:5 --track login:1 --track kis-engine:3 --track web-app:3 --track accumulate:3 \
  --track-touch adr='docs/adr/**,GLOSSARY.md,docs/desktop-engine.md,docs/plans/desktop-app.md' \
  --track-touch shell='desktop/**,docs/desktop-builds.md,docs/desktop-release.md,docs/desktop-performance.md' \
  --track-touch login='crates/api/src/app_login.rs,crates/api/tests/app_login.rs,docs/public-operations.md' \
  --track-touch kis-engine='crates/kis-core/**,crates/direct-engine/**,crates/engine-wasm/**,crates/broker-core/**,crates/server/src/engine_host.rs,docs/engine-core.md' \
  --track-touch web-app='web/src/shell/**,web/src/vault/**,web/src/vault-client/**,web/src/gateway/**,web/src/feed/**,web/src/features/landing/**,web/src/features/order/**,web/src/features/portfolio/**,web/src/features/key-wizard/**,web/src/public-mode/session.ts,web/e2e/**,deploy/multiuser/Caddyfile,docs/vault.md,docs/direct-trading.md' \
  --track-touch accumulate='crates/accumulate-core/**,crates/api/src/accumulate.rs,crates/api/tests/accumulate*.rs,web/src/accumulate-engine/**,web/src/features/accumulate-page/**,web/src/features/page-rail/**,Cargo.toml,Cargo.lock'
```

Q의 답이 권장과 다르면 표가 바뀐다. Q1이 B면 shell·web-app·login을 다시 짠다. Q3이 B면 kis-engine에 step이 둘 는다. Q6이 B면 accumulate 트랙이 사라진다. Q9가 B면 삭제 트랙이 하나 는다.

**시험 규칙.** 한투·키움 시험은 모두 주입한 합성 서버로 한다(다리의 가는 곳은 시험 빌드에서만 주입). 부하 재현은 지연 주입과 가짜 시계로 한다. 화면 문구는 `web/src/lib/publicCopy.ts`의 금지 낱말 검사를 지난다.

## 9. 출처

조사일 2026-12-07. 조사 에이전트가 읽은 원문이다.

**웹뷰 기능**

- WebView2와 Edge의 다른 점: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/browser-features
- WebView2 프로세스 모델(같은 자료 폴더는 브라우저 프로세스를 함께 쓴다): https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-model
- WebView2 자료 폴더: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder
- WebView2 Evergreen 배포: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/evergreen-vs-fixed-version , https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution
- Safari 16.0 SharedWorker: https://developer.apple.com/documentation/safari-release-notes/safari-16-release-notes , https://webkit.org/blog/13152/webkit-features-in-safari-16-0/
- Safari 15.4 Web Locks: https://developer.apple.com/documentation/safari-release-notes/safari-15_4-release-notes
- WebKit 저장소 정책(쿼터, 교차 출처 프레임 파티션): https://webkit.org/blog/14403/updates-to-storage-policy/
- WebKit 추적 방지(7일 삭제): https://webkit.org/tracking-prevention/
- WebKitGTK NEWS: https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebKit/gtk/NEWS
- MDN SharedWorker, Web Locks: https://developer.mozilla.org/en-US/docs/Web/API/SharedWorker , https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API
- Chromium 저장소 파티셔닝: https://developers.google.com/privacy-sandbox/cookies/storage-partitioning
- Tauri 웹뷰 판: https://v2.tauri.app/reference/webview-versions/

**Tauri 2**

- 설정 스키마(`WebviewUrl`, `additionalBrowserArgs`, `useHttpsScheme`, `dataDirectory`): https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-schema-generator/schemas/config.schema.json
- capabilities와 원격 출처: https://github.com/tauri-apps/tauri-docs/blob/v2/src/content/docs/security/capabilities.mdx , https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/ipc/authority.rs
- 초기화 스크립트와 하위 프레임: https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/webview/mod.rs , https://github.com/tauri-apps/wry/blob/dev/src/lib.rs , https://github.com/tauri-apps/wry/blob/dev/src/webview2/mod.rs
- iframe IPC 응답 문제: https://github.com/tauri-apps/tauri/issues/6204
- 워커에서 IPC 불가: https://github.com/tauri-apps/tauri/issues/3308
- 워커·SharedWorker 열린 버그: https://github.com/tauri-apps/tauri/issues/15755 , https://github.com/tauri-apps/tauri/issues/15896
- 커스텀 프로토콜 출처 모양: https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/app.rs
- 커스텀 프로토콜 스트리밍 없음: https://github.com/tauri-apps/wry/issues/1022 , https://github.com/tauri-apps/wry/issues/1404
- iframe의 커스텀 프로토콜 요청(Windows): https://github.com/tauri-apps/wry/issues/949 , https://github.com/tauri-apps/tauri/issues/11505
- 사용자 등록 프로토콜은 로컬 취급: https://github.com/tauri-apps/tauri/issues/16653
- iframe 이동 훅의 플랫폼 차이: https://github.com/tauri-apps/wry/issues/1593
- opener·deep-link·single-instance·updater 문서: https://github.com/tauri-apps/tauri-docs/tree/v2/src/content/docs/plugin
- CSP는 묶은 자산에 붙는다: https://github.com/tauri-apps/tauri-docs/blob/v2/src/content/docs/security/csp.mdx , https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/protocol/tauri.rs

**브라우저 정책**

- 로컬 네트워크 접근(Chrome 142, 워커 규칙): https://developer.chrome.com/blog/local-network-access , https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Local_Network_Access
- WebView2의 LNA 상태: https://github.com/MicrosoftEdge/WebView2Announcements/issues/126
- WebView2 권한 종류(`LocalNetwork`, `LoopbackNetwork`): https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2permissionkind
- Edge 루프백 정책: https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/loopbacknetworkallowedforurls
- 혼합 콘텐츠와 신뢰할 수 있는 출처: https://w3c.github.io/webappsec-mixed-content/ , https://w3c.github.io/webappsec-secure-contexts/
- WebKit의 루프백 혼합 콘텐츠: https://bugs.webkit.org/show_bug.cgi?id=171934 , https://bugs.webkit.org/show_bug.cgi?id=279249
- Google OAuth 내장 웹뷰 정책: https://developers.google.com/identity/protocols/oauth2/policies , https://developers.google.com/identity/protocols/oauth2/native-app
- RFC 8252(7.3 루프백, 8.12 내장 사용자 에이전트): https://datatracker.ietf.org/doc/html/rfc8252
- `SameSite=Lax`과 교차 사이트 fetch: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie , https://web.dev/articles/samesite-cookies-explained

**문서에서 확인하지 못한 것(설계가 추정으로 쓴 곳)**

- macOS WKWebView에서 SharedWorker가 되는지의 직접 문장, ITP 7일 삭제가 WKWebView 앱에 걸리는지.
- WebKitGTK의 SharedWorker·Web Locks 도입 판.
- 같은 자료 폴더의 WebView2 창 둘이 SharedWorker 하나를 쓰는지(W8).
- Chromium이 https 페이지의 `ws://127.0.0.1`을 허용한다는 공식 문장(W3).
- Tauri(wry)가 WebView2의 `LoopbackNetwork` 권한 요청을 앱에 넘겨주는지(W3).
- 한투 포털의 CORS·평문 소켓 문장. 근거는 저장소의 2026-11-22 조사(ADR 0045)와 코드 상수(`crates/server/src/config.rs`)다.
- 네이버 로그인이 내장 웹뷰를 막는지.
