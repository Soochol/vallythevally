# 공개 입구 — 집 IP 직접 + 터널 예비

공개 입구의 1단계 구성과 서버 PC 절차다. 서버 PC를 바꾸는 명령은 오케스트레이터가 승인한 뒤 장 밖에서 실행한다. 비밀값과 개인 주소는 저장소·로그·보고에 적지 않는다.

## 구성

`deploy/multiuser/Caddyfile` 한 파일이 입구 둘을 담는다. 호스트별 처리(`app-site`·`vault-site`·`rt-site`·`gw-site`)는 두 입구가 같은 snippet을 쓴다.

| 입구 | 듣는 곳 | 하는 일 | 클라이언트 IP |
| --- | --- | --- | --- |
| 직접 | 모든 주소의 `:8444`(`TIKK_ENTRY_HTTPS_PORT`) | TLS 종단(Let's Encrypt, TLS-ALPN-01), 압축, 본문 8MiB·헤더 16KB·유휴 2분 상한, HTTP/1.1·2 | TCP 원격 주소 |
| 터널 | `127.0.0.1`·`::1`의 `:8081` | 평문. TLS와 압축은 Cloudflare가 한다 | 루프백에서 온 `CF-Connecting-IP` |

- 80은 듣지 않는다. 직접 길에서 `http://`로 시작한 접속은 연결되지 않는다. 한 번 `https`로 들어온 브라우저는 HSTS로 `https`를 쓴다.
- 모든 상류 넘김은 `X-Tikk-Client-Ip`와 `CF-Connecting-IP`를 위 표의 클라이언트 IP로 덮어쓴다. 바깥에서 보낸 같은 이름의 헤더는 상류에 닿지 않는다.
- 관리 소켓(`unix//tmp/caddy-admin.sock`)과 `vault-csp.caddy` import는 그대로라서 `deploy/multiuser-install`의 재적재 절차가 바뀌지 않는다.
- 터널 입구는 루프백에만 묶는다. LAN·tailnet 주소의 8081로 직접 들어오던 접속은 끊긴다.

## 파일

| 파일 | 맡은 것 |
| --- | --- |
| `deploy/entry/caddyctl` | 검증, 전환, 되돌리기, 재적재, 시험 이름, 상태 확인 |
| `deploy/entry/entry.env.example` | 서버 PC `~/.config/vally/tikk-entry.env`(권한 600)의 모양 |
| `deploy/entry/test-host.caddy` | DNS 전환 전에 쓰는 시험 이름 하나의 틀 |
| `scripts/test-entry-caddy.py` | 로컬 Docker의 실제 Caddy로 두 입구와 전환·되돌리기를 확인 |

`tikk-entry.env`는 Docker의 `--env-file`로 읽으므로 따옴표를 쓰지 않는다. DNS 토큰은 이 파일에 넣지 않는다.

서버 PC의 Caddy 자료는 `~/vally-data/tikk-caddy/` 아래에 있다. 전환 뒤 컨테이너는 `data/`(인증서·계정 키), `config/`, `entry.d/`(시험 이름)를 더 묶는다.

## 전환 전 확인

- 서버 PC의 배포 clone에 entry 트랙이 들어와 있다.
- `deploy/multiuser-install`이 한 번 끝나 웹 폴더에 `vault-csp.caddy`가 있다.
- `~/.config/vally/tikk-entry.env`에 `TIKK_ACME_EMAIL`을 채웠다.
- 개발 PC에서 `python3 scripts/test-entry-caddy.py`가 통과했다(`caddy:2.11.9-alpine` 이미지가 없으면 건너뛰므로 먼저 받는다).

저장소 Caddyfile을 서버 파일에 손으로 복사하지 않는다. 지금 컨테이너에는 `TIKK_ACME_EMAIL`이 없어 재적재가 실패한다.

## Caddy 전환 (승인 뒤, 장 밖)

```sh
deploy/entry/caddyctl check
deploy/entry/caddyctl apply
```

`apply`는 새 파일을 검증하고 지금 터널 길이 응답하는지 본 뒤, 지금 컨테이너를 `tikk-caddy-prev`로 멈춰 두고 새 컨테이너를 띄운다. 열려 있던 연결과 WebSocket은 한 번 끊긴다. 새 입구가 응답하지 않으면 스스로 이전 파일과 컨테이너를 되살린다. 확인 범위는 터널 길의 다섯 응답, 직접 포트가 듣는지, 관리 소켓 재적재다. 직접 입구의 인증서는 확인하지 않는다.

전환 뒤 바깥에서 `https://tikk.trading/api/server-mode`와 로그인·시세를 확인하고 `docker rm tikk-caddy-prev`로 확정한다.

되돌리기는 `deploy/entry/caddyctl rollback`이다. 확정 전에는 이전 컨테이너를 되살리고, 확정 뒤에는 `Caddyfile.before-entry`를 되돌려 컨테이너를 다시 시작한다.

## 클라이언트 IP를 api에 알리기

`tikk-api`의 IP 한도(guard G1)는 `TIKK_API_CLIENT_IP_HEADER`가 가리키는 헤더 하나를 읽는다.

| 값 | 전환 전 | 전환 뒤 | `rollback` 뒤 |
| --- | --- | --- | --- |
| `CF-Connecting-IP` | 터널이 준 값 | Caddy가 덮어쓴 값 | 터널이 준 값 |
| `X-Tikk-Client-Ip` | 아무도 채우지 않고, 보낸 사람이 꾸밀 수 있다 | Caddy가 덮어쓴 값 | 아무도 채우지 않고, 보낸 사람이 꾸밀 수 있다 |

`X-Tikk-Client-Ip`로 바꾸려면 `apply`가 끝난 뒤에 바꾸고, `rollback`하기 전에 `CF-Connecting-IP`로 되돌린다. 직접 입구를 바깥에 열기 전에 둘 중 하나가 설정돼 있어야 한다.

## 바깥에 열기

1. 사용자가 공유기에서 서버 PC 주소를 고정하고 WAN `443/TCP` → 서버 PC `8444`를 넘긴다. UPnP는 끈다.
2. 사용자가 ufw에서 `8444/tcp`를 허용한다.
3. 시험 이름의 A 레코드(프록시 끔)를 만든 뒤 `deploy/entry/caddyctl test-host direct.tikk.trading`.
4. 집 밖 회선에서 잰다. 시험 이름은 앱 처리에 `/v1/feed`를 더한 것이다.

```sh
python3 scripts/entry-probe.py --base https://direct.tikk.trading --ws-url wss://direct.tikk.trading/v1/feed --requests 1000 --label "<회선>"
```

5. DNS 전환(실행 전 사용자 확인)은 `rt.` → `vault.` → `gw.` → `tikk.trading` 순서로 한 호스트씩 A 레코드(프록시 끔, TTL 60)로 바꾼다. 바꿀 때마다 `deploy/entry/caddyctl reload`를 하고 바깥에서 인증서와 응답을 본 뒤 다음으로 간다.
6. `deploy/entry/caddyctl test-host off` 뒤 시험 이름 레코드를 지운다.

전환 전의 Caddy는 네 호스트의 인증서를 받으려다 실패하고 간격을 늘려 다시 시도한다. DNS가 아직 Cloudflare를 가리키기 때문이며 로그의 실패는 예상한 것이다. 5번의 `reload`는 기다리지 않고 다시 시도하게 하려는 것이다. 실제 인증서 발급과 `reload` 뒤의 재시도는 로컬에서 확인할 수 없었으므로 3번의 시험 이름에서 먼저 확인한다.

어느 호스트든 레코드를 터널(프록시 켬)로 돌리면 그 호스트는 전환 전 길이다.
