# 개발·프리뷰 서버 운영

`vally-server`를 로컬 개발과 서버 PC 프리뷰에서 띄우는 절차다. 실서버는 `retrading.io` 정문(`tikk-api`, `tikk-feed`)과 수집기이고 [서버 PC 실서버 운영](server-operations.md)이 다룬다. 실제 tailnet 이름과 IP 주소는 저장소에 적지 않는다.

이 문서의 자리표시는 다음과 같다.

| 자리표시 | 뜻 |
|---|---|
| `<tailnet>` | tailnet의 MagicDNS 이름 |
| `<서버 PC>` | 개발 PC에서 ssh로 부르는 서버 PC 이름 또는 `사용자@호스트` |
| `<사용자>` | 서버 PC에서 서비스를 돌리는 계정 |

## 세 계층 구성

| 계층 | 실행 위치 | 서비스·명령 | 듣는 주소 | 투자구분 | 데이터 경로 | 접속 주소 |
|---|---|---|---|---|---|---|
| 로컬 개발 | 개발 PC | `python3 scripts/dev.py serve` | `127.0.0.1:8082` | `mock` | `~/vally-data/dev-local` | `http://127.0.0.1:5173` (HMR), `http://127.0.0.1:8082` |
| 서버 PC 프리뷰 | 서버 PC | `vally-dev.service` (`scripts/dev-preview.sh`) | `127.0.0.1:8082` | `mock` | `~/vally-data/dev` + 읽기 전용 공용 자료 | `https://server.<tailnet>.ts.net:8443` |
| 실서버 | 서버 PC | `tikk-api`, `tikk-feed`, 수집기 유닛 | 루프백(`tikk-api` 8790, `tikk-feed` 8792), 입구는 Caddy | 수집기 키 `real` | `~/vally-data/tikk-api`, `~/vally-data/hoga`, `~/vally-data/server` | `https://retrading.io` |

로컬 개발과 서버 PC 프리뷰는 모두 모의 투자구분(`VALLY_KIWOOM_ENV=mock`)으로만 뜬다. 실서버 서비스는 건드리지 않는다.

## 로컬 개발

### 서버와 웹 HMR 함께 띄우기

개발 PC 저장소 루트에서 한 줄로 백엔드와 Vite HMR 서버를 띄운다.

```sh
python3 scripts/dev.py serve
```

주요 옵션은 다음과 같다.

- `--port <번호>`: 백엔드 루프백 포트를 바꾼다. 기본값은 `8082`다.
- `--vite-port <번호>`: Vite HMR 포트를 바꾼다. 기본값은 `5173`이다.
- `--data-dir <경로>`: 로컬 개발 데이터 폴더를 바꾼다. 기본값은 `~/vally-data/dev-local`이다.
- `--hoga-dir <경로>`, `--shared-dir <경로>`, `--financial-db <경로>`: 수집 호가, 공용 자료, 재무 DB 경로를 직접 지정한다. 지정하지 않아도 `data-dir` 안에 `hoga/`, `hoga/shared/`, `financials.db`가 있으면 자동으로 연결한다.
- `--tailnet-host <이름>`: `VALLY_TAILNET_HOSTS`를 추가로 지정한다.
- `--backend-only`: Vite를 띄우지 않고 정적 `web/dist`만 서빙한다.
- `--no-build`: `dev.py build`를 건너뛰고 `target/dev/bin/vally-server`를 바로 실행한다.

### 서버 PC에서 최근 표본 내려받기

로컬 개발 PC에서 분 호가와 공용 자료 화면을 확인하려면 서버 PC의 최근 1~5일 표본과 `screener.duckdb`만 내려받는다.

```sh
python3 scripts/dev.py sync-sample --host <서버 PC> --days 2
```

`VALLY_PREVIEW_HOST` 환경 변수를 설정해 두면 `--host`를 생략할 수 있다. 실제 복사 없이 명령만 확인하려면 `--dry-run`을 붙인다.

`vally.db`, `server.env`, `kiwoom-*.json`, `token*.json`, `financials.db`는 복사 대상에 넣지 않는다.

## 서버 PC 프리뷰

폰이나 다른 기기에서 작업 중인 브랜치를 실제 공용 자료와 분 호가 위에서 확인하려면 서버 PC 프리뷰를 쓴다.

### 최초 1회 설정

개발 PC에서 서버 PC를 대상으로 `--setup`을 한 번 실행한다. 같은 명령을 다시 실행해도 같은 상태로 수렴한다.

```sh
scripts/dev-preview.sh --host <서버 PC> --setup
```

이 명령은 서버 PC에서 다음을 준비한다.

1. `~/apps/vallythevally-dev`, `~/vally-data/dev`, `~/.local/state/vallythevally/dev`, `~/.config/systemd/user/vally-dev.service.d` 폴더를 만든다.
2. `tailscale status --json`의 `Self.DNSName`을 읽어 `~/.config/systemd/user/vally-dev.service.d/host.conf`에 `Environment=VALLY_TAILNET_HOSTS=<MagicDNS>:8443`을 적는다. 직접 지정하려면 `--tailnet-host`를 넘긴다.
3. `deploy/systemd/vally-dev.service`를 `~/.config/systemd/user/vally-dev.service`에 설치하고 `systemctl --user daemon-reload`를 실행한다.
4. `tailscale serve --bg --https=8443 http://127.0.0.1:8082`를 등록한다.

### 작업 트리 배포·확인·중지

현재 작업 트리를 서버 PC 프리뷰로 올린다.

```sh
scripts/dev-preview.sh --host <서버 PC>
```

이 명령은 `.git`, `target`, `node_modules`, `.env*`, `*.db*`를 빼고 `~/apps/vallythevally-dev`로 `rsync`한 뒤 원격에서 `vally-server`와 `web/`을 빌드하고 `vally-dev.service`를 재시작한다. `~/vally-data/dev/screener.duckdb`가 없으면 서버 PC의 `~/vally-data/server/screener.duckdb`를 임시 파일 경유로 복사한다. 이미 있는 파일을 최신으로 다시 복사하려면 `--sync-screener`를 붙인다. 백엔드나 웹 빌드를 건너뛰려면 `--skip-server`나 `--skip-web`을 쓴다.

상태 확인과 중지는 다음과 같다.

```sh
scripts/dev-preview.sh --host <서버 PC> --status
scripts/dev-preview.sh --host <서버 PC> --stop
```

## 키움 상류 상태 보기

키움이 점검 페이지나 502·503·504로 답하면 조회는 공유 관문(Outage 관문)으로 늦춰지고 스스로 복구한다([ADR 0078](adr/0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)). `vally-server`의 관문은 그 서버의 루프백 주소에서 본다. 아래 `8082`는 로컬 개발과 프리뷰의 기본 포트다.

```sh
curl -sS http://127.0.0.1:8082/api/system/kiwoom/health
```

멈춘 경로를 원인을 고친 뒤 바로 풀려면 서버를 다시 켜는 대신:

```sh
curl -sS -X POST http://127.0.0.1:8082/api/system/kiwoom/paths/reset
```

경로 멈춤, 경로 관문, 긴 경로 관문 횟수가 모두 풀린다. 공유 관문과 인증 멈춤은 그대로다.

상류 장애 중 차트 봉은 저장 자료(조건검색 사본 일봉, 닫힌 날 분봉 판)로 자동으로 채워진다. 응답의 `source`가 `saved`다. 장애 판정을 기다리지 않고 미리 저장 자료로만 답하게 하려면(최대 24시간):

```sh
curl -sS -X POST http://127.0.0.1:8082/api/system/kiwoom/saved-only -H 'content-type: application/json' -d "{\"until\": $(( $(date +%s) + 3600 ))}"
curl -sS -X DELETE http://127.0.0.1:8082/api/system/kiwoom/saved-only
```

지금 값은 `health` 응답의 `savedOnlyUntil`(Unix 초, 꺼져 있으면 `null`)이다. 서버를 다시 켜면 풀린다.

## 실서버 승격

프리뷰 확인을 마친 변경은 기본 브랜치로 머지한 뒤 실서버 배포 파이프라인으로 올린다.

1. PR을 연다: `gh pr create`
2. `queue` 라벨을 붙이면 머지 큐가 최신 `main`과 합쳐 CI(`ci-ok`)를 다시 돌린 뒤 머지한다. 합친 파일이 PR CI가 통과한 것과 같으면 바로 머지한다
3. 머지로 자동 배포되지 않는다. 사람이 개발 PC에서 `python3 scripts/deploy.py`로 정문과 수집기를 배포한다([배포](server-operations.md#배포))
