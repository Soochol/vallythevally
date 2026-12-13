# 서버 PC 실서버 운영

실서버(`vally-server`, 키움 실계좌, 포트 8080)를 Tailscale 망의 별도 PC("서버 PC")에서 돌리고, 같은 망의 기기(개발 PC, 폰) 브라우저로 `https://server.<tailnet>.ts.net`에 접속하는 구성의 운영 절차다. 보안 결정은 [ADR 0036](adr/0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md)이다. 개발 PC에서 실서버를 돌리던 때의 배포 설명은 [개발 빌드 문서](development-builds.md)의 "상시 운영"에 있다.

이 문서의 자리표시는 다음과 같다. 실제 값은 저장소에 적지 않는다.

| 자리표시 | 뜻 |
|---|---|
| `<tailnet>` | tailnet의 MagicDNS 이름 |
| `<서버 PC>` | 개발 PC에서 ssh로 부르는 서버 PC의 이름 |
| `<서버 PC 사용자>` | 서버 PC에서 서비스를 돌리는 계정 |

`ssh`, `rsync`, `scp`는 개발 PC에서 `<서버 PC>`로 보낸다. 상대 경로(`~/…`)는 양쪽 모두 각 PC의 홈 기준이다.

## 구성

> 운영자도 `tikk.trading` 정문을 쓴다([ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md)). 운영자 리스너를 내리고 `vally-server.service`를 멈출 수 있는지는 `deploy/operator-retire check --stage a|b`가 판정한다. `VALLY_DEPLOY_OPERATOR_SERVER=off`이면 배포가 `vally-server.service`를 설치하거나 재시작하지 않는다.

```
 Tailscale 망 (WireGuard로 암호화, 내 기기만)
 ┌───────────────────────────┐        ┌──────────────────────────────────────────────┐
 │ 개발 PC                    │        │ 서버 PC                                       │
 │  브라우저 ────────────────┼─https─▶│ tailscale serve :443 (server.<tailnet>.ts.net) │
 │  orch deploy ──ssh────────┼───────▶│   │ http                                      │
 │  모의 서버 127.0.0.1:8081  │        │   ▼                                           │
 │  (실서버 서비스: 꺼 둠)     │        │ vally-server 127.0.0.1:8080 (루프백만)         │
 └───────────────────────────┘        │   Host·Origin: 루프백 + 설정한 ts.net 이름      │
 ┌───────────────────────────┐        │   데이터 ~/vally-data/server, 상태 ~/.local/state│
 │ 폰 (Tailscale 앱)          │─https─▶│                                              │
 └───────────────────────────┘        └──────────────────────────────────────────────┘
```

- 같은 키움 키로 두 서버를 동시에 붙이면 안 된다. 개발 PC의 실서버 서비스는 꺼 둔다.
- 서버는 루프백(`127.0.0.1:8080`)에만 열린다. 공인 IP·LAN 주소·Tailscale IP의 8080은 연결 거부다.
- 443은 `tailscale serve`가 Tailscale 인터페이스에만 연다. 페이지가 https라 `crypto.randomUUID`와 클립보드가 쓰이고, WebSocket은 `wss`로 붙는다.
- Funnel(`tailscale funnel`)은 켜지 않는다. 켜면 공개 인터넷에 열린다.
- 서버는 `VALLY_TAILNET_HOSTS`에 적은 정확한 이름만 자기 Host로 받는다. 접속 범위를 좁히는 것은 Tailscale ACL의 몫이다.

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

수집 데몬은 장 전 준비부터 마감 정리가 끝날 때까지 돌고, 꺼지면 모든 키의 수집과 정리가 끊긴다([ADR 0026](adr/0026-collector-supervisor-collects-common-and-preferred-stocks.md)). 그래서 배포가 앱 서버와 달리 데몬을 바로 재시작하지 않는다. 설치(`collector-install`)와 재시작(`collector-restart`)이 같은 판정(`collector-restart --check`)을 거친다. 수집 시간 밖이면 설치가 제자리 파일을 바로 바꾸고, 안이면 새 판을 옆 자리에만 둔다.

`collector restart-window`는 데몬이 쓰는 `ScheduleSettings`와 `Calendar`로 판정하고 한 줄을 출력한다(탭으로 나눈다). 달력은 네트워크 없이 데이터 폴더의 특일정보 캐시와 `calendar/overrides.json`만 읽는다.

| 지금 | 출력 | 배포 |
|---|---|---|
| 수집 시간(판단 시각 07:20부터 마감 시각 20:05 + 정리 여유 120분 = 22:05 전까지) 밖 | `now` | 바로 재시작 |
| 수집 시간 안인데 쉬는 날(주말, 공휴일, KRX 휴장일, 수정 파일의 임시 휴장) | `now` | 바로 재시작 |
| 수집 시간 안, 관측일, 마감 전이거나 `store/<오늘>/complete.json`이 없거나 `store/<오늘>.tmp/`가 남음 | `wait` + 오늘 마감 정리 여유가 끝나는 시각 | 예약 |
| 수집 시간 안인데 오늘이 쉬는 날인지 알 수 없음(특일정보 캐시가 없고 못 받는 해 등) | `wait` + 같은 시각 | 예약 |
| 마감 뒤이고 `complete.json`이 있고 `.tmp`가 없음 | `now` | 바로 재시작 |

수집 시간 밖은 달력을 보지 않는다. 그 시각에는 쉬는 날이든 아니든 데몬이 수집하지 않기 때문이다. 정리가 실패해 `complete.json`이 끝내 없어도 정리 여유가 지나면 재시작한다. 데몬은 다음 날 시작이나 데몬 시작 때 정리를 다시 한다([수집기 문서](hoga-collector.md)의 "데몬 재시작 규칙"). 예약이 걸린 시각에는 판정 없이 재시작하며, 그 시각은 정리 여유가 끝난 뒤라 수집 시간 밖이다. 수집 시간 안에는 돌고 있는 옛 데몬이 그날의 `finalize`와 다시 띄우는 `collect` 자식을 `~/.local/bin/collector`로 띄운다. 그래서 `collector-install`은 수집 시간 안이면 제자리 파일을 건드리지 않고 새 판을 같은 폴더의 `<이름>.next`에만 둔다(`collector.next`, `vally-collector-alert-telegram.next`, 유닛 둘의 `.next`). 같은 날 배포를 다시 하면 `.next`는 마지막 판 하나만 남고(제자리와 같은 판이면 지운다) 예약도 하나다. 마감 뒤 예약된 `collector-restart --scheduled`가 `.next`를 rename으로 제자리에 옮긴 뒤 재시작한다. 수집 시간 밖이면 전부 바로 바꾸고 `.next`는 지운다. 판정이 실패하면 안전한 쪽인 옆 자리에 둔다. 설치된 `collector`가 없으면(첫 설치) 돌고 있는 데몬이 없으므로 바로 둔다. 판정은 이번에 빌드한 `target/release/collector`의 `restart-window`로 한다. 재시작 단계의 `now` 판정도 `.next`를 옮기므로 두 단계 사이에 시각이 마감 쪽으로 넘어가도 새 판이 쓰인다.

설치와 재시작은 같은 판정을 쓴다. 설치가 `now`로 판정하고 제자리 파일을 바꿨으면 유닛 폴더에 `.vally-collector-install-verdict`(내용 `now`)를 남기고, 재시작 단계는 그 파일이 30분 안의 것이면 자기 `--check`를 다시 묻지 않고 바로 재시작한다. 두 단계 사이에 수집 시간이 막 시작됐어도(07:20 직전 설치) 새 판이 든 파일과 옛 데몬이 섞인 채 하루를 보내지 않는다. 그때의 재시작은 시작 시각 직후라 데몬이 그날 일정을 처음부터 도는 쪽이다. 설치가 `wait`로 판정했으면 파일을 지우고, 재시작 단계는 자기 `--check`로 정한다(그 사이 마감 정리 여유가 끝났으면 `now`). 파일은 재시작 단계가 읽으면 지우고, 30분이 지난 파일은 무시하고 지운다.

경보 스크립트와 유닛도 같은 규칙이다. 유닛을 돌고 있는 데몬 옆에서 바로 `daemon-reload`하면 데몬 프로세스는 그대로이지만 유닛 정의가 바뀐다. 그 상태에서 데몬이 죽으면 `Restart=on-failure`가 옛 실행 파일을 새 유닛의 `ExecStart=`·`Environment=`로 다시 띄우고, 옛 바이너리가 모르는 인수면 종료 코드 2로 `RestartPreventExitStatus=2`에 걸려 수집이 끊긴다. 그래서 유닛은 재시작 직전에 옮기고 그때 `daemon-reload`를 한다. 경보 스크립트는 경보 유닛과 짝이라 같이 미룬다. 옮기는 동안 파일마다 옛 판을 `<이름>.prev`로 하드링크해 두고, `daemon-reload`가 실패하면 옮긴 파일을 모두 옛 판으로 되돌리고(새 판은 `.next`로 돌아가 다음에 다시 옮긴다) 재시작하지 않는다. 그래서 실행 파일만 새 판이 되는 섞임은 없다. 되돌린 뒤 유닛 폴더의 `.vally-collector-reload-pending` 표시가 남고, 다음 `collector-install`(수집 시간 안이어도)이나 `collector-restart`가 표시가 있는 동안 다시 reload한다. 예약 실행(`--scheduled`)과 시작 전 정리(`--before-start`)가 이렇게 멈추면 `~/.local/bin/vally-collector-alert-telegram`으로 텔레그램 경보를 보낸다(스크립트가 없으면 건너뛴다). 배포가 부른 재시작 단계는 실패가 배포 출력에 나오므로 경보하지 않는다. 승격은 유닛 폴더의 `.vally-collector-deploy.lock`을 `flock`으로 잡고 하므로(설치의 두기도 같은 잠금) 예약 실행과 배포의 재시작 단계가 겹치면 늦은 쪽이 기다렸다가 옮길 것이 없어 그대로 이어간다. 재시작과 `VALLY_COLLECTOR_STABLE_SECONDS` 동안의 확인은 별도의 `.vally-collector-restart.lock`으로 한 번에 하나만 돌아, 겹친 다른 재시작이 확인 중에 비활성 상태를 보고 실패하지 않는다. 재시작 잠금을 얻은 뒤 두 가지를 본다. 승격 뒤 데몬 실행 파일과 데몬 유닛의 내용이, 이 실행이 시작된 뒤 다른 재시작이 확인까지 마친 판과 같으면 다시 재시작하지 않고 그 사실을 한 줄로 남기며 성공한다. 판단 근거는 시각이 아니라 `.vally-collector-last-restart`의 재시작 번호다. 이 파일의 첫 줄은 확인을 마친 재시작의 횟수이고 나머지는 그때 판의 체크섬이다. 이 실행은 시작할 때 번호를 읽어 두고 잠금을 얻은 뒤 번호가 커졌는지 본다. 그래서 벽시계가 뒤로 가도 영향이 없다. 번호를 읽지 못하거나 깨졌으면 건너뛰지 않고 재시작한다. 판이 달라졌거나 앞선 재시작이 이 실행이 시작되기 전에 끝났으면 재시작한다. 같은 판이어도 데몬이 지금 active가 아니면 재시작한다. 재시작하기 직전에 체크섬을 지우므로 확인에 실패한 재시작은 번호만 남고 건너뛸 근거가 되지 않는다. 재시작 잠금의 대기는 확인 시간에서 끌어내 `VALLY_COLLECTOR_STABLE_SECONDS + VALLY_COLLECTOR_LOCK_SECONDS`초이다(`VALLY_COLLECTOR_LOCK_SECONDS`는 확인 시간과 같은 규칙의 정수다). 앞선 재시작의 승격·`systemctl restart`·확인이 이 안에 끝나야 하므로 데몬이 멈추는 데 오래 걸리면(유닛의 `TimeoutStopSec`) `VALLY_COLLECTOR_LOCK_SECONDS`를 올린다(앞선 재시작이 다른 확인 시간으로 돌았다면 그 시간이 이 대기보다 길 수 있다). 승격의 `.vally-collector-deploy.lock`은 `VALLY_COLLECTOR_LOCK_SECONDS`(120)초 넘게 못 잡으면 실패한다. 링크가 가리키는 곳을 `readlink -f`로 못 풀면 링크를 일반 파일로 바꾸지 않고 실패한다. 설치된 파일이 심볼릭 링크이면 링크를 두고 링크가 가리키는 파일을 바꾼다(`.next`도 그 파일 옆에 둔다). 예약된 재시작이 실패하면 배포 출력에는 나오지 않으므로 `journalctl --user -u vally-collector-restart.service`와 데몬 경보로 본다. 예약은 `systemd-run`의 일회 타이머라 서버 PC가 재부팅되면 사라진다. 그래서 데몬 유닛은 `ExecStartPre=-%h/.local/bin/vally-collector-restart --before-start`로 시작 직전에 `.next`를 전부 옮긴다(`collector-install`이 이 스크립트를 `collector-restart`의 사본으로 늘 함께 설치한다). 이 시각에는 옛 데몬과 자식이 없으니 파일을 바꿔도 돌고 있는 프로세스를 깨지 않고, 재부팅이든 `Restart=on-failure`든 어차피 데몬을 새로 띄우는 때다. 그래서 장중에 재부팅으로 뜬 데몬도 수집 시간을 보지 않고 새 판으로 뜬다. "재시작은 마감 뒤"는 돌고 있는 데몬을 배포가 끊지 않는다는 규칙이고 이미 꺼진 데몬을 켜는 일에는 걸리지 않는다. 데몬 유닛(`vally-collector.service`)이 같이 바뀌었으면(경보 유닛만 바뀐 때는 `daemon-reload`만 한다) 이미 읽힌 옛 정의로 이번 시작이 진행되므로 정리가 `daemon-reload`를 한 뒤 10초 뒤에 한 번 다시 시작하도록 `systemd-run`으로 걸어 새 정의를 쓴다. `-` 접두어라 이 정리가 실패하거나 스크립트가 없어도 데몬은 뜬다. `VALLY_COLLECTOR_LOCK_SECONDS`가 잘못된 값이면 정리는 승격하지 않고 경고 한 줄을 남긴 뒤 종료 코드 2로 끝나며 데몬은 옛 판으로 뜬다. 그래도 자식과 데몬의 줄 JSON 프로토콜 버전(ADR 0026)이 호환되지 않게 바꾸는 배포는 마감 뒤에 한다. 

Node와 pnpm은 fnm으로 깔려 있어 비대화형 ssh의 PATH에 없다(`bash -lc`에서만 보인다). cargo는 `~/.cargo/bin`에 있다. 배포 스크립트(`deploy/web-build`)는 fnm 설치 경로 `~/.local/share/fnm/node-versions/v<버전>/installation/bin`을 `VALLY_NODE_BIN`으로 받아 PATH에 넣는다. 버전은 `ls ~/.local/share/fnm/node-versions`로 확인한다.

최초 빌드는 개발 문서의 명령과 같다.

```sh
cd ~/apps/vallythevally
flock "$(git rev-parse --path-format=absolute --git-common-dir)/compile.lock" env CARGO_BUILD_JOBS=4 cargo build --locked --release -p server
cd web
pnpm install --frozen-lockfile
pnpm build
```

비대화형 셸에서 같은 명령이 돌아야 배포가 된다. 다음이 모두 경로를 찾는지 확인한다(`<버전>`은 위에서 확인한 값).

```sh
ssh -o BatchMode=yes <서버 PC> 'PATH="$HOME/.local/share/fnm/node-versions/v<버전>/installation/bin:$PATH" sh -c "node --version && pnpm --version"'
ssh -o BatchMode=yes <서버 PC> 'PATH="$HOME/.cargo/bin:$PATH" cargo --version'
```

### systemd 사용자 서비스

저장소의 [`deploy/systemd/vally-server.service`](../deploy/systemd/vally-server.service)를 그대로 복사하고, 서버 PC 고유 설정(`VALLY_TAILNET_HOSTS` 등)은 드롭인(`~/.config/systemd/user/vally-server.service.d/host.conf`)에 둔다. 이렇게 분리해야 이후 `deploy/server-install`이 저장소 유닛의 새 환경 변수·옵션을 덮어써도 호스트 설정이 유지된다.

```sh
mkdir -p ~/.config/systemd/user/vally-server.service.d ~/.config/vally ~/vally-data/server
cp ~/apps/vallythevally/deploy/systemd/vally-server.service ~/.config/systemd/user/
```

드롭인 `~/.config/systemd/user/vally-server.service.d/host.conf`:

```ini
[Service]
Environment=VALLY_TAILNET_HOSTS=server.<tailnet>.ts.net
```

- `VALLY_HOGA_DATA_DIR`은 수집 데이터 폴더(`%h/vally-data/hoga`)다. 호가 복기(`store/`)와 수집 거래원 API(`store/`, [수집 거래원 API](collected-brokers-api.md))가 이 경로를 읽고, `VALLY_SHARED_DATA_DIR`이 없을 때는 분 호가 조회 API와 당일 종목 흐름(`symbol-flow/`)이 `<VALLY_HOGA_DATA_DIR>/shared`를 대체 폴더로 읽는다(다른 공용 자료 전환은 켜지 않는다).
- `VALLY_TAILNET_HOSTS`는 포트 없는 MagicDNS 전체 이름이다. 쉼표로 여러 개를 적을 수 있다. `.ts.net`으로 끝나지 않는 값, 포트·스킴·경로가 붙은 값, 와일드카드, IP는 서버가 시작하지 않는다.
- 이름이 `tailscale serve`가 쓰는 이름과 같아야 한다. 서버 PC에서 `tailscale status --json`의 `Self.DNSName`(끝의 점 제외)이 그 이름이다.
- 이 단계에서는 `daemon-reload`만 한다. `enable --now`는 서버 PC 준비가 끝난 뒤 한다.

```sh
systemctl --user daemon-reload
```

사용자 서비스가 로그아웃 뒤와 재부팅 뒤에도 돌도록 linger를 켠다.

```sh
sudo loginctl enable-linger <서버 PC 사용자>
loginctl show-user <서버 PC 사용자> --property=Linger
```

두 번째 명령이 `Linger=yes`를 보여야 한다.

### 공용 자료 키 배정표

수집 데몬이 공용 자료를 만들 `rest` 키와 일의 배정은 서버 PC의 `~/.config/vally/collector-shared.json`에 둔다([형식과 예시](collector-shared-data.md#키-배정표)). 유닛의 `VALLY_SHARED_CONFIG`가 이 경로이고 `--shared-config`로 넘어간다. 권한은 600으로 두고 비밀값은 적지 않는다(키 이름과 한도만 있다). 파일이 없으면 공용 자료 일은 돌지 않는다.

- 데몬은 매일 07:35에 이 파일을 다시 읽으므로 배정을 바꾸는 데 재시작이 필요 없고 바뀐 배정은 그날 07:55에 뜨는 자식부터 쓴다. 읽지 못하면 직전 배정으로 돌고 상태 API에 경보가 난다.
- `rest` 키는 `collector-keys.json`(형식 버전 2, `role: rest`)에 적는다. 한투 키는 서버의 한투 키(`VALLY_KIS_APP_KEY`)와 다른 키여야 한다.
- 한도 확인(ADR 0035의 미확인 사항) 전에는 `rest` 키마다 `total_per_second: 5`를 켠 배정으로 돈다. 확인 방법은 [키별 TR 사용량](collector-shared-data.md#키별-tr-사용량)의 B5 규칙이고 줄은 `~/vally-data/hoga/usage/<날짜>.jsonl`에 남는다.
- 이 변경으로 데몬과 자식의 줄 JSON 형식이 버전 2가 된다. 데몬 재시작은 마감 뒤에만 되므로(위 "수집 데몬 재시작") 배포한 날 새 판은 마감 뒤에 켜지고 다음 관측일부터 자료를 만든다.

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

- 첫 설치 뒤에는 `orch deploy`의 `collector-install`이 이 유닛도 저장소 판으로 바꾼다. 수집 시간 안이면 `.next`에 두고 마감 뒤 `collector-restart`가 옮긴다.
- 값을 바꿀 때는 유닛 파일이 아니라 `systemctl --user edit vally-financials.service`의 드롭인에 둔다.
- 데몬이 재시작되면 `PartOf=` 때문에 이 유닛도 함께 다시 뜬다. 혼자 다시 띄울 때는 `systemctl --user restart vally-financials.service`다. 수집은 일지로 이어진다.
- 종료 코드 2(인수 오류, 키 파일 권한·내용, 쓰기 잠금을 못 쥠)는 다시 띄우지 않는다. `journalctl --user -u vally-financials.service`로 이유를 본다.

### 스크리너 유닛 첫 설치

스크리너 저장소(`screener.duckdb`)는 수집기의 별도 프로세스 `collector screener run`이 갱신하고 사본(`screener-copy.duckdb`)을 내보낸다([수집기 문서](hoga-collector.md#스크리너-프로세스), [ADR 0075](adr/0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md)). `collector-install`은 서버 모드 전환 전제가 필요한 `vally-screener.service`는 이미 설치된 경우만 바꾸므로 처음 설치는 손으로 한다. 새 `collector`가 `~/.local/bin/collector`에 들어간 뒤여야 하며(수집 시간 안에 배포했으면 마감 뒤 데몬 재시작이 `.next`를 옮긴 다음), 감독 데몬에 `--query-pool`이 켜져 있고 `vally-server`가 사본 모드(`VALLY_SCREENER_MODE=copy`)로 전환된 상태여야 한다.

```sh
cp ~/apps/vallythevally/deploy/systemd/vally-screener.service ~/.config/systemd/user/
systemd-analyze --user verify ~/.config/systemd/user/vally-screener.service
systemctl --user daemon-reload
systemctl --user enable --now vally-screener.service
systemctl --user is-active vally-screener.service
~/.local/bin/collector screener status
```

- 첫 설치 뒤에는 `orch deploy`의 `collector-install`이 이 유닛도 저장소 판으로 바꾼다. 수집 시간 안이면 `.next`에 두고 마감 뒤 `collector-restart`가 옮긴다.
- 값을 바꿀 때는 유닛 파일이 아니라 `systemctl --user edit vally-screener.service`의 드롭인에 둔다.
- 데몬이 재시작되면 `PartOf=` 때문에 이 유닛도 함께 다시 뜬다. 혼자 다시 띄울 때는 `systemctl --user restart vally-screener.service`다. 갱신은 목표일 비교와 재조회 큐로 이어진다.
- 종료 코드 2(인수 오류, 쓰기 잠금을 못 쥠)는 다시 띄우지 않는다. `journalctl --user -u vally-screener.service`로 이유를 본다.

### ETF 유닛 첫 설치

ETF 원자료(구성내역 PDF와 상장좌수)는 수집기의 별도 프로세스 `collector etf run`이 장 마감 뒤에 모은다([ETF API](etf-api.md#일별-구성내역-수집)). `collector-install`은 키 파일과 서버 수집 끔 전제가 필요한 `vally-etf.service`는 이미 설치된 경우만 바꾸므로 처음 설치는 손으로 한다. 새 `collector`가 `~/.local/bin/collector`에 들어간 뒤여야 하며(수집 시간 안에 배포했으면 마감 뒤 데몬 재시작이 `.next`를 옮긴 다음), 거래소 자료 키 파일(`~/.config/vally/krx-api-key`, 권한 600)이 준비되고 `vally-server`에 `VALLY_ETF_COLLECT=off`가 적용된 상태여야 한다.

```sh
cp ~/apps/vallythevally/deploy/systemd/vally-etf.service ~/.config/systemd/user/
systemd-analyze --user verify ~/.config/systemd/user/vally-etf.service
systemctl --user daemon-reload
systemctl --user enable --now vally-etf.service
systemctl --user is-active vally-etf.service
```

- 첫 설치 뒤에는 `orch deploy`의 `collector-install`이 이 유닛도 저장소 판으로 바꾼다. 수집 시간 안이면 `.next`에 두고 마감 뒤 `collector-restart`가 옮긴다.
- 값을 바꿀 때는 유닛 파일이 아니라 `systemctl --user edit vally-etf.service`의 드롭인에 둔다.
- 실시간 수집 유닛(`vally-collector.service`)과 별개 프로세스이며 `CPUWeight=20`, `IOWeight=20`으로 낮게 둔다. `PartOf=vally-collector.service`로 데몬 재시작 시 함께 다시 뜬다.
- 종료 코드 2(인수 오류, 키 파일 권한·내용 오류)는 다시 띄우지 않는다. `journalctl --user -u vally-etf.service`로 이유를 본다.

### tailscale serve

명령과 확인은 다음과 같다.

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8080
tailscale serve status
```

`serve status`가 `https://server.<tailnet>.ts.net`을 `http://127.0.0.1:8080`으로 넘기는 것으로 보여야 한다. Funnel은 켜지 않는다. 이 tailnet은 HTTPS 인증서 기능이 켜져 있어야 한다. 인증서를 받으면 기기 이름과 tailnet 이름이 공개 인증서 기록(CT 로그)에 남는다.

## 자료와 상태 파일

| 경로 | 내용 | 비고 |
|---|---|---|
| `~/vally-data/server/vally.db`, `vally.db-wal`, `vally.db-shm` | 사용자 DB(SQLite WAL) | |
| `~/vally-data/server/screener.duckdb` | 스크리너 저장소 | |
| `~/vally-data/server/financials.db` | 재무 DB. 수십 GB | |
| `~/vally-data/server/market-samples/` | 시장 표본 | 있으면 |
| `~/.config/vally/server.env` | 설정과 비밀값 | 권한 600 |
| `~/.local/state/vallythevally/kiwoom-keys.json` | 실전 키 목록(증권사마다 최대 5개)과 시세 공급원 키 표시. 항목마다 증권사 칸(`kiwoom`/`kis`)이 있고, 칸이 없는 옛 항목은 키움으로 읽는다. 옛 `kiwoom-key.json`은 처음 켤 때 이 파일로 옮겨지고 지워진다 | 권한 600 |
| `~/.local/state/vallythevally/kiwoom-orders.json` | 주문 사용 스위치 | |
| `~/.local/state/vallythevally/token.json`, `token.<키 ID>.json` | 접근 토큰(키마다 하나) | |
| `~/.local/state/vallythevally/kis-token.json`, `kis-token.<해시>.json` | 한투 접근 토큰(한투 키마다 하나). 앱키 해시, 마지막 발급 요청 시각, 끊어 둠 기록이 함께 있다. 환경 한투 키는 `kis-token.json`(`VALLY_KIS_TOKEN_PATH`), 화면에서 저장한 한투 키는 앱키 해시 앞 8자를 붙인 이름이다 | 한투 키를 쓸 때만 있다. 권한 600 |
| `~/.local/state/vallythevally/kiwoom-ip.json`, `kiwoom-ip.<키 ID>.json` | 등록 IP 확인 상태(키마다 하나) | 있으면 |

비밀값 파일(`server.env`, `kiwoom-*.json`, `token*.json`, `kis-token*.json`)의 규칙:

- 파일째 다룬다. `cat`, `diff`, `grep`, 로그 출력으로 내용을 보지 않는다.
- 권한이 600인지 `stat`로만 확인한다.
- 커밋하거나 이슈·PR·메신저에 적지 않는다.

### 한투 환경 변수

`server.env`에 적는다. 값은 이 문서에 적지 않는다([ADR 0039](adr/0039-kis-key-and-token-are-vally-only.md)).

| 변수 | 뜻 | 비고 |
|---|---|---|
| `VALLY_KIS_APP_KEY`, `VALLY_KIS_APP_SECRET` | 한투 앱키와 시크릿 | 둘 다 적거나 둘 다 비운다. hoga-ops와 공유하지 않는다. 모의 서버(`VALLY_KIWOOM_ENV=mock`)에는 적지 않는다 |
| `VALLY_KIS_BASE_URL`, `VALLY_KIS_WS_URL` | 한투 REST·실시간 주소 | 시험용이다. 공식 실전 주소나 루프백만 되고 둘 다 적거나 둘 다 비운다. 비우면 공식 주소다 |
| `VALLY_KIS_TOKEN_PATH` | 한투 토큰 파일 | 기본은 `VALLY_TOKEN_PATH`와 같은 폴더의 `kis-token.json`이다 |

환경 한투 키는 키 목록에 읽기 전용 줄(키 ID `env-kis`)로 보이고 한투 키 5개 가운데 하나로 센다. 목록 순서는 키움 환경 키, 한투 환경 키, 파일 키다. 연결 규칙(자동 연결, 끊어 둠, 차단 기억, 발급 간격)은 키움 키와 같고, 한투 키가 멈춰도 키움 키는 연결된 채다([ADR 0043](adr/0043-market-source-is-one-key-of-either-broker-and-switching-drops-the-cache.md)).

## 키움 상류 상태 보기

키움이 점검 페이지나 502·503·504로 답하면 조회는 공유 관문(Outage 관문)으로 늦춰지고 스스로 복구한다([ADR 0078](adr/0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)). 상태는 운영자 리스너에서만 본다. 공개 주소에는 이 경로가 없다.

```sh
curl -sS http://127.0.0.1:8080/api/system/kiwoom/health
```

- `health.phase`: `up`·`suspect`·`outage`·`probing`·`recovering`. `nextProbeMs`는 다음 확인 시각(Unix 밀리초)이다.
- `gates.shared`: 공유 관문이 닫혔으면 사유(`reason`), 열리는 시각(`until`, Unix 초), 확인 요청 중인지(`probing`). 열려 있으면 `null`이다. `upstreamDownSince`는 상류 장애를 처음 본 시각이다.
- `gates.paths`: TR(`apiId`)마다 닫힌 경로 관문(`stopped: false`)과 멈춘 경로(`stopped: true`). 칸은 `shared`와 같다.

텔레그램이 설정돼 있으면 `outage`로 들어갈 때(P1), 다시 `up`이 될 때(해소), 응답 형식 오류로 TR 하나의 긴 경로 관문이 처음 닫힐 때(P2) 알림이 간다.

멈춘 경로를 원인을 고친 뒤 바로 풀려면 서버를 다시 켜는 대신:

```sh
curl -sS -X POST http://127.0.0.1:8080/api/system/kiwoom/paths/reset
```

경로 멈춤, 경로 관문, 긴 경로 관문 횟수가 모두 풀린다. 공유 관문과 인증 멈춤은 그대로다. 인증 멈춤은 시스템 설정에서 다시 연결해 푼다.

상류 장애 중 차트 봉은 저장 자료(스크리너 사본 일봉, 닫힌 날 분봉 판)로 자동으로 채워진다. 응답의 `source`가 `saved`다. 장애 판정을 기다리지 않고 미리 저장 자료로만 답하게 하려면(최대 24시간):

```sh
curl -sS -X POST http://127.0.0.1:8080/api/system/kiwoom/saved-only -H 'content-type: application/json' -d "{\"until\": $(( $(date +%s) + 3600 ))}"
curl -sS -X DELETE http://127.0.0.1:8080/api/system/kiwoom/saved-only
```

지금 값은 `health` 응답의 `savedOnlyUntil`(Unix 초, 꺼져 있으면 `null`)이다. 서버를 다시 켜면 풀린다.

## 시세 공급원 바꾸기

시세 공급원은 키 목록의 키(키움이든 한투든) 가운데 하나다. 고른 값은 `kiwoom-keys.json`에 남아 서버를 다시 켜도 이어진다. 바꾸는 규칙은 [ADR 0043](adr/0043-market-source-is-one-key-of-either-broker-and-switching-drops-the-cache.md)이다.

1. 바꾸기 전 상태를 저장해 둔다.

   ```sh
   curl -sS http://127.0.0.1:8080/api/system/market-source
   curl -sS http://127.0.0.1:8080/api/system/kiwoom/keys
   ```

2. 시스템 설정의 키 목록에서 새 공급원으로 쓸 키를 시세용으로 고른다. 서버는 `PUT /api/system/kiwoom/market-key`로 그 키 ID를 받는다.
3. 바꾸는 순간 실시간 시세가 잠깐 끊기고, 열린 화면은 07:45 비우기와 같이 새 공급원에서 다시 받는다. 새 키가 토큰을 새로 받아야 하는데 발급 간격 안이면 그 간격이 지날 때까지 시세가 없다.

확인:

```sh
curl -sS http://127.0.0.1:8080/api/system/market-source
journalctl --user -u vally-server.service -n 200 --no-pager
```

- `market-source` 응답의 증권사와 키 ID가 고른 키이고 연결 상태가 연결됨이다. 응답에 시크릿, 전체 앱키, 계좌번호가 없어야 한다.
- 순위·시장 개요·투자자를 받는 증권사는 공급원과 상관없이 연결된 키움 키가 있으면 키움이다. 키움 키가 없으면 한투이고, 한투에 없는 항목은 `unsupported_by_source`다.
- 연결된 키움 키가 없으면 스크리너 갱신이 거절된다. 스크리너 실행과 검색은 된다.
- 로그에 새 공급원의 연결이 보이고 반복되는 오류가 없다.

되돌리려면 같은 방법으로 앞서 저장한 키 ID를 다시 시세용으로 고른다.

## 배포(orch deploy)

배포 스크립트는 이 저장소의 `deploy/`에 있고 대상 SHA의 checkout에서 돈다. `orch deploy`가 대상 SHA를 정해 checkout을 pull하고, 단계마다 `deploy.json`의 `steps`·`restart`·`after`를 차례로 부른다. 스크립트는 fetch·merge를 하지 않는다. checkout 맞춤은 orch의 몫이고, `server-build`는 orch가 주는 `ORCH_DEPLOY_SHA`가 checkout HEAD와 같은지만 한 번 더 본다. 스크립트는 자기 위치(`deploy/`의 부모)를 checkout 뿌리로 쓰므로 checkout 경로를 박지 않는다.

### 스크립트와 환경 변수

| 스크립트 | 하는 일 | 환경 변수(기본값) |
|---|---|---|
| `deploy/server-build` | `ORCH_DEPLOY_SHA`가 있고 checkout HEAD와 다르면 `cargo`를 부르지 않고 실패한다. 같으면 공용 `compile.lock`(`git rev-parse --git-common-dir` 아래)을 `flock`으로 잡고 `cargo build --locked --release -p server`를 한다 | `VALLY_CARGO_BIN`(`$HOME/.cargo/bin`): PATH 앞에 더할 cargo 폴더. `VALLY_BUILD_JOBS`(`4`): `CARGO_BUILD_JOBS` |
| `deploy/server-install` | 이미 설치된 `vally-server.service`를 저장소 판으로 원자 교체(모드 644, 심볼릭 링크 유지)하고 바뀐 때만 `systemctl --user daemon-reload`를 부른다(실패하면 `.vally-server-reload-pending`을 남겨 다음 실행에서 다시 부른다). 설치된 유닛에 저장소 판과 `vally-server.service.d/*.conf` 드롭인 어디에도 없는 호스트 `Environment=` 키(`VALLY_TAILNET_HOSTS` 등)가 남아 있으면 키 이름만 알리고 종료 코드 2로 멈춰 호스트 설정이 사라지는 것을 막는다. 유닛이 설치되지 않았거나 `VALLY_DEPLOY_OPERATOR_SERVER=off`이면 건너뛴다 | `VALLY_SYSTEMD_USER_DIR`(`${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user`), `VALLY_DEPLOY_OPERATOR_SERVER`(`on`\|`off`, 기본 `on`) |
| `deploy/web-build` | `web/`에서 `pnpm install --frozen-lockfile` 뒤 `pnpm build` | `VALLY_NODE_BIN`(필수): node와 pnpm이 있는 폴더로, `~` 없는 절대 경로다. 없거나 그 폴더에 `pnpm`이 없으면 0이 아닌 코드로 멈추고 찾는 법을 알린다. `VALLY_CARGO_BIN`, `VALLY_BUILD_JOBS`는 위와 같다 |
| `deploy/collector-build` | `server-build`와 같은 방식으로 `ORCH_DEPLOY_SHA`와 checkout HEAD를 대조하고 공용 `compile.lock`을 잡은 뒤 `cargo build --locked --release -p collector`를 한다 | `VALLY_CARGO_BIN`, `VALLY_BUILD_JOBS`: `server-build`와 같다 |
| `deploy/collector-install` | `target/release/collector`를 `~/.local/bin/collector`로, `collector-restart`를 `~/.local/bin/vally-collector-restart`(데몬 유닛의 시작 전 정리)로, 전제 조건 없는 수집기 사용자 유닛(`vally-collector.service`, `vally-collector-alert.service`, `vally-history.service`)과 이미 설치된 경보 스크립트(`vally-collector-alert-telegram`)·전환형 유닛(`vally-financials.service`, `vally-screener.service`, `vally-etf.service`)을 저장소 판으로 맞춘다. 전제 조건이 없는 수집기 사용자 유닛은 아직 설치되지 않았어도 배포 시 첫 설치하며(`systemctl --user mask`로 `/dev/null`을 가리키는 유닛은 건너뛴다), 중간 실패 시 부분 `.next` 파일을 남기지 않도록 2단계로 stage한다. 승격 시 `systemctl --user daemon-reload` 뒤 `[Install]` 절이 있는 새 유닛은 `systemctl --user enable`까지 처리하고(`vally-collector-alert.service`처럼 `[Install]`이 없거나 이미 설치돼 있던 유닛은 `enable`하지 않는다), 새로 활성화된 보조 유닛(`vally-history.service` 등)은 `.vally-collector-start-pending`에 기록해 `collector-restart`가 `vally-collector.service` 재시작 확인 직후 `systemctl --user start`로 기동한다. `enable` 실패 시 앞서 활성화한 유닛을 `disable`하고 옮긴 파일을 `.next`로 되돌린 뒤 `daemon-reload`를 다시 수행해 메모리 상태까지 일치시킨다. 수집 시간 밖(`collector-restart --check`가 `now`)이면 같은 폴더에 새 파일을 쓰고 rename해 바로 바꾸고(돌고 있는 데몬의 실행 파일이 깨지지 않는다) 남은 `.next`를 지운다. 수집 시간 안이면 제자리 파일은 그대로 두고 `<이름>.next`로만 둔다(위 "수집 데몬 재시작"). 내용이 같으면 건드리지 않는다. 바뀐 유닛이나 새 유닛이 제자리에 들어갈 때만 `systemctl --user daemon-reload`를 부르고, 실패하면 다음 실행(수집 시간 안의 설치 포함)이 다시 부른다. 수집 시간 밖이면 `.vally-collector-install-verdict`를 남기고 안이면 지운다(위 "수집 데몬 재시작"). 파일을 두는 동안 `.vally-collector-deploy.lock`을 잡는다. `.next`가 같은 내용이어도 모드는 다시 맞춘다. 설치되지 않은 경보 스크립트(`vally-collector-alert-telegram`)와 전환형 유닛(`vally-financials.service`, `vally-screener.service`, `vally-etf.service`)은 만들지 않고 건너뛴다. 유닛 모드는 저장소 파일 모드와 상관없이 644다. 설치된 유닛이 심볼릭 링크면 링크를 두고 가리키는 파일을 바꾼다. `vally-server.service`는 `deploy/server-install`이 맡으므로 건드리지 않는다. 서버 PC에서 유닛을 고칠 때는 `systemctl --user edit`의 드롭인(`<유닛>.d/`)으로 한다. 유닛 파일 자체를 고치면 이 단계가 저장소 판으로 덮는다 | `VALLY_COLLECTOR_BIN_DIR`(`$HOME/.local/bin`), `VALLY_SYSTEMD_USER_DIR`(`${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user`). 판정에는 재시작 단계와 같은 `VALLY_DATA`, `VALLY_COLLECTOR_SCHEDULE_ARGS`, `VALLY_COLLECTOR_FINALIZE_MINUTES`를 쓴다 |
| `deploy/collector-restart` | 데몬을 재시작해도 되는지 `collector restart-window`(데몬과 같은 달력·시각 설정, 아래 "수집 데몬 재시작")로 판정한다. 수집 시간 밖이거나 쉬는 날이면 바로 재시작하고 `VALLY_COLLECTOR_STABLE_SECONDS`초 동안 active인지 본다. 중간에 active가 아니면 `journalctl` 안내와 함께 실패한다. 수집 시간 안이거나 판정이 불확실하면 재시작하지 않고 `systemd-run --user`의 일회 타이머(`vally-collector-restart`) 하나를 마감 정리 여유가 끝나는 시각에 걸고, 이미 있던 예약은 새 시각으로 바꾼다. 어느 쪽인지 출력에 한 줄로 남는다. 타이머는 `VALLY_COLLECTOR_SERVICE`, `VALLY_COLLECTOR_STABLE_SECONDS`, `VALLY_COLLECTOR_BIN`, `VALLY_SYSTEMD_USER_DIR`를 `--setenv`로 이어받아 `collector-restart --scheduled`를 불러 판정 없이 재시작한다. 재시작 전에는 늘 `.next`를 제자리로 옮기고(유닛이 바뀌면 `daemon-reload`) `systemctl --user restart`를 한다. 수동 인수는 `--check`(판정만 출력. 공용 자료 일이 꺼진 설정이면 `collector shared-check`의 경고를 stderr에 한 줄 더하고 판정과 종료 코드는 그대로다. [공용 자료](collector-shared-data.md#키-배정표)), `--promote`(`.next` 옮기기만), `--retry-reload`(남은 reload 표시만 다시), `--before-start`(데몬 유닛의 `ExecStartPre=`가 부르는 정리), `--validate`(두 초 값만 검사하고 끝. `collector-install`이 아무것도 바꾸기 전에 부른다)가 있다. 설치 단계의 판정 파일이 30분 안의 `now`면 자기 판정을 묻지 않고 재시작한다 | `VALLY_COLLECTOR_SERVICE`(`vally-collector.service`), `VALLY_COLLECTOR_BIN`(`$HOME/.local/bin/collector`), `VALLY_DATA`(`$HOME/vally-data/hoga`): 유닛의 `VALLY_DATA`와 같아야 한다. `VALLY_KEYS`(`$HOME/.config/vally/collector-keys.json`), `VALLY_SHARED_CONFIG`(`$HOME/.config/vally/collector-shared.json`), `VALLY_STATE`(`$HOME/.local/state/vallythevally/collector`): `--check`의 공용 자료 검사가 읽는 경로로 유닛과 같아야 한다. `VALLY_COLLECTOR_SCHEDULE_ARGS`(비어 있음): 유닛 `ExecStart=`에 `--judge-at`·`--plan-at`·`--launch-at`·`--close-at`을 적었다면 같은 인수. `VALLY_COLLECTOR_FINALIZE_MINUTES`(`120`): 마감 시각 뒤 정리를 기다리는 분. `VALLY_COLLECTOR_STABLE_SECONDS`(`10`, 1 이상 600 이하의 정수이고 아니면 재시작 전에 종료 코드 2로 실패. `00600`처럼 앞의 0은 값으로 센다), `VALLY_SYSTEMD_USER_DIR`(설치 단계와 같다), `VALLY_COLLECTOR_LOCK_SECONDS`(`120`, 1 이상 3600 이하의 정수이고 소수나 문자면 재시작 전에 종료 코드 2로 실패. 앞의 0은 값으로 센다. 설치 단계도 파일을 바꾸기 전에 `collector-restart --validate`로 이 값과 `VALLY_COLLECTOR_STABLE_SECONDS`를 검사하고 잘못되면 그 이름을 담은 한 줄과 종료 코드 2로 끝난다. 재시작 잠금의 대기는 여기에 확인 시간을 더한 값이다. `--promote`·`--retry-reload`·`--before-start`도 잠금을 잡기 전에 같은 규칙으로 검사하고 아니면 파일을 옮기거나 `systemctl`을 부르지 않고 종료 코드 2로 끝난다) |
| `deploy/backup` | `vally.db`를 SQLite backup API로 떠서 `integrity_check`가 `ok`일 때만 fsync 뒤 원자 교체로 남기고, 보관 개수를 넘는 오래된 백업을 지운다. 원본이 없으면 경로를 알리고 실패한다 | `VALLY_DATA_DIR`(`$HOME/vally-data`): 원본 `server/vally.db`, 보관 폴더 `backups/`. `VALLY_BACKUP_KEEP`(`30`): 1 이상 |
| `deploy/restart` | 서비스를 재시작하고, 서비스가 active이고 확인 주소가 응답할 때까지 1초마다 본다. 기다림 안에 안 되면 `journalctl` 안내와 함께 실패한다. `VALLY_DEPLOY_OPERATOR_SERVER=off`이고 대상이 `vally-server.service`이면 건너뛴다 | `VALLY_SERVICE`(`vally-server.service`), `VALLY_HEALTH_URL`(`http://127.0.0.1:8080/api/system/market-source`), `VALLY_RESTART_WAIT`(`120`초, 1 이상의 정수. 아니면 재시작 전에 멈춘다), `VALLY_DEPLOY_OPERATOR_SERVER`(`on`\|`off`, 기본 `on`) |

Node와 pnpm은 fnm으로 깔려 있어 비대화형 ssh의 PATH에 없다. `ls ~/.local/share/fnm/node-versions`로 버전을 찾고 `~/.local/share/fnm/node-versions/v<버전>/installation/bin`을 `VALLY_NODE_BIN`으로 orch 설정의 `env`에 넣는다.

### orch PC별 설정

orch를 돌리는 PC의 `~/.claude/orch/deploy.json`이다. 아래는 서버 PC에 ssh로 배포하는 예이고 `<...>`는 자리 표시 값이다.

```json
{"repos": {"vallythevally": {
  "hold": true,
  "source": "<orch PC의 저장소 폴더>",
  "branch": "main",
  "host": "<사용자>@<서버 PC 주소>",
  "cwd": "<서버 PC 홈>/apps/vallythevally",
  "env": {"VALLY_NODE_BIN": "<서버 PC 홈>/.local/share/fnm/node-versions/v<버전>/installation/bin"},
  "steps": [
    {"name": "server-build", "run": ["deploy/server-build"], "timeout": 5400},
    {"name": "server-install", "run": ["deploy/server-install"]},
    {"name": "web-build", "run": ["deploy/web-build"]},
    {"name": "backup", "run": ["deploy/backup"]},
    {"name": "collector-build", "run": ["deploy/collector-build"], "timeout": 5400},
    {"name": "collector-install", "run": ["deploy/collector-install"], "timeout": 120}
  ],
  "restart": ["deploy/restart"],
  "after": [
    {"name": "collector-restart", "run": ["deploy/collector-restart"], "timeout": 400},
    {"name": "status", "run": ["systemctl", "--user", "is-active", "vally-server.service"]},
    {"name": "logs", "run": ["journalctl", "--user", "-u", "vally-server.service", "-n", "200", "--no-pager"]}
  ],
  "check": {"url": "https://server.<tailnet>.ts.net/api/system/market-source", "status": [200], "wait": 30},
  "timeout": 3600
}}}
```

- `collector-restart`의 `timeout`은 최악을 덮어야 한다. 다른 재시작을 기다리는 시간(확인 시간 + `VALLY_COLLECTOR_LOCK_SECONDS`)에 자기 승격(최대 `VALLY_COLLECTOR_LOCK_SECONDS`), `systemctl restart`(데몬 유닛의 `TimeoutStopSec` 120초까지), 확인 시간이 더해진다. 기본값(확인 10초, 잠금 120초)이면 최대 380초라 400으로 둔다. 확인 시간을 늘리면 `2 × 확인 시간 + 2 × 잠금 초 + 120`초보다 길게 올린다.
- 수집 데몬 단계는 앱 서버 단계와 같은 `steps`·`after`에 든다. `collector-build`·`collector-install`은 앱 서버 재시작 전에, `collector-restart`는 앱 서버 재시작 뒤 `after`에서 돈다. `after`의 단계가 실패하면 배포가 실패로 끝난다. 데몬이 재시작 뒤 바로 죽었을 때가 그렇다. 수집 시간 안이라 재시작을 예약한 경우는 성공이다.
- `collector-build`는 `server-build`와 같은 `target/`을 쓰지만 `collector`가 `server`를 기능을 줄여(`default-features = false`) 쓰므로 `server`의 일부를 다시 컴파일한다. 첫 배포는 오래 걸리니 `timeout`을 넉넉히 둔다.
- `host`가 없으면 같은 PC의 checkout에서 돈다. 이때 `cwd`는 그 PC의 경로이고 `VALLY_DATA_DIR`처럼 다른 PC와 다른 값은 모두 `env`에 둔다.
- `run`의 `deploy/...`는 `cwd` 기준이라 대상 SHA의 스크립트가 돈다.
- 서버 PC가 아닌 PC에서도 `env`와 `host`·`cwd`만 바꾸면 같은 스크립트를 쓴다. 서비스 이름과 확인 주소가 다르면 `VALLY_SERVICE`와 `VALLY_HEALTH_URL`을 `env`에 더한다.


### Tailscale SSH 위험

서버 PC는 Tailscale SSH가 켜져 있다. tailnet ACL의 SSH 규칙이 `check`이면 몇 시간마다 브라우저 재인증을 요구해, 사람이 없는 배포의 ssh가 멈춘다. 첫 배포 전에 확인한다.

```sh
ssh -o BatchMode=yes <서버 PC> true
```

바로 끝나면 된다. 인증을 요구하는 안내가 나오거나 실패하면 ACL의 해당 규칙 `action`을 `accept`로 바꿀지 사용자에게 묻는다. 직접 ACL을 바꾸지 않는다.

## 모의 서버

개발 PC의 모의 서버(`127.0.0.1:8081`)는 그대로 둔다. 개발과 시험에 쓰고 모의 키라 실서버와 부딪히지 않는다. 띄우는 법은 [키움 모의투자 서버 띄우기](kiwoom-mock-trading.md)에 있다. `mock/` 데이터와 모의 설정은 서버 PC로 옮기지 않는다.
