# 서버 PC 실서버 운영

실서버는 `https://retrading.io` 정문(`tikk-api`, `tikk-feed`)과 수집기이고, 집의 별도 PC("서버 PC")에서 돈다. 이 문서는 서버 PC의 준비, 수집기 유닛, 자료 위치, 배포를 다룬다. 나머지는 다음 문서에 있다.

- 정문 실행 파일·비밀값·`api` DB 백업과 복구·감시: [여러 사용자 서비스 배포](multiuser-deploy.md)
- 공개 입구(Caddy, DDNS, 방패 모드): [공개 입구](cloud-entry.md)
- 로그인·한도·운영자 역할: [공용 서비스 운영](public-operations.md)
- 수집기: [수집기 문서](hoga-collector.md)

운영자도 정문을 쓴다([ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md)). `vally-server`는 개발과 프리뷰에만 쓴다([개발·프리뷰 서버 운영](dev-preview-operations.md)).

이 문서의 자리표시는 다음과 같다. 실제 값은 저장소에 적지 않는다.

| 자리표시 | 뜻 |
|---|---|
| `<tailnet>` | tailnet의 MagicDNS 이름 |
| `<서버 PC>` | 개발 PC에서 ssh로 부르는 서버 PC의 이름 |
| `<서버 PC 사용자>` | 서버 PC에서 서비스를 돌리는 계정 |

`ssh`, `rsync`, `scp`는 개발 PC에서 `<서버 PC>`로 보낸다. 상대 경로(`~/…`)는 양쪽 모두 각 PC의 홈 기준이다.

## 구성

```
 브라우저·데스크톱 앱                 서버 PC
 ┌──────────────────┐        ┌───────────────────────────────────────────────┐
 │ retrading.io      │─https─▶│ Caddy 입구                                     │
 │ rt.retrading.io   │        │  ├─ retrading.io    → 웹 파일, tikk-api :8790   │
 │ vault.retrading.io│        │  ├─ rt.retrading.io → tikk-feed :8792           │
 └──────────────────┘        │  └─ vault.          → 금고 파일                 │
 개발 PC                      │ vally-collector ─ 수집 탭 소켓 ─▶ tikk-feed      │
 ┌──────────────────┐        │                 └ 공용 자료·조회 풀 ─▶ tikk-api  │
 │ deploy.py ──ssh───┼───────▶│ vally-screener·vally-etf·vally-financials·…      │
 │ 프리뷰 보기 ─https─┼─:8443─▶│ vally-dev (프리뷰, 모의 투자구분) :8082            │
 └──────────────────┘ tailnet └───────────────────────────────────────────────┘
```

- `tikk-api`와 `tikk-feed`는 루프백에서만 듣고, 바깥 요청은 Caddy 입구를 거친다.
- 증권사 키는 수집기에만 둔다. `tikk-feed`는 증권사에 접속하지 않고, 사용자 키는 서버로 오지 않는다([ADR 0082](adr/0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)).
- 저장소의 `vally-collector.service`는 수집 탭과 조회 풀을 켜지 않는다. `tikk-feed`가 시세를 받고 `tikk-api`가 조회 풀에 물으려면 `systemctl --user edit vally-collector.service` 드롭인의 `ExecStart=`에 `--hub-tap <폴더>`와 `--query-pool`을 더한다([허브 탭](hoga-collector.md#허브-탭)).
- Tailscale은 서버 관리(SSH)와 프리뷰(`8443`)에만 쓴다. Funnel(`tailscale funnel`)은 켜지 않는다. 켜면 공개 인터넷에 열린다.

## 서버 PC 준비

서버 PC에서 한다.

### Tailscale

`tailscale serve`를 sudo 없이 쓰도록 operator를 한 번 지정한다. 서버 PC의 sudo가 암호를 물으므로 사람이 서버 PC 터미널에서 한다.

```sh
sudo tailscale set --operator=<서버 PC 사용자>
```

### 배포 checkout과 빌드

```sh
mkdir -p ~/apps
git clone <저장소 주소> ~/apps/vallythevally
cd ~/apps/vallythevally
git checkout main
```

### 수집 데몬 재시작

수집 데몬은 장 전 준비부터 마감 정리가 끝날 때까지 돌고, 꺼지면 모든 키의 수집과 정리가 끊긴다([ADR 0026](adr/0026-collector-supervisor-collects-common-and-preferred-stocks.md)). 그래서 배포가 정문과 달리 데몬을 바로 재시작하지 않는다. 설치(`collector-install`)와 재시작(`collector-restart`)이 같은 판정(`collector-restart --check`)을 거친다. 수집 시간 밖이면 설치가 제자리 파일을 바로 바꾸고, 안이면 새 판을 옆 자리에만 둔다.

`collector restart-window`는 데몬이 쓰는 `ScheduleSettings`와 `Calendar`로 판정하고 한 줄을 출력한다(탭으로 나눈다). 달력은 네트워크 없이 데이터 폴더의 특일정보 캐시와 `calendar/overrides.json`만 읽는다.

| 지금 | 출력 | 배포 |
|---|---|---|
| 수집 시간(판단 시각 07:20부터 마감 시각 20:05 + 정리 여유 120분 = 22:05 전까지) 밖 | `now` | 바로 재시작 |
| 수집 시간 안인데 쉬는 날(주말, 공휴일, KRX 휴장일, 수정 파일의 임시 휴장) | `now` | 바로 재시작 |
| 수집 시간 안, 관측일, 마감 전이거나 `store/<오늘>/complete.json`이 없거나 `store/<오늘>.tmp/`가 남음 | `wait` + 오늘 마감 정리 여유가 끝나는 시각 | 예약 |
| 수집 시간 안인데 오늘이 쉬는 날인지 알 수 없음(특일정보 캐시가 없고 못 받는 해 등) | `wait` + 같은 시각 | 예약 |
| 마감 뒤이고 `complete.json`이 있고 `.tmp`가 없음 | `now` | 바로 재시작 |

- 정리가 실패해 `complete.json`이 끝내 없어도 정리 여유가 지나면 재시작한다.
- 그래서 `collector-install`은 수집 시간 안이면 제자리 파일을 건드리지 않고 새 판을 같은 폴더의 `<이름>.next`에만 둔다(`collector.next`, `vally-collector-alert-telegram.next`, 유닛 둘의 `.next`).
- 같은 날 배포를 다시 하면 `.next`는 마지막 판 하나만 남고(제자리와 같은 판이면 지운다) 예약도 하나다.
- 그래서 유닛은 재시작 직전에 옮기고 그때 `daemon-reload`를 한다.
- 데몬이 멈추는 데 오래 걸리면(유닛의 `TimeoutStopSec`) `VALLY_COLLECTOR_LOCK_SECONDS`를 올린다.
- 예약된 재시작이 실패하면 배포 출력에는 나오지 않으므로 `journalctl --user -u vally-collector-restart.service`와 데몬 경보로 본다.
- 예약은 `systemd-run`의 일회 타이머라 서버 PC가 재부팅되면 사라진다.
- 그래서 데몬 유닛은 `ExecStartPre=-%h/.local/bin/vally-collector-restart --before-start`로 시작 직전에 `.next`를 전부 옮긴다(`collector-install`이 이 스크립트를 `collector-restart`의 사본으로 늘 함께 설치한다).
- 그래도 자식과 데몬의 줄 JSON 프로토콜 버전(ADR 0026)이 호환되지 않게 바꾸는 배포는 마감 뒤에 한다.

Node와 pnpm은 fnm으로 깔려 있어 비대화형 ssh의 PATH에 없다(`bash -lc`에서만 보인다). cargo는 `~/.cargo/bin`에 있다. 배포 스크립트(`deploy/web-build`)는 fnm 설치 경로 `~/.local/share/fnm/node-versions/v<버전>/installation/bin`을 `VALLY_NODE_BIN`으로 받아 PATH에 넣는다. 버전은 `ls ~/.local/share/fnm/node-versions`로 확인한다.

최초 빌드는 배포와 같은 스크립트로 한다.

```sh
cd ~/apps/vallythevally
deploy/multiuser-build
deploy/collector-build
VALLY_NODE_BIN="$HOME/.local/share/fnm/node-versions/v<버전>/installation/bin" deploy/web-build
```

비대화형 셸에서 같은 명령이 돌아야 배포가 된다. 다음이 모두 경로를 찾는지 확인한다(`<버전>`은 위에서 확인한 값).

```sh
ssh -o BatchMode=yes <서버 PC> 'PATH="$HOME/.local/share/fnm/node-versions/v<버전>/installation/bin:$PATH" sh -c "node --version && pnpm --version"'
ssh -o BatchMode=yes <서버 PC> 'PATH="$HOME/.cargo/bin:$PATH" cargo --version'
```

### systemd 사용자 서비스

서버 PC의 `tikk-api`·`tikk-feed`는 사용자 유닛이고 그 유닛 파일은 저장소에 없다. 저장소의 `deploy/multiuser/tikk-api.service`와 `tikk-feed@.service`는 시스템 유닛이다([여러 사용자 서비스 배포](multiuser-deploy.md)). 배포의 `multiuser-install`은 유닛을 설치하지 않고 재시작만 하므로 새 서버 PC에서는 두 유닛을 먼저 만들어 둔다. 수집기 유닛 가운데 전제 조건이 없는 것은 배포의 `collector-install`이 설치하고, 나머지는 아래 "첫 설치" 절을 따른다.

사용자 서비스가 로그아웃 뒤와 재부팅 뒤에도 돌도록 linger를 켠다.

```sh
sudo loginctl enable-linger <서버 PC 사용자>
loginctl show-user <서버 PC 사용자> --property=Linger
```

두 번째 명령이 `Linger=yes`를 보여야 한다.

### 공용 자료 키 배정표

수집 데몬이 공용 자료를 만들 `rest` 키와 일의 배정은 서버 PC의 `~/.config/vally/collector-shared.json`에 둔다([형식과 예시](collector-shared-data.md#키-배정표)). 유닛의 `VALLY_SHARED_CONFIG`가 이 경로이고 `--shared-config`로 넘어간다. 권한은 600으로 두고 비밀값은 적지 않는다(키 이름과 한도만 있다). 파일이 없으면 공용 자료 일은 돌지 않는다.

- 데몬은 매일 07:35에 이 파일을 다시 읽으므로 배정을 바꾸는 데 재시작이 필요 없고 바뀐 배정은 그날 07:55에 뜨는 자식부터 쓴다. 읽지 못하면 직전 배정으로 돌고 상태 API에 경보가 난다.
- `rest` 키는 `collector-keys.json`(형식 버전 2, `role: rest`)에 적는다. 한투 키는 다른 프로세스나 기기가 쓰는 키와 달라야 한다.
- 한도 확인(ADR 0035의 미확인 사항) 전에는 `rest` 키마다 `total_per_second: 5`를 켠 배정으로 돈다. 확인 방법은 [키별 TR 사용량](collector-shared-data.md#키별-tr-사용량)의 B5 규칙이고 줄은 `~/vally-data/hoga/usage/<날짜>.jsonl`에 남는다.

### 재무 유닛 첫 설치

재무자료는 수집기의 별도 프로세스 `collector financials run`이 모은다([수집기 문서](hoga-collector.md#재무-프로세스), [ADR 0046](adr/0046-financials-are-collected-by-the-collector-and-the-server-only-reads-them.md)). `collector-install`은 전제 키 파일이 필요한 `vally-financials.service`는 이미 설치된 경우만 바꾸므로 처음 설치는 손으로 한다. 새 `collector`가 `~/.local/bin/collector`에 들어간 뒤여야 한다. 수집 시간 안에 배포했으면 마감 뒤 데몬 재시작이 `.next`를 옮긴 다음에 한다. OpenDART 키 파일(`~/.config/vally/opendart-key`, 권한 600)이 먼저 있어야 한다.

```sh
cp ~/apps/vallythevally/deploy/systemd/vally-financials.service ~/.config/systemd/user/
systemd-analyze --user verify ~/.config/systemd/user/vally-financials.service
systemctl --user daemon-reload
systemctl --user enable --now vally-financials.service
systemctl --user is-active vally-financials.service
~/.local/bin/collector financials status
```

- 첫 설치 뒤에는 배포(`scripts/deploy.py`)의 `collector-install`이 이 유닛도 저장소 판으로 바꾼다. 수집 시간 안이면 `.next`에 두고 마감 뒤 `collector-restart`가 옮긴다.
- 값을 바꿀 때는 유닛 파일이 아니라 `systemctl --user edit vally-financials.service`의 드롭인에 둔다.
- 데몬이 재시작되면 `PartOf=` 때문에 이 유닛도 함께 다시 뜬다. 혼자 다시 띄울 때는 `systemctl --user restart vally-financials.service`다. 수집은 일지로 이어진다.
- 종료 코드 2(인수 오류, 키 파일 권한·내용, 쓰기 잠금을 못 쥠)는 다시 띄우지 않는다. `journalctl --user -u vally-financials.service`로 이유를 본다.

### 조건검색 유닛 첫 설치

조건검색 저장소(`screener.duckdb`)는 수집기의 별도 프로세스 `collector screener run`이 갱신하고 사본(`screener-copy.duckdb`)을 내보낸다([수집기 문서](hoga-collector.md#조건검색-프로세스), [ADR 0075](adr/0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md)). `collector-install`은 조회 풀 전제가 필요한 `vally-screener.service`는 이미 설치된 경우만 바꾸므로 처음 설치는 손으로 한다. 새 `collector`가 `~/.local/bin/collector`에 들어간 뒤여야 하며(수집 시간 안에 배포했으면 마감 뒤 데몬 재시작이 `.next`를 옮긴 다음), 감독 데몬에 `--query-pool`이 켜져 있고 `screener.duckdb`를 쓰는 다른 프로세스가 없어야 한다.

```sh
cp ~/apps/vallythevally/deploy/systemd/vally-screener.service ~/.config/systemd/user/
systemd-analyze --user verify ~/.config/systemd/user/vally-screener.service
systemctl --user daemon-reload
systemctl --user enable --now vally-screener.service
systemctl --user is-active vally-screener.service
~/.local/bin/collector screener status
```

- 첫 설치 뒤에는 배포(`scripts/deploy.py`)의 `collector-install`이 이 유닛도 저장소 판으로 바꾼다. 수집 시간 안이면 `.next`에 두고 마감 뒤 `collector-restart`가 옮긴다.
- 값을 바꿀 때는 유닛 파일이 아니라 `systemctl --user edit vally-screener.service`의 드롭인에 둔다.
- 데몬이 재시작되면 `PartOf=` 때문에 이 유닛도 함께 다시 뜬다. 혼자 다시 띄울 때는 `systemctl --user restart vally-screener.service`다. 갱신은 목표일 비교와 재조회 큐로 이어진다.
- 종료 코드 2(인수 오류, 쓰기 잠금을 못 쥠)는 다시 띄우지 않는다. `journalctl --user -u vally-screener.service`로 이유를 본다.

### ETF 유닛 첫 설치

ETF 원자료(구성내역 PDF와 상장좌수)는 수집기의 별도 프로세스 `collector etf run`이 장 마감 뒤에 모은다(`crates/collector/src/etf/`). `collector-install`은 키 파일 전제가 필요한 `vally-etf.service`는 이미 설치된 경우만 바꾸므로 처음 설치는 손으로 한다. 새 `collector`가 `~/.local/bin/collector`에 들어간 뒤여야 하며(수집 시간 안에 배포했으면 마감 뒤 데몬 재시작이 `.next`를 옮긴 다음), 거래소 자료 키 파일(`~/.config/vally/krx-api-key`, 권한 600)이 준비되고 `~/vally-data/server/etf-pdf`·`etf-shares`에 쓰는 다른 프로세스가 없어야 한다.

```sh
cp ~/apps/vallythevally/deploy/systemd/vally-etf.service ~/.config/systemd/user/
systemd-analyze --user verify ~/.config/systemd/user/vally-etf.service
systemctl --user daemon-reload
systemctl --user enable --now vally-etf.service
systemctl --user is-active vally-etf.service
```

- 첫 설치 뒤에는 배포(`scripts/deploy.py`)의 `collector-install`이 이 유닛도 저장소 판으로 바꾼다. 수집 시간 안이면 `.next`에 두고 마감 뒤 `collector-restart`가 옮긴다.
- 값을 바꿀 때는 유닛 파일이 아니라 `systemctl --user edit vally-etf.service`의 드롭인에 둔다.
- 실시간 수집 유닛(`vally-collector.service`)과 별개 프로세스이며 `CPUWeight=20`, `IOWeight=20`으로 낮게 둔다. `PartOf=vally-collector.service`로 데몬 재시작 시 함께 다시 뜬다.
- 종료 코드 2(인수 오류, 키 파일 권한·내용 오류)는 다시 띄우지 않는다. `journalctl --user -u vally-etf.service`로 이유를 본다.

### 추천 테마 동기화 유닛 첫 설치

추천 테마 동기화는 `collector sync-recommended-themes`(`crates/collector/src/shared/move_reasons/sync.rs`)가 `tikk-api`의 `/internal/v1/heatmap/catalog`를 읽어 `~/vally-data/hoga/shared/recommended-themes.json`에 쓴다. `collector-install`은 토큰 설정 전제가 필요한 `vally-recommended-themes.service`·`vally-recommended-themes.timer`를 이미 설치된 경우만 바꾸므로 처음 설치는 손으로 한다. 새 `collector`가 `~/.local/bin/collector`에 들어간 뒤여야 하며, `~/.config/vally/recommended-themes.env`(권한 600)에 `TIKK_API_CATALOG_TOKEN`만 따로 담아 둔다(`tikk-api.env`의 다른 비밀값은 넘기지 않는다).

```sh
cp ~/apps/vallythevally/deploy/systemd/vally-recommended-themes.service ~/apps/vallythevally/deploy/systemd/vally-recommended-themes.timer ~/.config/systemd/user/
systemd-analyze --user verify ~/.config/systemd/user/vally-recommended-themes.service ~/.config/systemd/user/vally-recommended-themes.timer
systemctl --user daemon-reload
systemctl --user start vally-recommended-themes.service
systemctl --user enable --now vally-recommended-themes.timer
```

- 첫 설치 뒤에는 배포(`scripts/deploy.py`)의 `collector-install`이 두 유닛도 저장소 판으로 바꾼다. 수집 시간 안이면 `.next`에 두고 마감 뒤 `collector-restart`가 옮긴다.
- 주소(`TIKK_API_URL`)나 옵션을 바꿀 때는 유닛 파일이 아니라 `systemctl --user edit vally-recommended-themes.service` 드롭인이나 `~/.config/vally/recommended-themes.env`에 둔다.

## 자료와 상태 파일

| 경로 | 내용 | 쓰는 쪽 |
|---|---|---|
| `~/vally-data/tikk-api/api.db` | 계정·문서·감사·주문 장부([백업과 복구](multiuser-deploy.md#api-db-백업과-복구)) | `tikk-api` |
| `~/vally-data/tikk-web/` | 공개 웹 파일 | `deploy/multiuser-install` |
| `~/vally-data/tikk-caddy/` | 입구 인증서와 설정 | Caddy |
| `~/vally-data/hoga/` | 수집 원본, 공용 자료(`shared/`), 배정(`plan/`) | `vally-collector`, `vally-history`, `vally-logo`(`shared/symbol-logos/`), `vally-us-futures`(`shared/us-index-futures/`, `shared/us-spot-indices/`), `vally-market-calendar`(`shared/market-calendar/`), `vally-recommended-themes`(`shared/recommended-themes.json`), `retrading-theme` 스킬(`shared/leading-sectors/`, `retrading-sectors.timer`가 쓰는 `shared/leading-sectors-intraday/`와 `shared/leading-sectors-answers/`), `retrading-story` 스킬(`shared/stock-stories/`), `retrading-brief` 스킬(`shared/market-briefs/`) |
| `~/vally-data/hoga/shared/stock-stories/stories.db` | 종목 분석 이야기. 종목과 기준일마다 한 행. `deploy/backup`이 백업하지 않는다. 이야기를 쓴 PC의 `~/.local/state/vallythevally/stories/`에 원본이 남아 있으면 날짜마다 다시 올려 되살린다. 원본이 없으면 지난 이야기는 되살릴 수 없다 | `retrading-story` 스킬의 `publish` 명령 |
| `~/vally-data/hoga/shared/market-briefs/` | 시황. 날짜와 시각마다 파일 하나(`20261230-16.json`). `deploy/backup`이 백업하지 않는다. 시황을 쓴 PC의 `~/.local/state/vallythevally/briefs/`에 원본이 남아 있으면 다시 올려 되살린다 | `retrading-brief` 스킬의 `publish` 명령 |
| `~/vally-data/server/screener.duckdb`, `screener-copy.duckdb` | 조건검색 저장소와 읽기 전용 사본 | `vally-screener` |
| `~/vally-data/server/financials.db` | 재무 DB. 수십 GB | `vally-financials` |
| `~/vally-data/server/etf-pdf/`, `etf-shares/` | ETF 원자료 | `vally-etf` |
| `~/vally-data/server/vally.db` | 운영에서 내린 `vally-server`의 사용자 DB. 배포의 `backup` 단계가 원본으로 읽으므로 지우면 배포가 멈춘다. 새 서버 PC에는 이 파일이 없어 첫 배포가 `backup` 단계에서 멈춘다 | 없음 |
| `~/vally-data/tikk-theme/` | 뉴스 제목으로 테마를 고르는 단어 목록과 고치기 전 사본(`backups/`) | `retrading-theme` 스킬의 `words` 명령 |
| `~/vally-data/backups/` | 백업 | `deploy/backup` |
| `~/.config/vally/` | 설정과 비밀값(`collector-keys.json`, `collector-shared.json`, `opendart-key`, `krx-api-key`, `holiday-service-key`, `telegram`, `tikk-api.env`, `tikk-entry.env`, `tikk-ops.env`, `tikk-offsite`, `cloudflare-dns.env`, `warm.env`, `warm-r2`, `warm-r2-read`, `recommended-themes.env`, `claude-token.env`)과 수집 키 파일(`collector-keys.json`의 `secret_file`이 가리키는 `collect-01.env` 등) | 사람 |
| `~/.local/state/vallythevally/collector/` | 수집기 상태 | `vally-collector` |

비밀값 파일의 규칙:

- 파일째 다룬다. `cat`, `diff`, `grep`, 로그 출력으로 내용을 보지 않는다.
- 권한이 600인지 `stat`로만 확인한다.
- 커밋하거나 이슈·PR·메신저에 적지 않는다.

## 배포

개발 PC에서 `python3 scripts/deploy.py`로 `origin/main`을 서버 PC에 배포한다. 사람이 직접 실행할 때만 배포한다(머지로 자동 배포하지 않는다).

```sh
python3 scripts/deploy.py --dry-run                # 확인과 계획만 보이고 아무것도 바꾸지 않는다
python3 scripts/deploy.py --prebuild               # 서버 빌드 폴더에서 빌드만 한다. 전체 e2e와 동시에 돌린다
python3 scripts/deploy.py --confirm <대상 커밋 앞 7자 이상>   # 실제 배포
```

1. **대상**: `origin/main`의 끝 커밋.
2. **조건**: 그 커밋의 PR CI(`ci-ok`)가 초록이고, 개발 PC의 깨끗한 checkout을 그 커밋에 두고 돌린 **전체 e2e**(`python3 scripts/web.py e2e`, 옵션은 `--workers` 정도만)가 통과했어야 한다. 기록은 `target/web-runs/e2e-*/manifest.json`의 커밋·깨끗함·상태·명령으로 판정하고, `--quick`·`--changed`·spec 지정·`--grep`·`--shard` 실행은 세지 않는다. 다른 위치의 기록은 `--e2e-runs <폴더>`로 준다. 전체 e2e를 돌린 뒤 시험 코드(`web/e2e/`)만 바뀌었으면 전체를 다시 돌리지 않는다. `--dry-run`이 알려 주는 spec(그 실행에서 실패한 것, 바뀐 것, 바뀐 fixture를 쓰는 것)을 대상 커밋의 깨끗한 checkout에서 한 번에 돌려 통과하면 된다. 시험 파일을 지우거나 이름을 바꿨을 때, 정적 호스트·보고기·Playwright 설정이 쓰는 파일이 바뀌었을 때, 앞의 전체 실행이 끝까지 돌지 않았을 때는 전체를 다시 돌린다. 판정은 `scripts/deploy.py`의 `confirm_e2e`가 하고, 이유는 [ADR 0133](adr/0133-test-only-changes-reuse-the-last-full-e2e-run.md)에 있다.
3. **서버 확인**: ssh로 닿는지, 서버 checkout에 커밋하지 않은 변경이 없는지, 지금 HEAD에서 대상으로 앞으로만 갈 수 있는지 본다. 되돌리기는 이전 커밋을 다시 배포하지 않고 revert PR을 머지해 배포한다([여러 사용자 서비스 배포](multiuser-deploy.md#배포-되돌리기)).
4. **단계**: 빌드 폴더(`build_cwd`)를 대상으로 맞춰 1~3을 돌리고, 서버 checkout을 대상으로 맞춘 뒤(`main`에서 앞으로만) 4~8을 돌린다. 한 단계가 실패하면 그 자리에서 멈춘다. 빌드가 실패하면 서버 checkout과 실서버는 그대로다. 끝나면 `check_url`이 200인지 본다.
5. **버전과 업데이트 글**: 버전은 한국 날짜(`2027.1.2`, 같은 날 두 번째는 `2027.1.2.2`)이고 `VALLY_APP_VERSION`으로 화면 빌드에 넘긴다. 배포가 끝나면 대상 커밋에 `v<버전>` 태그를 올리고, 지난 버전 뒤에 머지된 PR로 쓴 업데이트 글을 공개한다. 글은 `scripts/release_notes.py`가 개발 PC의 `claude` 로그인으로 쓰고, `--dry-run`이 먼저 보여 준다. 앞의 세 개에는 2번의 전체 e2e가 찍은 그림(`release-scene-*.jpg`)이 들어간다. 고치려면 그때 나온 `target/release-notes/<범위>/`의 `note.json`이나 그림 파일을 바꾼 뒤 같은 폴더에서 배포한다. 모습은 그 폴더의 `preview.html`로 본다. 글은 개발 PC의 `~/.config/vally/catalog-token`(권한 600)에 있는 `TIKK_API_CATALOG_TOKEN` 값으로 서버 안에서 보낸다. 둘 중 하나가 실패하면 "주의" 줄만 남기고 배포는 성공으로 끝난다. 글을 쓰지 못하면 PR 제목으로 초안만 남고, 초안은 운영 화면의 공지·메시지 > 업데이트에서 올려야 사용자에게 보인다. 공개한 글도 거기서 고치거나 거둔다. 이유는 [ADR 0164](adr/0164-big-updates-are-told-once-in-the-middle-and-versions-are-deploy-dates.md)에 있다.

| 순서 | 단계 | 하는 일 |
|---|---|---|
| 1 | `deploy/multiuser-build` | `tikk-api`·`feed-hub` release 빌드 |
| 2 | `deploy/web-build` | 화면 빌드 |
| 3 | `deploy/collector-build` | 수집기 빌드 |
| 4 | `deploy/backup` | `vally.db` 백업(`api.db`가 있으면 그 스냅샷도) |
| 5 | `deploy/release-copy` | 빌드 폴더의 실행 파일과 `web/dist`를 서버 checkout으로 옮김 |
| 6 | `deploy/collector-install` | 수집기 실행 파일·유닛 맞춤(수집 시간 안이면 `.next`) |
| 7 | `deploy/multiuser-install` | 공개 웹 폴더 맞춤, `tikk-api`·`tikk-feed` 재시작, 입구 응답 확인 |
| 8 | `deploy/collector-restart` | 수집 시간 밖이면 바로, 안이면 마감 뒤로 예약해 재시작 |

`vally-server`는 배포하지 않는다. 모든 단계에 `VALLY_DEPLOY_OPERATOR_SERVER=off`, 버전 `VALLY_APP_VERSION`, 대상 커밋 `VALLY_DEPLOY_SHA`, 빌드 폴더 `VALLY_DEPLOY_BUILD_DIR`을 넘긴다. `multiuser-build`와 `collector-build`는 `VALLY_DEPLOY_SHA`가 빌드 폴더 HEAD와 다르면 멈추고, `release-copy`는 빌드 폴더와 서버 checkout 가운데 하나라도 다르면 멈춘다.

`--prebuild`는 위의 **서버 확인** 뒤에 표의 1~3단계만 돌고 끝난다. CI와 e2e 조건을 보지 않으며 서버 checkout, 실행 중인 서비스, 공개 웹 폴더를 바꾸지 않는다. 전체 e2e가 통과한 뒤 같은 커밋을 `--confirm`으로 배포하면 끝난 빌드를 다시 쓴다. e2e가 실패해 새 커밋을 배포할 때는 `--prebuild`를 다시 돌리면 바뀐 부분만 빌드한다. 빌드 폴더를 나눈 이유는 [ADR 0126](adr/0126-releases-are-built-in-a-separate-server-checkout.md)에 있다.

출력은 화면과 `target/deploy-logs/<시각>-<dry-run|prebuild|deploy>.log`에 함께 남는다.

### 스크립트와 환경 변수

`deploy/server-build`, `deploy/server-install`, `deploy/restart`는 `vally-server`용이고 `scripts/deploy.py`가 부르지 않는다.

| 스크립트 | 환경 변수(기본값) |
|---|---|
| `deploy/server-build` | `VALLY_CARGO_BIN`(`$HOME/.cargo/bin`): PATH 앞에 더할 cargo 폴더. `VALLY_BUILD_JOBS`(`4`): `CARGO_BUILD_JOBS` |
| `deploy/server-install` | `VALLY_SYSTEMD_USER_DIR`(`${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user`), `VALLY_DEPLOY_OPERATOR_SERVER`(`on`\|`off`, 기본 `on`) |
| `deploy/web-build` | `VALLY_NODE_BIN`(필수): node와 pnpm이 있는 폴더로, `~` 없는 절대 경로다. 없거나 그 폴더에 `pnpm`이 없으면 0이 아닌 코드로 멈추고 찾는 법을 알린다. `VALLY_CARGO_BIN`, `VALLY_BUILD_JOBS`는 위와 같다 |
| `deploy/collector-build` | `VALLY_CARGO_BIN`, `VALLY_BUILD_JOBS`: `server-build`와 같다 |
| `deploy/collector-install` | `VALLY_COLLECTOR_BIN_DIR`(`$HOME/.local/bin`), `VALLY_SYSTEMD_USER_DIR`(`${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user`). 판정에는 재시작 단계와 같은 `VALLY_DATA`, `VALLY_COLLECTOR_SCHEDULE_ARGS`, `VALLY_COLLECTOR_FINALIZE_MINUTES`를 쓴다 |
| `deploy/collector-restart` | `VALLY_COLLECTOR_SERVICE`(`vally-collector.service`), `VALLY_COLLECTOR_BIN`(`$HOME/.local/bin/collector`), `VALLY_DATA`(`$HOME/vally-data/hoga`): 유닛의 `VALLY_DATA`와 같아야 한다. `VALLY_KEYS`(`$HOME/.config/vally/collector-keys.json`), `VALLY_SHARED_CONFIG`(`$HOME/.config/vally/collector-shared.json`), `VALLY_STATE`(`$HOME/.local/state/vallythevally/collector`): `--check`의 공용 자료 검사가 읽는 경로로 유닛과 같아야 한다. `VALLY_COLLECTOR_SCHEDULE_ARGS`(비어 있음): 유닛 `ExecStart=`에 `--judge-at`·`--plan-at`·`--launch-at`·`--close-at`을 적었다면 같은 인수. `VALLY_COLLECTOR_FINALIZE_MINUTES`(`120`): 마감 시각 뒤 정리를 기다리는 분. `VALLY_COLLECTOR_STABLE_SECONDS`(`10`, 1 이상 600 이하의 정수이고 아니면 재시작 전에 종료 코드 2로 실패. `00600`처럼 앞의 0은 값으로 센다), `VALLY_SYSTEMD_USER_DIR`(설치 단계와 같다), `VALLY_COLLECTOR_LOCK_SECONDS`(`120`, 1 이상 3600 이하의 정수이고 소수나 문자면 재시작 전에 종료 코드 2로 실패. 앞의 0은 값으로 센다. 설치 단계도 파일을 바꾸기 전에 `collector-restart --validate`로 이 값과 `VALLY_COLLECTOR_STABLE_SECONDS`를 검사하고 잘못되면 그 이름을 담은 한 줄과 종료 코드 2로 끝난다. 재시작 잠금의 대기는 여기에 확인 시간을 더한 값이다. `--promote`·`--retry-reload`·`--before-start`도 잠금을 잡기 전에 같은 규칙으로 검사하고 아니면 파일을 옮기거나 `systemctl`을 부르지 않고 종료 코드 2로 끝난다) |
| `deploy/release-copy` | `VALLY_DEPLOY_BUILD_DIR`(필수): 빌드 폴더. `VALLY_DEPLOY_SHA`(필수): 대상 커밋 |
| `deploy/backup` | `VALLY_DATA_DIR`(`$HOME/vally-data`): 원본 `server/vally.db`, 보관 폴더 `backups/`. `VALLY_BACKUP_KEEP`(`30`): 1 이상 |
| `deploy/restart` | `VALLY_SERVICE`(`vally-server.service`), `VALLY_HEALTH_URL`(`http://127.0.0.1:8080/api/system/market-source`), `VALLY_RESTART_WAIT`(`120`초, 1 이상의 정수. 아니면 재시작 전에 멈춘다), `VALLY_DEPLOY_OPERATOR_SERVER`(`on`\|`off`, 기본 `on`) |

Node와 pnpm은 fnm으로 깔려 있어 비대화형 ssh의 PATH에 없다. `ls ~/.local/share/fnm/node-versions`로 버전을 찾고 `~/.local/share/fnm/node-versions/v<버전>/installation/bin`을 배포 설정 `env`의 `VALLY_NODE_BIN`으로 넣는다.

### 배포 설정

개발 PC의 `~/.config/vally/deploy.json`(권한 600, 저장소에 넣지 않는다)이다. `<...>`는 자리 표시 값이다.

```json
{
  "host": "<사용자>@<서버 PC 주소>",
  "cwd": "<서버 PC 홈>/apps/vallythevally",
  "env": {"VALLY_NODE_BIN": "<서버 PC 홈>/.local/share/fnm/node-versions/v<버전>/installation/bin"},
  "check_url": "https://<공개 주소>/"
}
```

- `build_cwd`는 서버 PC의 빌드 폴더다. 적지 않으면 `cwd` 뒤에 `-build`를 붙인 폴더를 쓴다. 없으면 첫 빌드가 `cwd`의 git worktree로 만들고, `target`이 비어 있어 그 빌드는 오래 걸린다. `cwd`와 같은 폴더는 거절한다.
- `env`는 서버에서 모든 단계에 넘긴다. 위 표의 스크립트 환경 변수를 여기에 더한다.
- `collector-restart`의 제한(400초)은 최악을 덮는다. 다른 재시작을 기다리는 시간(확인 시간 + `VALLY_COLLECTOR_LOCK_SECONDS`)에 자기 승격(최대 `VALLY_COLLECTOR_LOCK_SECONDS`), `systemctl restart`(데몬 유닛의 `TimeoutStopSec` 120초까지), 확인 시간이 더해진다. 기본값(확인 10초, 잠금 120초)이면 최대 380초다.
- `collector-build`는 `multiuser-build`와 같은 `target/`을 쓰지만 기능을 줄여 `server`를 쓰므로 일부를 다시 컴파일한다. 첫 배포는 오래 걸린다.

### Tailscale SSH 위험

서버 PC는 Tailscale SSH가 켜져 있다. tailnet ACL의 SSH 규칙이 `check`이면 몇 시간마다 브라우저 재인증을 요구해, 사람이 없는 배포의 ssh가 멈춘다. 첫 배포 전에 확인한다.

```sh
ssh -o BatchMode=yes <서버 PC> true
```

바로 끝나면 된다. 인증을 요구하는 안내가 나오거나 실패하면 ACL의 해당 규칙 `action`을 `accept`로 바꿀지 사용자에게 묻는다. 직접 ACL을 바꾸지 않는다.

## 모의 서버

개발 PC의 모의 서버(`127.0.0.1:8081`)는 그대로 둔다. 개발과 시험에 쓰고 모의 키라 수집기의 키와 부딪히지 않는다. 띄우는 법은 [키움 모의투자 서버 띄우기](kiwoom-mock-trading.md)에 있다. `mock/` 데이터와 모의 설정은 서버 PC로 옮기지 않는다.
