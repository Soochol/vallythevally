# 공개 입구 — 집 IP 직접 + 터널 예비

공개 입구의 1단계 구성과 서버 PC 절차다. 서버 PC를 바꾸는 명령은 오케스트레이터가 승인한 뒤 장 밖에서 실행한다. 비밀값과 개인 주소는 저장소·로그·보고에 적지 않는다.

## 구성

`deploy/multiuser/Caddyfile` 한 파일이 입구 둘을 담는다. 직접 입구는 모든 주소의 `:8444`(`TIKK_ENTRY_HTTPS_PORT`)에서 TLS를 끝내고, 터널 입구는 루프백 `:8081`에서 평문으로 받는다(TLS는 Cloudflare가 한다). 받는 이름은 `retrading.io`·`rt.retrading.io`·`vault.retrading.io` 셋이다.

- 80은 듣지 않는다. 직접 길에서 `http://`로 시작한 접속은 연결되지 않는다.
- 터널 입구는 루프백에만 묶는다. LAN·tailnet 주소의 8081로 직접 들어오던 접속은 끊긴다.
- `gw.retrading.io`는 게이트웨이와 함께 퇴역해 사이트를 두지 않는다([ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)).

스크립트는 `deploy/entry/caddyctl`(검증·전환·되돌리기·재적재·시험 이름·상태), `deploy/entry/entrydns`(DDNS·방패 모드·DNS 상태), `deploy/entry/vally-entry-*` 유닛이다. 설정 파일은 서버 PC `~/.config/vally/tikk-entry.env`(권한 600)이고 모양은 `deploy/entry/entry.env.example`이다. `tikk-entry.env`는 Docker의 `--env-file`로 읽으므로 따옴표를 쓰지 않는다. DNS 토큰은 이 파일에 넣지 않는다. 서버 PC의 Caddy 자료는 `~/vally-data/tikk-caddy/` 아래에 있다.

## 전환 전 확인

- 서버 PC의 배포 clone에 entry 트랙이 들어와 있다.
- `deploy/multiuser-install`이 한 번 끝나 웹 폴더에 `vault-csp.caddy`가 있다.
- `~/.config/vally/tikk-entry.env`에 `TIKK_ACME_EMAIL`을 채웠다.
- 같은 파일의 `TIKK_ENTRY_DNS_NAMES`에 `gw.retrading.io`가 없다. 옛 예시를 옮겨 적었으면 지운다([퇴역한 gw 이름](#퇴역한-gw-이름)). `TIKK_GW_UPSTREAM` 줄은 이제 읽는 곳이 없다.
- 개발 PC에서 `python3 scripts/test-entry-caddy.py`가 통과했다(`caddy:2.11.9-alpine` 이미지가 없으면 건너뛰므로 먼저 받는다).

저장소 Caddyfile을 서버 파일에 손으로 복사하지 않는다. 지금 컨테이너에는 `TIKK_ACME_EMAIL`이 없어 재적재가 실패한다.

## Caddy 전환 (승인 뒤, 장 밖)

```sh
deploy/entry/caddyctl check
deploy/entry/caddyctl apply
```

받는 이름을 바꾸는 전환이면 `apply`와 `rollback`에 `TIKK_PREVIOUS_PUBLIC_HOST=<지금 이름>`을 준다. 전환 전 확인과 되돌린 뒤 확인을 이 이름으로 한다.

`apply`는 실패하면 스스로 이전 파일과 컨테이너를 되살린다. 열려 있던 연결과 WebSocket은 한 번 끊긴다. 직접 입구의 인증서는 확인하지 않는다.

터널 길의 다섯 응답은 전환 전 확인, 전환 뒤, `rollback` 뒤에 같다.

| Host | 경로 | 기대 |
| --- | --- | --- |
| `retrading.io` | `/` | `200` |
| `retrading.io` | `/api/server-mode` | `200` |
| `vault.retrading.io` | `/vault.html` | `200` |
| `rt.retrading.io` | `/v1/feed` | `400`·`401`·`426` 가운데 하나 |
| `gw.retrading.io` | `/internal/probe` | `200`이고 본문 0바이트(사이트 없음) |

`gw`가 `404`·`502`이거나 본문이 있으면 지금 설정에 `gw` 사이트나 모든 이름을 받는 사이트가 남은 것이다.

전환 뒤 바깥에서 `https://retrading.io/api/server-mode`와 로그인·시세를 확인하고 `docker rm tikk-caddy-prev`로 확정한다.

되돌리기는 `deploy/entry/caddyctl rollback`이다. 확정 전에는 이전 컨테이너를 되살리고, 확정 뒤에는 `Caddyfile.before-entry`를 되돌려 컨테이너를 다시 시작한다.

## 클라이언트 IP를 api에 알리기

운영 값은 `TIKK_API_CLIENT_IP_HEADER=CF-Connecting-IP`다. Caddy 전환 전, 전환 뒤, `rollback` 뒤 어느 때나 맞다. `X-Tikk-Client-Ip`는 전환 전과 `rollback` 뒤에 아무도 채우지 않아 보낸 사람이 꾸밀 수 있다.

직접 입구를 바깥에 열기 전에 guard G1이 배포돼 이 값이 설정돼 있어야 한다.

## DNS 도구 준비

DNS 토큰은 서버 PC의 `~/.config/vally/cloudflare-dns.env`(권한 600)에 `CLOUDFLARE_DNS_API_TOKEN` 한 줄로 둔다. 권한은 영역 `retrading.io` 한정 `Zone:DNS:Edit`와 `Zone:Zone:Read`다. 유닛이 이 파일을 `EnvironmentFile`로 읽으므로 값을 명령 인자나 셸에 적지 않는다.

```sh
install -m 644 deploy/entry/vally-entry-ddns.service deploy/entry/vally-entry-ddns.timer deploy/entry/vally-entry-shield@.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user start vally-entry-shield@status
journalctl --user -u vally-entry-shield@status -n 20 -o cat
```

유닛은 배포 clone `~/apps/vallythevally`의 `entrydns`를 실행한다.

`status`는 읽기만 한다. 전환 전에는 세 이름이 `방패(터널 CNAME …)`로 나와야 한다. 그 CNAME 값을 `tikk-entry.env`의 `TIKK_ENTRY_TUNNEL_TARGET`에 넣는다. 이 값이 없으면 `on`·`off`가 거절되고, 지금 CNAME과 다르면 `off`가 거절된다. 다른 모양(`프록시 켬(A …)`, `예상 밖`)이 나오면 전환하지 말고 레코드부터 확인한다.

## 바깥에 열기

1. 사용자가 공유기에서 서버 PC 주소를 고정하고 WAN `443/TCP` → 서버 PC `8444`를 넘긴다. UPnP는 끈다.
2. 사용자가 ufw에서 `8444/tcp`를 허용한다.
3. `TIKK_ENTRY_DNS_NAMES` 끝에 `,direct.retrading.io`를 더하고 `systemctl --user start vally-entry-shield@off:direct.retrading.io`로 시험 이름의 A 레코드(프록시 끔, TTL 60)를 만든다. 이어서 `deploy/entry/caddyctl test-host direct.retrading.io`, `systemctl --user enable --now vally-entry-ddns.timer`. DDNS는 프록시가 켜진 세 이름을 건드리지 않는다.
4. 집 밖 회선에서 잰다. 시험 이름은 앱 처리에 `/v1/feed`를 더한 것이다.

```sh
python3 scripts/entry-probe.py --base https://direct.retrading.io --ws-url wss://direct.retrading.io/v1/feed --requests 1000 --label "<회선>"
```

5. DNS 전환(실행 전 사용자 확인)은 `rt.` → `vault.` → `retrading.io` 순서로 한 호스트씩 한다. `systemctl --user start vally-entry-shield@off:rt.retrading.io`처럼 바꾸고, 바꿀 때마다 `deploy/entry/caddyctl reload`를 하고 바깥에서 인증서와 응답을 본 뒤 다음으로 간다.
6. `deploy/entry/caddyctl test-host off`를 하고 `TIKK_ENTRY_DNS_NAMES`에서 시험 이름을 뺀 뒤, 대시보드에서 시험 이름 레코드를 지운다.
7. 장 밖에서 방패 모드를 한 번 켜고 끄며 바깥에서 길이 바뀌는 시간을 잰다.

전환 전의 Caddy는 세 호스트의 인증서를 받으려다 실패하고 간격을 늘려 다시 시도한다. DNS가 아직 Cloudflare를 가리키기 때문이며 로그의 실패는 예상한 것이다. 5번의 `reload`는 기다리지 않고 다시 시도하게 하려는 것이다.

어느 호스트든 `vally-entry-shield@on:<이름>`을 실행하면 그 호스트는 전환 전 길이다.

## 퇴역한 gw 이름

`entrydns`의 기본 목록과 `entry.env.example`에는 `gw.retrading.io`가 없다. 서버 PC의 `tikk-entry.env`에 남아 있으면 `ddns`·`on`·`off`가 이 이름까지 다루므로 다음 순서로 걷어낸다.

1. `tikk-entry.env`의 `TIKK_ENTRY_DNS_NAMES`에서 `gw.retrading.io`를 뺀다.
2. `systemctl --user start vally-entry-shield@status`에 세 이름만 나오는지 본다.
3. 사용자 확인을 받고 Cloudflare 대시보드에서 `gw` DNS 레코드를 지운다. 터널의 공개 호스트 이름 목록에 `gw`가 있으면 함께 지운다.

순서를 바꿔 레코드를 먼저 지우면 `ddns`가 `주소 레코드 없음`으로 실패해 알림을 보내고, `on`은 레코드를 다시 만든다.

## DDNS

타이머가 1분마다 `entrydns ddns`를 실행한다.

- 프록시가 꺼진 A 레코드 하나인 이름만 고친다. 프록시가 켜진 이름은 방패 모드이므로 건너뛴다. 방패 상태는 DNS 레코드가 전부이고 서버에 따로 적지 않는다.
- 레코드가 없거나 모양이 다르면 만들거나 지우지 않고 유닛이 실패한다.
- 로그에는 공인 IP를 적지 않는다. 바뀐 횟수는 `journalctl --user -u vally-entry-ddns`의 고친 줄로 센다.
- 공인 IP가 바뀌어 레코드를 고치면 바뀐 이름을 텔레그램으로 알린다. IP 값은 보내지 않는다. 보내지 못하면 로그에 남기고 고친 레코드는 그대로 둔다. 이 알림은 다시 보내지 않는다.
- 유닛이 실패하면 텔레그램으로 알린다. 연속 실패에는 한 번만 알리고, 한 번 성공한 뒤 다시 실패하면 또 알린다. 보내지 못한 실패 알림은 다음 실행에서 다시 보낸다.
- 알림은 `~/.local/bin/vally-collector-alert-telegram`을 쓴다. 타이머를 켜기 전에 이 파일과 텔레그램 설정(`~/.config/vally/telegram`, 권한 600)이 있는지 본다. 설정 파일이 없으면 알림 명령은 아무것도 보내지 않고 성공으로 끝난다.

## 방패 모드

사람이 켠다. 자동 전환은 없다.

| | 내용 |
| --- | --- |
| 켜는 때 | 대량 공격(회선 수신이 평소의 3배 이상 5분, 또는 연결 거절률 5% 이상 5분), 입구 장애(인증서 갱신 실패, 공유기·포워딩 고장), 입구 트래픽 급증과 함께 수집 빈틈 알림 |
| 켜기 | `systemctl --user start vally-entry-shield@on` |
| 확인 | `systemctl --user start vally-entry-shield@status`와 바깥에서 `https://retrading.io/cdn-cgi/trace`의 `colo=` 줄 |
| 끄기 | `systemctl --user start vally-entry-shield@off` |

세 이름은 요청 한 번(batch)으로 함께 바뀐다. 하나라도 거절되면 아무것도 바뀌지 않는다. A·AAAA·CNAME만 바꾸고 MX·TXT 같은 다른 레코드는 두며, 터널 설정과 `cloudflared`는 평시에도 붙여 둔다.

- 켜기는 A 레코드의 TTL 60초 뒤에 대부분 따라온다.
- 끄기는 프록시 레코드의 TTL이 자동값(보통 300초)이라 1분을 넘을 수 있다. 연습에서 실제 시간을 잰다.
- 켜진 동안은 요청마다 Cloudflare 거점을 거치고 TLS를 Cloudflare가 끝낸다.
- 공격이면 사용자가 공유기의 443 포워딩도 닫는다. DNS를 돌려도 이미 알려진 집 IP로 오는 트래픽은 멈추지 않는다. 회선이 계속 막히면 집 IP를 새로 받고 2단계를 검토한다.

## 토큰 회전

1. Cloudflare에서 같은 권한의 새 토큰을 만든다.
2. 서버 PC의 `cloudflare-dns.env` 값을 편집기로 바꾼다(권한 600 유지).
3. `systemctl --user start vally-entry-shield@status`가 성공하는지 본다.
4. 옛 토큰을 폐기한다.

유출이 의심되면 옛 토큰을 먼저 폐기하고 DNS 레코드를 대시보드에서 확인한다.

## 되돌리기

| 되돌리는 것 | 방법 |
| --- | --- |
| DNS(바깥 길) | `vally-entry-shield@on`. 도구나 토큰이 안 되면 대시보드에서 세 이름을 터널 CNAME(프록시 켬)으로 바꾼다 |
| DDNS | `systemctl --user disable --now vally-entry-ddns.timer` |
| Caddy 설정 | DNS를 먼저 터널로 돌린 뒤 `deploy/entry/caddyctl rollback` |
| 집 포트 | 공유기 포워딩과 ufw의 8444를 닫는다 |

## 2단계(서울 VM 입구)로 가기

가입 상한을 1,000으로 올리기 전, 바깥 홍보 전, 공격이나 회선 포화로 수집기가 영향을 받은 뒤 가운데 하나면 간다. 실행 전에 사용자 확인을 받는다.

지금 Caddyfile로는 아직 갈 수 없다. 터널 입구가 루프백만 듣고 루프백이 보낸 클라이언트 IP만 믿으므로, VM에서 tailnet으로 넘기려면 평문 리스너의 tailnet 바인드와 VM 신뢰 설정을 더하는 변경이 먼저 필요하다.

1. 위 변경을 배포하고 VM을 임시 이름으로 열어 잰다.
2. **DDNS 타이머를 먼저 끈다.** 켜 둔 채 DNS를 VM으로 바꾸면 DDNS가 1분 안에 집 IP로 되돌린다. `entrydns off`도 집 IP를 쓰므로 부르지 않는다.
3. 대시보드에서 세 이름의 A 레코드를 VM으로(프록시 끔) 바꾼다.
4. 공유기 포워딩을 닫고, 드러난 집 IP를 버리도록 새로 받는다.
5. 수집 키의 등록 주소를 고쳐야 하면 같은 날 한다.

VM이 안 되면 `vally-entry-shield@on`으로 터널에 돌린다.
