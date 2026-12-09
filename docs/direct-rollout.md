# 직결 통합 배포 절차서

직결 거래 시리즈(시세 탭 전환 F2·F3, 직결 주문)를 서버 PC에 내보낼 때 따라 할 순서다. 서버 PC의 변경(키 이동, env 편집, 재시작, 설치)은 배포 담당이 이 문서를 보고 한다. 접속 방식은 [서버 PC 실서버 운영](server-operations.md)과 [개발·프리뷰 운영](dev-preview-operations.md)을 따르고 주소는 여기 적지 않는다. 명령은 자리표시(`<번호>`)로 쓰며, 비밀값·키 원문은 이 저장소·보고·로그에 적지 않는다.

게이트웨이 셀(`broker-gw`)은 [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)로 퇴역·삭제됐다. 각 단계의 설정과 명령은 해당 문서가 갖고 있고 여기서는 순서와 확인만 잇는다.

| 문서 | 맡은 것 |
| --- | --- |
| [여러 사용자 서비스 배포](multiuser-deploy.md)의 "F2·F3 같은 배포 절차서" | 시세 탭 전환과 운영자 키 중계 삭제 |
| [직결 시세](direct-trading.md)의 "켠 첫날 점검표" | 주문 첫날 확인 |

## 0. 언제

- 장 밖에서 한다. 장중 배포는 미룬다.
- 키움 정기 단절 시간(월~토 07:50~07:55, 일 05:00~05:15, [키움 정기 단절 시간](kiwoom-scheduled-disconnects.md))과 겹치지 않게 한다. 재시작·재연결이 이 시간에 걸리면 끊김과 구분되지 않는다.
- 그날 수집 배정 파일(`<수집 데이터>/plan/<오늘 YYYYMMDD>.json`)이 있는 때여야 한다. 없으면 시작 때 모든 주식 구독이 `not_collected`가 된다.

## 1. 배포 전 확인(개발 PC)

- 통합 브랜치 시리즈 리뷰가 통과했다.
- 머지 뒤 전체 e2e가 통과했다. 그 뒤에 배포한다.

## 2. 백업(서버 PC 안에서만)

시세 노드 env(`/etc/tikk/feed/<번호>.env`), `api` env(`/etc/tikk/api.env`), 수집기 키 목록을 날짜가 붙은 사본(권한 600)으로 둔다. 저장소와 보고로 옮기지 않는다. 되돌릴 때 이 사본을 쓴다.

## 3. F2·F3(시세)

[여러 사용자 서비스 배포](multiuser-deploy.md)의 "F2·F3 같은 배포 절차서" 1~6을 그대로 따른다(키 이동, 노드 env, 사용자·경로, 재시작). 이 문서는 그 단계를 되풀이하지 않는다.

- **env 정리**: 노드 env에서 `TIKK_FEED_KEYS`와 `TIKK_FEED_SOURCE` 줄이 없는지 `grep -c`로 확인한다(결과 0만 기록). 남아 있으면 노드가 시작을 거부한다. 값은 찍지 않는다.

## 4. 직결 설정 확인 및 기존 게이트웨이 정리

- `/etc/tikk/api.env`에 `TIKK_API_GATEWAY=off`를 명시하고(줄이 없어도 `off`이며, `off`에서 `TIKK_API_GATEWAY_INTERNAL_URL`이 남아 있으면 `tikk-api`는 클라이언트를 만들지 않고 시작 때 경고한다), 기존에 남아 있던 `TIKK_API_GATEWAY_INTERNAL_URL`을 지운다(`TIKK_API_INTERNAL_TOKEN`은 운영 내부 경로·`tikk-watch`용으로만 유지; 죽은 내부 게이트웨이 주소가 `TIKK_API_GATEWAY=on`과 함께 남아 있으면 `account_cells` 행이 있는 계정의 삭제·임대 해지가 `503 gateway_unavailable`로 실패한다).
- `TIKK_API_ACCUMULATE`가 꺼져 있다([여러 사용자 서비스 배포](multiuser-deploy.md)의 "api 운영 설정").
- 기존 운영 호스트에 게이트웨이 셀이 남아 있으면 업그레이드 때 정리한다(저장소 `Caddyfile`에는 `gw.` 사이트가 없지만 서버에 옛 설정이 남아 있을 수 있으므로 프로세스를 반드시 내린다):
  1. `tikk-gw` 유닛 중지·비활성화: `systemctl --user stop 'tikk-gw@*.service'` 뒤 `systemctl --user disable tikk-gw@.service`(템플릿을 끄면 모든 인스턴스가 비활성화된다). `tikk-gw.service`가 있으면 `systemctl --user disable --now tikk-gw.service`도 실행한다. 시스템 유닛이면 같은 명령을 `--user` 대신 `sudo systemctl`로 실행한다. `disable`에는 `tikk-gw@*.service` 같은 glob을 주지 않는다(경고만 내고 성공으로 끝나며 아무것도 꺼지지 않는다). 끝나면 `systemctl --user list-units --all 'tikk-gw*'`와 `systemctl --user list-unit-files 'tikk-gw*'`(시스템 유닛은 `--user` 없이)에 `active`·`enabled`·`indirect`가 없는지 확인한다. `deploy/multiuser-install`은 남은 사용자 `tikk-gw` 유닛만 자동으로 중지·비활성화하고, 시스템 유닛은 경고만 낸다.
  2. `/opt/tikk/bin/broker-gw`, `/etc/tikk/gw*.env`, 기존 `tikk-gw@.service` 유닛 파일 제거 및 `daemon-reload`.
- 웹 설치(`deploy/multiuser-install`)는 직결 모드(`TIKK_DIRECT=on`)만 허용하며 `TIKK_DIRECT=off`·`vault-csp-gateway`·`tikk-gw` meta를 거절한다.

## 5. 재시작 순서

1. 수집기(키를 바꿨을 때만)
2. 시세 노드(`tikk-feed@<번호>`)
3. `api`(`tikk-api`)
4. 웹 설치(`deploy/multiuser-install`): `vault-csp.caddy`가 바뀌었으면 Caddy에 먼저 반영하고, 새 `index.html`과 에셋을 내보낸 뒤 서비스 응답을 확인한다.

`vault-csp.caddy`는 Caddy가 설정을 읽을 때만 가져오므로 파일만 바뀌어서는 금고 응답 헤더가 그대로다. `deploy/multiuser/Caddyfile`의 전역 `admin`은 컨테이너 안 유닉스 소켓(`unix//tmp/caddy-admin.sock`, 밖에 열리지 않는다)이라 설치가 `TIKK_CADDY_RELOAD`(기본 `docker exec tikk-caddy caddy reload --config /etc/caddy/Caddyfile --address unix//tmp/caddy-admin.sock`)로 재적재한다. 서버 PC의 Caddy는 `tikk-caddy` 컨테이너로 돌고, 다른 방식으로 돌면 `TIKK_CADDY_RELOAD`·`TIKK_CADDY_ADMIN_PROBE`(관리 소켓 HTTP 200 응답 확인)·`TIKK_CADDY_RESTART`를 그에 맞게 지정한다.

서버 PC의 Caddyfile은 손으로 바꾸지 않는다. 저장소의 `deploy/multiuser/Caddyfile`은 환경 파일과 추가 마운트가 필요해 파일만 바꿔 다시 읽히거나 재시작하면 실패한다. `deploy/multiuser-install`은 서버의 지금 Caddyfile을 둔 채 실행하고, Caddyfile 교체는 설치가 끝난 뒤 [공개 입구](cloud-entry.md)의 `전환 전 확인`과 `Caddy 전환` 절차(`deploy/entry/caddyctl check`, `apply`)로 승인을 받아 장 밖에서 한다.

첫 롤아웃처럼 서버의 Caddyfile이 `admin off`면 관리 소켓이 응답하지 않으므로 설치가 `docker restart tikk-caddy`(`TIKK_CADDY_RESTART`)를 한 번 실행한다. 재시작은 연결과 웹소켓을 끊으므로 반드시 장 밖에서 한다. 소켓이 응답하기 시작한 뒤로는 재적재만 하고 연결을 끊지 않는다.

설치는 임시 폴더에 새 `index.html`·에셋·`vault-csp.caddy`를 만들고 이전 웹 폴더를 백업한다. 변경 여부는 적용 기록(`<공개 웹 폴더>.csp-applied`)뿐 아니라 실제 `<공개 웹 폴더>/vault-csp.caddy` 파일과도 대조한다. `vault-csp.caddy`가 바뀌었으면 먼저 `vault-csp.caddy`를 바꾸고 Caddy를 재적재(또는 첫 롤아웃의 재시작)한 뒤, 관리 소켓이 `TIKK_CADDY_WAIT`초(기본 30) 안에 HTTP 200으로 실제 응답하는지 확인한다. 파일 존재 여부나 명령 종료 코드만 보지 않는다. Caddy 반영이 끝난 뒤에만 웹 폴더에 새 `index.html`과 에셋을 채우고 서비스를 다시 띄우며, 모든 서비스와 입구 `curl` 응답이 확인돼야 `<공개 웹 폴더>.csp-applied`를 갱신한다. Caddy 재적재·재시작, 소켓 응답 확인, 웹 폴더 반영, `systemctl --user` 재시작, 입구 `curl` 확인 가운데 어느 단계라도 실패하면 웹 폴더와 `vault-csp.caddy`를 이전 상태로 되돌리고, 라이브 Caddy가 새 설정을 읽은 상태라면 라이브 Caddy까지 이전 설정으로 재적재·재시작하고 관리 소켓 응답을 다시 확인하며, 확인되지 않으면 직접 확인하라고 알린다. 첫 롤아웃처럼 이전 `vault-csp.caddy`가 없던 때는 `Caddyfile`이 그 파일을 늘 import하므로 지우지 않고 `import vault-csp-direct` 파일을 남긴다. `TIKK_CADDY_RELOAD`만 지정하면 기본 소켓 확인(docker)은 건너뛰고 항상 그 명령으로 재적재한다. `TIKK_WEB_DIR` 끝의 `/`는 무시한다. 설치 뒤 `https://vault.<공개 호스트>/vault.html` 응답의 `Content-Security-Policy`에 `gw.<공개 호스트>`가 없는지 확인한다.

`deploy/multiuser-install`은 `tikk-api`·`tikk-feed`를 모두 다시 띄우므로 4번이 3번까지의 재시작을 한 번 더 돈다. 순서를 나눠 두는 것은 문제가 났을 때 어느 단계인지 가르기 위해서다.

## 6. 첫 30분·첫날 확인

- **시세**: [여러 사용자 서비스 배포](multiuser-deploy.md)의 "F2·F3 같은 배포 절차서" 7(첫 30분 확인).
- **주문**: [직결 시세](direct-trading.md)의 "켠 첫날 점검표".
  - 운영 계좌로 주문 한 건을 왕복하고 의도 감사와 결과 감사가 모두 남았는지 본다.
  - 두 탭 주문 → 한 탭 닫기 → 감사 기록 확인(의도·결과가 워커에서 끝까지 보고되는지 확인).
  - 게이트웨이 호스트 요청 0(키 등록·시세·조회·주문 전 과정에서 게이트웨이 호스트로 가는 요청이 0건인지 확인).
  - 결과 모름 주문이 0건이다(`GET /v1/orders/unresolved`).
  - 한투 계좌는 주문 단추가 잠기고 띠가 뜨며, 첫 접속에 데스크톱 앱 안내가 기기마다 한 번만 뜬다.

## 7. 되돌리기 표

| 무엇이 문제인가 | 되돌리는 법 |
| --- | --- |
| 시세 탭(F2·F3) | 설정만으로는 안 된다. relay-3(필요하면 relay-2) 변경을 `git revert`하는 PR을 chute로 머지·배포하고, 2의 env·키 백업을 되살린다([여러 사용자 서비스 배포](multiuser-deploy.md)의 되돌리기) |
| 직결 주문 | 게이트웨이는 없다. 직결을 되돌리려면 관련 변경을 `git revert`하는 PR을 chute로 머지·배포한다 |
| 전체 | 직전 릴리스로 재배포하고 2의 백업을 되살린다 |

## 8. 하지 않은 것

- 웹·금고·`api`·`contract`에 남은 죽은 게이트웨이 경로(`gw-stop`, `Caddyfile`의 `vault-csp-gateway` 조각 포함) 삭제는 별도 2차 작업(`gw-retire-b`)이다.
- 지난 자료의 직접 조회는 이 절차의 범위가 아니다(`PastBars` 이음매는 그대로다).
