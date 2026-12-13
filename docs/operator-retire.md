# 운영자 리스너·서버 퇴역 절차서

서버 PC의 운영자 리스너(`vally-server.service`, `tailscale serve :443 -> 127.0.0.1:8080`)를 단계 A(리스너 내림)와 단계 B(프로세스 정지)로 안전하게 퇴역하는 절차서다. 설계 결정은 [ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md)이다.

실제 주소·계정 ID·키 원문은 적지 않는다. 자리표시(`<tailnet>`, `<서버 PC>`, `<YYYY-MM-DD>`)를 쓰며, 네 묶음마다 실행 전 **사용자 승인**을 받는다.

| 문서 | 맡은 것 |
| --- | --- |
| [서버 PC 실서버 운영](server-operations.md) | 스크리너 수집 전환, ETF 수집 전환, `vally-server` 배포 |
| [수집 감독 데몬 상태 API](collector-status-api.md) | `collector alert watch`·`collector alert test`(A8) |
| [직결 통합 배포 절차서](direct-rollout.md) | 직결 첫날 점검표(A1)와 G4 일정 분리 |
| [개발·프리뷰 서버 운영](dev-preview-operations.md) | 퇴역 뒤에도 남는 프리뷰(`vally-dev.service`, 8443 -> 8082) |
| [히트맵 테마 CLI](heatmap-themes-cli.md) | 정문 작업 공간 대상 테마 CLI(A5) |

## 0. 언제

- 장 밖(평일 20:00 이후 또는 주말)에 진행한다. 장중에는 실행하지 않는다.
- 정기 단절 시간(월~토 07:50~07:55, 일 05:00~05:15, [정기 단절 시간](kiwoom-scheduled-disconnects.md))을 피한다.
- 게이트웨이 정지(G4, [직결 통합 배포 절차서](direct-rollout.md) §9) 배포일과 같은 날에 하지 않는다. 문제가 생겼을 때 원인을 가르기 위해서다.

## 1. 서버 PC 준비 (사용자 승인 뒤)

코드가 머지·배포된 뒤 서버 PC에서 실행한다.

1. **스크리너 수집 전환**: [서버 PC 실서버 운영](server-operations.md#스크리너-수집-전환) 1~8단계를 따라 `vally-screener.service`를 켜고 `vally-server`를 `VALLY_SCREENER_MODE=copy`로 바꾼다.
2. **ETF 수집 전환**: [서버 PC 실서버 운영](server-operations.md#etf-수집-전환) 1~8단계를 따라 `vally-server`에 `VALLY_ETF_COLLECT=off`를 넣고 `vally-etf.service`를 켠다.
3. **운영 알림 감시와 시험 발송(A8)**: `deploy/systemd/vally-collector-alert-watch.service`를 `~/.config/systemd/user/`에 복사해 활성화하고 시험 발송이 성공하는지 확인한다([수집 감독 데몬 상태 API](collector-status-api.md#운영-알림과-시험-발송-collector-alert)).

   ```sh
   cp ~/apps/vallythevally/deploy/systemd/vally-collector-alert-watch.service ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now vally-collector-alert-watch.service
   ~/.local/bin/collector alert test > ~/retire-evidence/alert-test.txt
   ```

4. **정문 운영 설정 추가**: `/etc/tikk/api.env`(권한 600)에 아래 세 키를 추가하고 `tikk-api.service`를 재시작한다. 값은 출력하지 않고 키 존재 개수만 확인한다.
   - `TIKK_API_OPERATORS`: 운영자 `AccountId` 목록(`TIKK_API_CATALOG_EDITORS`와 같은 계정)
   - `TIKK_API_CATALOG_WORKSPACE`: 히트맵 테마 CLI가 읽고 쓸 운영자 `AccountId`
   - `TIKK_API_COLLECTOR_SOCKET`: 수집 감독 데몬 소켓 경로(`~/.local/state/vallythevally/collector/supervise.sock`)
5. **AI 보조 설정 이전(A7, 쓸 경우)**: `server.env`에 있던 AI 보조 설정 키를 `/etc/tikk/api.env`로 옮기고 `/v1/ops/status`의 AI 보조 칸이 켜졌는지 확인한다.

## 2. 운영자 자료 이전 (사용자 승인 뒤)

1. **셋업 묶음 이전(A4)**: 운영자 리스너의 설정 "데이터"에서 셋업 묶음을 내보내고, 정문(`tikk.trading`)에 운영자 계정으로 로그인해 가져온다. 가져오기 화면의 문서 종류별 개수·해시 대조 결과를 `~/retire-evidence/migration.json`으로 저장한다.
2. **히트맵 테마 작업 공간과 CLI 확인(A5)**: 정문에 이전된 `heatmap_themes/main` 문서를 확인하고, 개발 PC에서 SSH 포워드로 `scripts/themes.py`를 `--dry-run` 실행해 결과를 `~/retire-evidence/themes-cli.txt`로 남긴다.
3. **모으기·자동감시 규칙 이전**: 같은 셋업 묶음을 운영자 데스크톱 앱으로 가져온다.
4. **운영자 서버 시세 키 비우기·규칙 끄기(A6)**: 운영자 리스너에서 등록된 시세·주문 키를 모두 제거하고 모으기·자동감시 규칙을 끈다. 서버 대리 주문이 남지 않도록 루프백 응답에서 키 수와 활성 규칙 수가 모두 0인지 확인한다.

## 3. 단계 A — 운영자 리스너 내림 (사용자 승인 뒤)

### 3.1 사전 확인과 판정

1. **직결 첫날 점검표(A1)**: [직결 시세](direct-trading.md) 점검표 통과와 운영자 계정 주문 1건 왕복 기록을 `~/retire-evidence/direct-day1.txt`에 남긴다.
2. **기능 동등성 e2e(A3)**: 공개 모드·운영자 역할 픽스처로 `web/e2e/operator-parity.spec.ts`를 돌려 통과 기록을 `~/retire-evidence/parity-e2e.txt`에 남긴다. 검증 사례는 다음 9건이다(기존 `backtest-page`, `heatmap-catalog`, `collector-board` spec도 함께 통과해야 한다).
   - 백테스트 실행
   - 매매 복기(일지) 지난 날 이력·포렌식
   - 히트맵 테마 편집 후 카탈로그 게시
   - 고래 창 스냅숏
   - 스크리너 실행
   - 레이아웃·그리기 저장 뒤 새 탭 복원
   - 셋업 내보내기 → 가져오기 왕복
   - `/ops` 운영 페이지(서비스 상태·수집 현황판) 표시
   - 비운영자 세션에서 `/ops` 404 거절
3. **판정 스크립트 실행**: 종료 코드가 `0`이어야 단계 A를 진행한다(`1`은 미충족, `2`는 판정 불가).

   ```sh
   deploy/operator-retire check --stage a \
     --attest direct-day1=~/retire-evidence/direct-day1.txt \
     --attest parity-e2e=~/retire-evidence/parity-e2e.txt \
     --attest migration=~/retire-evidence/migration.json \
     --attest themes-cli=~/retire-evidence/themes-cli.txt \
     --attest alert-test=~/retire-evidence/alert-test.txt
   ```

### 3.2 끄는 명령과 확인

```sh
tailscale serve --https=443 off
tailscale serve status
```

- `tailscale serve status`에 `443 -> 127.0.0.1:8080` 항목이 없어야 한다.
- 프리뷰(`8443 -> 127.0.0.1:8082`)와 정문(`tikk.trading`)은 그대로 응답해야 한다.

### 3.3 단계 A 되돌리기

프로세스와 자료가 그대로이므로 한 줄로 즉시 복구한다. 단, 자료 이전(A4) 뒤에 정문에서 고친 문서는 `vally.db`로 돌아가지 않으므로 되돌린 동안 운영자 리스너는 읽기용으로만 쓴다.

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8080
tailscale serve status
```

## 4. 5거래일 관찰

단계 A를 적용한 날짜(`<YYYY-MM-DD>`)를 기록하고 5거래일 동안 운영자 리스너를 다시 올리지 않고 정문으로만 운영한다. 스크리너 사본(`vally-screener.service`)과 ETF 폴더(`vally-etf.service`)가 수집기에 의해 매일 갱신되는지 확인한다.

## 5. 단계 B — `vally-server.service` 정지 (사용자 승인 뒤)

### 5.1 백업과 판정(B1~B5)

1. **백업(B5)**: 서버 PC 안에 날짜가 붙은 백업을 남긴다(권한 600).

   ```sh
   ~/apps/vallythevally/deploy/backup
   ( umask 077; cp ~/.config/vally/server.env ~/vally-data/backups/server.env.<YYYY-MM-DD> )
   ```

2. **판정 스크립트 실행**: 종료 코드가 `0`이어야 단계 B를 진행한다.

   ```sh
   deploy/operator-retire check --stage b --since <YYYY-MM-DD>
   ```

### 5.2 끄는 명령과 배포 설정

1. **서비스 정지**:

   ```sh
   systemctl --user disable --now vally-server.service
   systemctl --user is-active vally-server.service
   ```

   `is-active`가 `inactive`여야 한다.
2. **배포 설정**: 배포 명령(`scripts/deploy.py`)은 모든 단계에 `VALLY_DEPLOY_OPERATOR_SERVER=off`를 넘기고 `server-build`·`server-install`·`restart`를 부르지 않는다(2026-12-13 단계 B, #1704). 공개용 묶음(`multiuser-build`, `web-build`, `multiuser-install`)과 수집기(`collector-build`, `collector-install`, `collector-restart`) 배포는 그대로 돈다.
3. **30일 보관**: `~/vally-data/server/vally.db`, 주문 명령 저널, `~/vally-data/server/screener.duckdb` 원본, `server.env` 백업은 최소 30일 동안 지우지 않는다.
4. **hoga 보관소는 지우지 않는다**: `~/vally-data/hoga-archive`는 퇴역 정리 대상이 아니고 보관 기한도 없다(§7).

### 5.3 단계 B 되돌리기

1. 운영자 서버를 다시 배포하려면 `scripts/deploy.py`의 단계에 `server-build`·`server-install`·`restart`를 되살리고 `VALLY_DEPLOY_OPERATOR_SERVER=off`를 뺀다.
2. 서비스를 다시 켜고 필요하면 단계 A 되돌리기를 함께 실행한다.

   ```sh
   systemctl --user enable --now vally-server.service
   systemctl --user is-active vally-server.service
   tailscale serve --bg --https=443 http://127.0.0.1:8080
   ```

3. 스크리너나 ETF 수집까지 서버로 되돌려야 하면 [스크리너 수집 전환 되돌리기](server-operations.md#스크리너-수집-전환-되돌리기)와 [ETF 수집 전환 되돌리기](server-operations.md#etf-수집-전환-되돌리기)를 역순으로 따른다.

## 6. 끈 뒤 Tailscale에 남는 것

- Tailscale SSH(관리 채널: 배포, 수집기 제어, env·키 교체, 차단 목록)
- 서버 PC 프리뷰(`vally-dev.service`, `tailscale serve :8443 -> 127.0.0.1:8082`, `VALLY_TAILNET_HOSTS`는 프리뷰 유닛에만 남음)
- 히트맵 테마 CLI의 SSH 포워드

## 7. hoga 보관소는 퇴역과 무관하다

옛 호가·체결·거래원 보관소(`~/vally-data/hoga-archive`, 아래 `<보관소>`)는 `tikk-api`가 `TIKK_API_HOGA_ARCHIVE_DIR`로 직접 읽는다. `vally-server`를 거치지 않으므로 단계 A·B 뒤에도 정문에서 그대로 보인다.

- **유일본이다.** 약 97G, 2024-08-27 ~ 2026-11-13의 532일이다. hogaplay에서 받아 만든 Parquet이라 다시 받을 수 없고, 개발 PC에도 서버 밖에도 사본이 없다. 사본(R2)은 만들지 않기로 했다(2026-12-08). 옛 서버 자료로 보고 지우지 않는다.
- **자료 공백**: 2026-11-14 ~ 11-19는 보관소에도 수집 저장소에도 없고 되살릴 원천이 없다.
- **KRX 단독**이고 **프로그램매매가 없다**. 보관소 날의 프로그램매매 칸이 비는 것은 퇴역 탓이 아니다.
- HDD로 옮기는 순서는 [옛 보관소 옮기기](cloud.md#옛-보관소-옮기기)다.

### 확인 방법

단계 B 전에 한 번, 단계 B 뒤에 한 번 확인한다. 분 호가까지 보려면 `tikk-api`가 분 호가의 보관소 읽기가 든 판이어야 한다.

1. 서버 PC에서 `tikk-api`가 읽는 env 파일(`<api env>`)에 경로 키가 있는지 개수만 확인하고(`1`), 보관소가 그 자리에 있는지 본다. 첫 명령은 env 파일을 지정한 줄만 보여 준다.

   ```sh
   systemctl --user cat tikk-api.service | grep -E 'EnvironmentFile=|TIKK_API_ENV_FILE='
   grep -c '^TIKK_API_HOGA_ARCHIVE_DIR=' <api env>
   ls <보관소>/20261113 | head -n 3
   ```

2. 정문(`tikk.trading`)에 로그인해 위에서 본 종목의 2026-11-13 호가 복기를 연다. 호가가 나오고 **KRX 단독** 표시가 붙어야 한다. 이날은 수집 저장소에 없으므로 보관소에서 읽은 것이다.
3. 같은 종목·날의 호가 총잔량·깊이 지표가 그려지는지 본다.

2번이 비어 있으면 env 경로와 폴더 권한을 확인하고 `tikk-api`를 장외에 다시 띄운다. 폴더가 없는 상태로 첫 조회를 받은 프로세스는 빈 목록을 다시 띄울 때까지 들고 있다. 해결되지 않으면 단계 B를 진행하지 않는다.

## 8. 하지 않은 것

- 이 절차는 서버 PC의 `vally-server.service` 퇴역만 다룬다. 데스크톱 앱 개인 엔진과 로컬 개발용 `crates/server` 코드는 그대로 둔다.
- 프리뷰(`vally-dev.service`) 흐름은 바꾸지 않는다.
- 게이트웨이 삭제(G5)는 별도 작업이며 이 절차와 같은 날 실행하지 않는다.
