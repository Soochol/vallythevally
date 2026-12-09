# 서버 PC 실서버 운영

실서버(`vally-server`, 키움 실계좌, 포트 8080)를 Tailscale 망의 별도 PC("서버 PC")에서 돌리고, 같은 망의 기기(개발 PC, 폰) 브라우저로 `https://server.<tailnet>.ts.net`에 접속하는 구성의 운영 절차다. 계획과 결정은 [서버 PC 이전 플랜](plans/server-pc.md), 보안 결정은 [ADR 0036](adr/0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md)이다. 개발 PC에서 실서버를 돌리던 때의 배포 설명은 [개발 빌드 문서](development-builds.md)의 "상시 운영"에 있다.

이 문서의 자리표시는 다음과 같다. 실제 값은 저장소에 적지 않는다.

| 자리표시 | 뜻 |
|---|---|
| `<tailnet>` | tailnet의 MagicDNS 이름 |
| `<서버 PC>` | 개발 PC에서 ssh로 부르는 서버 PC의 이름 |
| `<서버 PC 사용자>` | 서버 PC에서 서비스를 돌리는 계정 |

`ssh`, `rsync`, `scp`는 개발 PC에서 `<서버 PC>`로 보낸다. 상대 경로(`~/…`)는 양쪽 모두 각 PC의 홈 기준이다.

## 구성

> 운영자 리스너(`vally-server.service`, `tailscale serve :443 -> 127.0.0.1:8080`)는 [ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md)에 따라 퇴역 예정이다. 단계 A(리스너 내림)·단계 B(프로세스 정지) 절차와 판정은 [운영자 리스너·서버 퇴역 절차서](operator-retire.md)를 따른다.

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

- 서버는 루프백(`127.0.0.1:8080`)에만 열린다. 공인 IP·LAN 주소·Tailscale IP의 8080은 연결 거부다.
- 443은 `tailscale serve`가 Tailscale 인터페이스에만 연다. 페이지가 https라 `crypto.randomUUID`와 클립보드가 쓰이고, WebSocket은 `wss`로 붙는다.
- Funnel(`tailscale funnel`)은 켜지 않는다. 켜면 공개 인터넷에 열린다.
- 서버는 `VALLY_TAILNET_HOSTS`에 적은 정확한 이름만 자기 Host로 받는다. 접속 범위를 좁히는 것은 Tailscale ACL의 몫이다.

## 서버 PC 준비

서버 PC에서 한다. 실서버는 아직 켜지 않는다.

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
- 이 단계에서는 `daemon-reload`만 한다. enable·start는 "전환 순서"에서 한다.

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

재무자료는 수집기의 별도 프로세스 `collector financials run`이 모은다([수집기 문서](hoga-collector.md#재무-프로세스), [ADR 0046](adr/0046-financials-are-collected-by-the-collector-and-the-server-only-reads-them.md)). `collector-install`은 전제 키 파일이 필요한 `vally-financials.service`는 이미 설치된 경우만 바꾸므로 처음 설치는 손으로 한다. 새 `collector`가 `~/.local/bin/collector`에 들어간 뒤여야 한다. 수집 시간 안에 배포했으면 마감 뒤 데몬 재시작이 `.next`를 옮긴 다음에 한다. OpenDART 키 파일(`~/.config/vally/opendart-key`, 권한 600)이 먼저 있어야 한다("재무 수집 전환" 5단계).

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

스크리너 저장소(`screener.duckdb`)는 수집기의 별도 프로세스 `collector screener run`이 갱신하고 사본(`screener-copy.duckdb`)을 내보낸다([수집기 문서](hoga-collector.md#스크리너-프로세스), [ADR 0075](adr/0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md)). `collector-install`은 서버 모드 전환 전제가 필요한 `vally-screener.service`는 이미 설치된 경우만 바꾸므로 처음 설치는 손으로 한다. 새 `collector`가 `~/.local/bin/collector`에 들어간 뒤여야 하며(수집 시간 안에 배포했으면 마감 뒤 데몬 재시작이 `.next`를 옮긴 다음), 감독 데몬에 `--query-pool`이 켜져 있고 `vally-server`가 사본 모드(`VALLY_SCREENER_MODE=copy`)로 전환된 상태여야 한다("스크리너 수집 전환" 5단계).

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

ETF 원자료(구성내역 PDF와 상장좌수)는 수집기의 별도 프로세스 `collector etf run`이 장 마감 뒤에 모은다([ETF API](etf-api.md#일별-구성내역-수집)). `collector-install`은 키 파일과 서버 수집 끔 전제가 필요한 `vally-etf.service`는 이미 설치된 경우만 바꾸므로 처음 설치는 손으로 한다. 새 `collector`가 `~/.local/bin/collector`에 들어간 뒤여야 하며(수집 시간 안에 배포했으면 마감 뒤 데몬 재시작이 `.next`를 옮긴 다음), 거래소 자료 키 파일(`~/.config/vally/krx-api-key`, 권한 600)이 준비되고 `vally-server`에 `VALLY_ETF_COLLECT=off`가 적용된 상태여야 한다("ETF 수집 전환" 5단계).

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

> `tailscale serve :443 -> 127.0.0.1:8080`은 퇴역 예정이다. 내림·정지와 되돌리기는 [운영자 리스너·서버 퇴역 절차서](operator-retire.md)를 따른다.

serve 설정은 전환 순서의 마지막에 한다. 명령과 확인은 다음과 같다.

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8080
tailscale serve status
```

`serve status`가 `https://server.<tailnet>.ts.net`을 `http://127.0.0.1:8080`으로 넘기는 것으로 보여야 한다. Funnel은 켜지 않는다. 이 tailnet은 HTTPS 인증서 기능이 켜져 있어야 한다. 인증서를 받으면 기기 이름과 tailnet 이름이 공개 인증서 기록(CT 로그)에 남는다.

## 옮길 파일

| 원본(개발 PC) | 내용 | 비고 |
|---|---|---|
| `~/vally-data/server/vally.db`, `vally.db-wal`, `vally.db-shm` | 사용자 DB(SQLite WAL) | 서버를 멈춘 뒤 옮긴다 |
| `~/vally-data/server/screener.duckdb` | 스크리너 저장소 | 서버를 멈춘 뒤 마지막으로 맞춘다 |
| `~/vally-data/server/financials.db` | 재무 DB. 수십 GB | 미리 복사한다 |
| `~/vally-data/server/market-samples/` | 시장 표본 | 있으면 |
| `~/.config/vally/server.env` | 설정과 비밀값 | 권한 600 |
| `~/.local/state/vallythevally/kiwoom-keys.json` | 실전 키 목록(증권사마다 최대 5개)과 시세 공급원 키 표시. 항목마다 증권사 칸(`kiwoom`/`kis`)이 있고, 칸이 없는 옛 항목은 키움으로 읽는다. 옛 `kiwoom-key.json`은 처음 켤 때 이 파일로 옮겨지고 지워진다 | 권한 600 |
| `~/.local/state/vallythevally/kiwoom-orders.json` | 주문 사용 스위치 | |
| `~/.local/state/vallythevally/token.json`, `token.<키 ID>.json` | 접근 토큰(키마다 하나) | |
| `~/.local/state/vallythevally/kis-token.json`, `kis-token.<해시>.json` | 한투 접근 토큰(한투 키마다 하나). 앱키 해시, 마지막 발급 요청 시각, 끊어 둠 기록이 함께 있다. 환경 한투 키는 `kis-token.json`(`VALLY_KIS_TOKEN_PATH`), 화면에서 저장한 한투 키는 앱키 해시 앞 8자를 붙인 이름이다 | 한투 키를 쓸 때만 있다. 권한 600 |
| `~/.local/state/vallythevally/kiwoom-ip.json`, `kiwoom-ip.<키 ID>.json` | 등록 IP 확인 상태(키마다 하나) | 있으면 |

옮기지 않는 것: 모의 서버의 `mock/`과 `collector/`(개발 PC에 남는다).

비밀값 파일(`server.env`, `kiwoom-*.json`, `token*.json`, `kis-token*.json`)의 규칙:

- `scp -p`나 `rsync -a`로 파일째 보낸다. `cat`, `diff`, `grep`, 로그 출력으로 내용을 보지 않는다.
- 받은 쪽은 권한이 600인지 `stat`로만 확인한다.
- 커밋하거나 이슈·PR·메신저에 적지 않는다.

### 한투 환경 변수

`server.env`에 적는다. 값은 이 문서에 적지 않는다([ADR 0039](adr/0039-kis-key-and-token-are-vally-only.md)).

| 변수 | 뜻 | 비고 |
|---|---|---|
| `VALLY_KIS_APP_KEY`, `VALLY_KIS_APP_SECRET` | 한투 앱키와 시크릿 | 둘 다 적거나 둘 다 비운다. hoga-ops와 공유하지 않는다. 모의 서버(`VALLY_KIWOOM_ENV=mock`)에는 적지 않는다 |
| `VALLY_KIS_BASE_URL`, `VALLY_KIS_WS_URL` | 한투 REST·실시간 주소 | 시험용이다. 공식 실전 주소나 루프백만 되고 둘 다 적거나 둘 다 비운다. 비우면 공식 주소다 |
| `VALLY_KIS_TOKEN_PATH` | 한투 토큰 파일 | 기본은 `VALLY_TOKEN_PATH`와 같은 폴더의 `kis-token.json`이다 |

환경 한투 키는 키 목록에 읽기 전용 줄(키 ID `env-kis`)로 보이고 한투 키 5개 가운데 하나로 센다. 목록 순서는 키움 환경 키, 한투 환경 키, 파일 키다. 연결 규칙(자동 연결, 끊어 둠, 차단 기억, 발급 간격)은 키움 키와 같고, 한투 키가 멈춰도 키움 키는 연결된 채다([ADR 0043](adr/0043-market-source-is-one-key-of-either-broker-and-switching-drops-the-cache.md)).

받는 쪽 폴더를 먼저 만든다.

```sh
ssh -o BatchMode=yes <서버 PC> 'mkdir -p ~/vally-data/server ~/.config/vally ~/.local/state/vallythevally && chmod 700 ~/.local/state/vallythevally'
```

## 전환 순서

장이 끝난 뒤(평일 20시 이후나 주말)에 한다. 실서버가 수 분 멈춘다. 같은 키움 키로 두 서버가 동시에 붙으면 안 되므로 개발 PC 서버를 먼저 끄고 서버 PC 서버를 켠다. 순서를 바꾸지 않는다.

사전 조건: 서버 PC 준비가 끝났고, `ssh -o BatchMode=yes <서버 PC> true`가 성공한다.

### 1. 미리 복사 (서버 가동 중)

큰 파일을 미리 보내 정지 시간을 줄인다. 가동 중이라 DB 파일이 일관되지 않을 수 있으므로 `vally.db`와 그 보조 파일은 보내지 않는다. 여기서 보낸 `screener.duckdb`는 어차피 마지막 단계에서 다시 맞춘다.

```sh
rsync -a --partial --info=progress2 --exclude='/mock/' --exclude='/collector/' --exclude='/vally.db*' ~/vally-data/server/ <서버 PC>:vally-data/server/
```

중간에 끊기면 같은 명령을 다시 돌린다.

### 2. 개발 PC 배포 보류

```sh
python3 ~/.claude/skills/orch/orch.py deploy hold --repo vallythevally
```

### 3. 개발 PC 서버 정지

```sh
systemctl --user stop vally-server.service
systemctl --user disable vally-server.service
systemctl --user is-active vally-server.service
ss -ltn 'sport = :8080'
```

`is-active`가 `inactive`이고 `ss`가 아무 줄도 보이지 않아야 한다. disable은 재부팅 뒤 개발 PC에서 서비스가 다시 뜨는 것을 막는다. 서비스 파일은 지우지 않는다(되돌리기 대비).

### 4. 백업

```sh
~/.local/bin/vally-deploy-backup
```

정지 시점의 `vally.db`를 `~/vally-data/backups/`에 남긴다. 이 백업은 되돌리기의 안전망이다.

### 5. 최종 복사 (정지 상태)

정지 상태라 SQLite와 DuckDB 파일 복사가 일관된다. `--delete`는 필수다. 미리 복사 때 받은 보조 파일(`-wal`, `-shm`, DuckDB의 `.wal`)이 정지 뒤에는 개발 PC에서 사라지는데, 받는 쪽에 남으면 다른 DB 본체와 짝이 어긋난 보조 파일이 된다. `mock/`과 `collector/`는 제외 규칙으로 보호된다.

```sh
rsync -a --delete --info=progress2 --exclude='/mock/' --exclude='/collector/' ~/vally-data/server/ <서버 PC>:vally-data/server/
```

### 6. 설정과 상태 파일 복사

```sh
rsync -a ~/.config/vally/server.env <서버 PC>:.config/vally/server.env
rsync -a --ignore-missing-args ~/.local/state/vallythevally/kiwoom-key.json ~/.local/state/vallythevally/kiwoom-keys.json ~/.local/state/vallythevally/kiwoom-orders.json ~/.local/state/vallythevally/token*.json ~/.local/state/vallythevally/kis-token*.json ~/.local/state/vallythevally/kiwoom-ip*.json <서버 PC>:.local/state/vallythevally/
ssh -o BatchMode=yes <서버 PC> 'stat -c "%a %n" ~/.config/vally/server.env ~/.local/state/vallythevally/*.json'
```

`stat`가 보이는 권한이 모두 `600`이어야 한다. 아니면 `ssh <서버 PC> 'chmod 600 <파일>'`로 맞춘다. `server.env` 안에 절대 경로 설정이 있어 서버 PC에서 안 맞을 수 있다. 값은 보지 말고 키 이름만 본다.

```sh
awk -F= '/^[A-Za-z_][A-Za-z0-9_]*=/{print $1}' ~/.config/vally/server.env
```

### 7. 서버 PC 서비스 시작

서버 PC에서 한다.

```sh
systemctl --user enable --now vally-server.service
systemctl --user is-active vally-server.service
tailscale serve --bg --https=443 http://127.0.0.1:8080
tailscale serve status
```

서비스가 시작하지 않고 `VALLY_TAILNET_HOSTS` 오류가 보이면 이름 형식(위 "systemd 사용자 서비스")을 고친 뒤 `systemctl --user daemon-reload`와 `restart`를 한다.

## 확인

주문은 넣지 않는다. 전환 전 상태와 비교하려면 개발 PC를 멈추기 전에 `curl -sS http://127.0.0.1:8080/api/system/kiwoom`과 `curl -sS http://127.0.0.1:8080/api/system/orders`의 결과를 저장해 둔다. 응답에는 비밀값이 없어야 하지만 저장 전에 훑어본다.

서버 PC에서:

```sh
systemctl --user is-active vally-server.service
journalctl --user -u vally-server.service -n 200 --no-pager
curl -sS http://127.0.0.1:8080/api/system/kiwoom
curl -sS http://127.0.0.1:8080/api/system/orders
```

- `is-active`가 `active`다.
- 로그에 키움 연결(토큰 발급과 연결 성공)이 보이고 반복되는 오류가 없다. 로그에 비밀값이 나오면 안 된다. 나오면 그 사실을 보고한다.
- `/api/system/kiwoom`의 연결 상태와 `/api/system/orders`의 주문 사용 상태가 전환 전과 같다.

개발 PC에서 serve를 거쳐:

```sh
curl -sS -i https://server.<tailnet>.ts.net/api/trading/account-number
```

- 응답 본문이 `Host가 이 서버의 주소가 아닙니다`가 아니어야 한다. 이 거절이 나오면 `tailscale serve`가 Host를 설정한 이름과 다르게 넘기는 것이므로 `VALLY_TAILNET_HOSTS` 값과 `tailscale serve status`의 이름을 맞춰 본다. 그래도 같으면 ADR 0036의 Host 규칙을 고쳐야 하니 전환을 멈추고 보고한다.

serve가 Host와 Origin을 원래 이름으로 넘기는지는 서버 PC가 아닌 곳에서 쓰기 두 가지로 가른다. 둘 다 상태를 바꾸지 않는다.

```sh
curl -sS -i -X PUT -H 'Origin: https://example.invalid' -H 'Content-Type: application/json' -d '{' https://server.<tailnet>.ts.net/api/system/kiwoom/key
curl -sS -i -X PUT -H 'Origin: https://server.<tailnet>.ts.net' -H 'Content-Type: application/json' -d '{' https://server.<tailnet>.ts.net/api/system/kiwoom/key
```

- 첫 요청은 `Origin이 이 서버가 아닙니다`로 거절돼야 한다(Host 검사를 통과했다는 뜻이다).
- 둘째 요청은 Host·Origin 거절이 아니라 깨진 JSON에 대한 오류여야 한다. 가드를 통과해 본문 해석에서 멈추므로 키가 바뀌지 않는다. 본문을 유효한 JSON으로 바꿔 보내지 않는다.

브라우저에서:

- 개발 PC와 폰에서 `https://server.<tailnet>.ts.net`이 열리고 차트 화면이 보인다.
- 개발자 도구의 네트워크에서 WebSocket이 `wss://server.<tailnet>.ts.net/…`로 연결돼 있다.
- 관심종목 추가나 레이아웃 저장 같은 쓰기가 오류 없이 된다.

닿지 않아야 하는 주소(서버 PC의 LAN IP와 Tailscale IP의 8080):

```sh
curl -sS --max-time 5 http://<서버 PC의 LAN IP>:8080/api/screener/status
curl -sS --max-time 5 http://<서버 PC의 Tailscale IP>:8080/api/screener/status
```

두 명령 모두 연결 거부여야 한다. 응답이 오면 서버가 루프백이 아닌 주소에 바인드돼 있다는 뜻이니 즉시 서비스를 멈추고 `server.env`의 `VALLY_BIND`를 확인한다(서버는 루프백이 아닌 값을 거절하므로 일어나지 않는 것이 정상이다).

## 재무 수집 전환

재무 수집을 `vally-server`에서 수집기의 `vally-financials.service`로 옮기는 절차다([플랜](plans/financials-collector.md), [ADR 0046](adr/0046-financials-are-collected-by-the-collector-and-the-server-only-reads-them.md)). 사용자 승인 뒤 서버 PC에서 한다. 2~6단계 사이에는 재무를 모으지 않는다. 서버의 차트 조회는 3단계 동안 계속된다. 디스크는 원본 약 77GB에 압축 사본 약 18GB가 더 든다. 키 값은 화면에 내지 않는다. 아래 명령은 값을 출력하지 않는다.

아래에서 `~/vally-data/server`는 서버 PC의 재무 DB 폴더이고, 서버 주소는 `http://127.0.0.1:8080`이다.

1. **배포한다.** `orch deploy`로 서버와 수집 바이너리를 배포한다. 이 단계에서 재무 유닛은 설치하지 않는다. 새 `collector`가 제자리에 있는지 본다(수집 시간 안이면 마감 뒤 재시작이 옮긴다).

   ```sh
   ls ~/.local/bin/collector.next
   ~/.local/bin/collector financials status; echo "종료 코드 $?"
   ```

   첫 명령은 파일이 없다고 나와야 하고, 둘째는 "재무 수집 프로세스가 꺼져 있습니다"와 0이 아닌 종료 코드를 내야 한다.

2. **서버의 자동 확인을 끈다.** 먼저 전환 전 응답을 저장한다. 7단계가 이것과 견준다.

   ```sh
   mkdir -p ~/financials-before
   curl -sS http://127.0.0.1:8080/api/financial-update > ~/financials-before/financial-update.json
   for code in 005930 000660 005935; do
       for period in Y Q; do
           curl -sS "http://127.0.0.1:8080/api/symbols/$code/financials?period=$period" > ~/financials-before/$code-$period.json
       done
   done
   ```

   유닛 드롭인으로 `VALLY_FINANCIAL_AUTOMATIC=off`를 넣고 서버를 다시 띄운다. 프로세스 환경이 `server.env`를 덮는다.

   ```sh
   mkdir -p ~/.config/systemd/user/vally-server.service.d
   printf '[Service]\nEnvironment=VALLY_FINANCIAL_AUTOMATIC=off\n' > ~/.config/systemd/user/vally-server.service.d/financials-off.conf
   systemctl --user daemon-reload
   systemctl --user restart vally-server.service
   systemctl --user is-active vally-server.service
   ```

   진행 중이던 작업은 `interrupted`로 남고 일지는 그대로다. 이제 아무도 DB에 쓰지 않는다. 비어 있는 공간을 확인한다.

   ```sh
   df -h ~/vally-data/server
   ```

3. **압축 사본을 만든다.** 서버 PC에 `sqlite3`가 없을 수 있어 `python3 -I`를 쓴다. 원본은 읽기 전용으로 연다. 약 18GB를 읽고 쓰며, 걸린 시간을 잰다.

   ```sh
   cd ~/vally-data/server
   rm -f financials.db.compact
   started=$(date +%s)
   python3 -I -c 'import sqlite3, sys; original = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True); original.execute("VACUUM INTO ?", (sys.argv[2],)); original.close()' financials.db financials.db.compact
   echo "VACUUM INTO: $(( $(date +%s) - started ))초"
   ls -l financials.db financials.db.compact
   ```

   사본에 `PRAGMA integrity_check`를 하고, 표마다 행 수를 원본과 대조한다. 하나라도 다르면 종료 코드 1이다. `time`으로 걸린 시간을 함께 잰다.

   ```sh
   time python3 -I -c '
   import sqlite3, sys
   copy = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True)
   print("integrity_check:", copy.execute("PRAGMA integrity_check").fetchone()[0])
   original = sqlite3.connect("file:" + sys.argv[2] + "?mode=ro", uri=True)
   tables = [name for (name,) in original.execute("SELECT name FROM sqlite_master WHERE type = \"table\" AND name NOT LIKE \"sqlite_%\" ORDER BY name")]
   different = False
   for table in tables:
       before = original.execute(f"SELECT count(*) FROM \"{table}\"").fetchone()[0]
       after = copy.execute(f"SELECT count(*) FROM \"{table}\"").fetchone()[0]
       different = different or before != after
       print(table, before, after, "같음" if before == after else "다름")
   sys.exit(1 if different else 0)
   ' financials.db.compact financials.db; echo "종료 코드 $?"
   ```

   `integrity_check`가 `ok`가 아니거나 종료 코드가 0이 아니면 사본을 지우고 4단계로 가지 않는다.

4. **바꿔 끼운다.** 서버가 옛 파일을 열고 있으므로 멈춘 채 바꾸고 다시 띄운다. 원본은 `financials.db.before-collector`로 남긴다.

   ```sh
   systemctl --user stop vally-server.service
   cd ~/vally-data/server
   ls financials.db-wal financials.db-shm 2>/dev/null
   mv financials.db financials.db.before-collector
   mv financials.db.compact financials.db
   chmod --reference=financials.db.before-collector financials.db
   systemctl --user start vally-server.service
   systemctl --user is-active vally-server.service
   ```

   `ls`가 `-wal`·`-shm`을 보이면 서버가 정상 종료하지 않은 것이다. 멈추고 보고한다.

5. **키 파일을 만든다.** `server.env`에서 `OPENDART_API_KEY` 줄의 값만 파일로 옮긴다. 값은 화면에 나오지 않는다. 크기와 권한만 본다.

   ```sh
   ( umask 077; grep '^OPENDART_API_KEY=' ~/.config/vally/server.env | cut -d= -f2- > ~/.config/vally/opendart-key )
   chmod 600 ~/.config/vally/opendart-key
   stat -c '%a %s' ~/.config/vally/opendart-key
   ```

   `600`과 0보다 큰 크기가 나와야 한다. 크기가 0이면 `server.env`에 그 이름이 없는 것이다.

6. **재무 유닛을 설치하고 켠다.** "재무 유닛 첫 설치"를 따른다. 새 `collector`가 제자리에 들어간 뒤여야 한다. 첫 `run`이 저장소를 WAL로 바꾸고, 자동 확인이 `interrupted` 작업을 같은 세대로 이어 간다.

   ```sh
   ~/.local/bin/collector financials status
   sleep 60
   ~/.local/bin/collector financials status
   ```

   작업 번호와 세대가 `~/financials-before/financial-update.json`의 값과 같은지, 회사 수가 늘어나는지 본다.

7. **확인한다.** 2단계에서 받은 응답과 지금 응답을 견준다. 수집이 그 회사를 바꾸기 전이라면 같아야 한다.

   ```sh
   for code in 005930 000660 005935; do
       for period in Y Q; do
           curl -sS "http://127.0.0.1:8080/api/symbols/$code/financials?period=$period" | cmp - ~/financials-before/$code-$period.json && echo "같음 $code $period"
       done
   done
   ```

   다르면 그 회사를 수집이 이미 갱신했는지 `collector financials status`로 본다. 갱신한 것이 아니면 4단계의 사본을 의심하고 되돌린다.

8. **서버 쪽을 정리한다.** `fin-server-read`를 배포한 뒤에 한다. `server.env`에서 키 줄을 지우고(값은 출력하지 않는다) 드롭인을 걷는다.

   ```sh
   sed -i '/^OPENDART_API_KEY=/d' ~/.config/vally/server.env
   stat -c '%a' ~/.config/vally/server.env
   rm ~/.config/systemd/user/vally-server.service.d/financials-off.conf
   rmdir ~/.config/systemd/user/vally-server.service.d
   systemctl --user daemon-reload
   systemctl --user restart vally-server.service
   ```

   `fin-server-read`를 배포한 서버는 `OPENDART_API_KEY`·`VALLY_FINANCIAL_AUTOMATIC`·`VALLY_DART_BASE_URL`·`VALLY_KIND_BASE_URL`을 읽지 않는다. 남아 있으면 시작은 하고 로그에 "재무 수집은 collector financials가 합니다" 경고 한 줄을 남긴다(값은 남기지 않는다). 키 줄과 드롭인을 지우면 경고가 사라진다. `stat`은 600이어야 한다. `~/financials-before`는 지운다. `financials.db.before-collector`는 전환이 끝났다고 확인한 뒤에 지운다.

### 재무 수집 전환 되돌리기

재무 유닛을 멈추고 드롭인을 걷어 서버를 다시 띄운다. 서버가 같은 파일로 다시 수집한다. 형식이 같으므로 옛 파일로 돌아갈 필요가 없다.

```sh
systemctl --user disable --now vally-financials.service
rm ~/.config/systemd/user/vally-server.service.d/financials-off.conf
systemctl --user daemon-reload
systemctl --user restart vally-server.service
```

파일이 깨졌을 때만 `financials.db.before-collector`로 돌아간다. 서버와 재무 유닛을 모두 멈춘 뒤 한다. 깨진 파일의 `-wal`·`-shm`도 함께 치운다.

```sh
systemctl --user stop vally-server.service vally-financials.service
cd ~/vally-data/server
mv financials.db financials.db.broken
for suffix in -wal -shm; do [ -e "financials.db$suffix" ] && mv "financials.db$suffix" "financials.db.broken$suffix"; done
mv financials.db.before-collector financials.db
systemctl --user start vally-server.service
```

`fin-server-read`를 배포한 뒤의 되돌리기는 그 커밋을 되돌린 배포다. 그때는 서버가 `OPENDART_API_KEY`를 다시 읽어야 하므로 키 파일의 값을 `server.env`에 되돌린다. 값은 화면에 나오지 않는다.

```sh
printf 'OPENDART_API_KEY=%s\n' "$(cat ~/.config/vally/opendart-key)" >> ~/.config/vally/server.env
```

## 스크리너 수집 전환

스크리너 저장소 갱신과 사본 내보내기를 `vally-server`에서 수집기의 `vally-screener.service`로 옮기는 절차다([플랜](plans/screener-collector.md), [ADR 0075](adr/0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md)). 사용자 승인 뒤 장 마감 이후 서버 PC에서 진행한다. 전환 중 갱신이 비는 창은 5단계와 6단계 사이의 몇 분이며, `tikk-api`는 그동안 같은 사본을 무중단으로 읽는다. 실시간 수집과 감독 데몬은 건드리지 않는다.

아래에서 `~/vally-data/server`는 서버 PC의 스크리너 DB 폴더(`/home/server/vally-data/server`)이고, 서버 주소는 `http://127.0.0.1:8080`이다.

1. **전제를 확인한다.** 감독 데몬의 조회 풀(`--query-pool`) 차선이 건강한지, 공용 `snapshot-krx` 판이 쓰이고 있는지, `vally-server`의 `VALLY_SCREENER_COPY_PATH`와 `tikk-api`의 `TIKK_API_SCREENER_DB`가 모두 `/home/server/vally-data/server/screener-copy.duckdb`로 맞는지 확인한다.

   ```sh
   ~/.local/bin/collector status
   ls -lt ~/vally-data/hoga/shared/snapshot-krx* | head -n 5
   systemctl --user cat vally-server.service | grep -E 'VALLY_SCREENER_(COPY_PATH|MODE)'
   systemctl --user cat tikk-api.service | grep 'TIKK_API_SCREENER_DB'
   ```

2. **배포한다.** `orch deploy`로 서버와 수집 바이너리를 배포한다. 서버는 기본 `writer` 모드이므로 동작이 바뀌지 않는다. 이 단계에서는 `vally-screener.service`를 설치하지 않는다. 수집 시간 안이면 마감 뒤 `collector-restart`가 `~/.local/bin/collector.next`를 옮길 때까지 기다린다.

   ```sh
   ls ~/.local/bin/collector.next
   ~/.local/bin/collector screener status; echo "종료 코드 $?"
   ```

   첫 명령은 파일이 없다고 나와야 하고, 둘째는 스크리너 프로세스가 꺼져 있다는 메시지와 0이 아닌 종료 코드를 내야 한다.

3. **전환 전 상태를 저장한다.** 7단계에서 대조할 상태와 고정 조건식 3개의 실행 결과를 저장한다.

   ```sh
   mkdir -p ~/screener-before
   curl -sS http://127.0.0.1:8080/api/screener/status > ~/screener-before/status.json
   for id in 1 2 3; do
       curl -sS -X POST http://127.0.0.1:8080/api/screener/run \
           -H 'content-type: application/json' \
           -d @"~/screener-before/query-$id.json" > ~/screener-before/run-$id.json
   done
   ```

4. **사본을 확보한다.** 장 마감 뒤 그날 갱신이 끝나고 사본이 최신인지 확인한다. 사본 경로가 빠져 있으면 드롭인에 `VALLY_SCREENER_COPY_PATH=/home/server/vally-data/server/screener-copy.duckdb`를 넣고 `vally-server`를 재시작해 시작 시 내보내기가 끝나기를 기다린다.

   ```sh
   ls -lh ~/vally-data/server/screener.duckdb ~/vally-data/server/screener-copy.duckdb
   ```

5. **서버를 사본 모드로 바꾼다.** 드롭인에 `VALLY_SCREENER_MODE=copy`를 넣고 `vally-server`를 재시작한다. 서버는 `screener.duckdb` 읽기·쓰기 잠금을 놓고 사본만 읽기 전용으로 연다.

   ```sh
   mkdir -p ~/.config/systemd/user/vally-server.service.d
   printf '[Service]\nEnvironment=VALLY_SCREENER_MODE=copy\n' > ~/.config/systemd/user/vally-server.service.d/screener-copy.conf
   systemctl --user daemon-reload
   systemctl --user restart vally-server.service
   systemctl --user is-active vally-server.service
   ```

6. **스크리너 유닛을 설치하고 켠다.** "스크리너 유닛 첫 설치" 절차를 따른다. `collector screener status`가 `idle`이고 `lastDay`가 `~/screener-before/status.json`의 값과 같아야 한다.

7. **한 번 돌려 보고 대조한다.** 수동 1회 실행으로 내보내기, 사본 재열기, 결과 일치를 확인한다.

   ```sh
   ~/.local/bin/collector screener start
   ~/.local/bin/collector screener status --json
   ```

   `idle`로 돌아오고 `lastExport.at`이 바뀐 뒤 60초 안에 `vally-server`와 `tikk-api` 저널에 사본 재열기 로그가 남는지 본다. 그다음 3단계 응답과 `status.lastDay` 및 조건식 결과 행 집합이 같은지 대조한다.

   ```sh
   curl -sS http://127.0.0.1:8080/api/screener/status | jq '{lastDay, writer}'
   jq '{lastDay}' ~/screener-before/status.json
   for id in 1 2 3; do
       curl -sS -X POST http://127.0.0.1:8080/api/screener/run \
           -H 'content-type: application/json' \
           -d @"~/screener-before/query-$id.json" \
           | jq -S '[.rows[].code] | sort' \
           | cmp - <(jq -S '[.rows[].code] | sort' ~/screener-before/run-$id.json) \
           && echo "같음 query-$id"
   done
   ```

8. **다음 관측일 자동 갱신을 확인한다.** 마감 뒤 `snapshot-krx` 마감 판이 올라오면 자동 갱신과 내보내기가 돌고 텔레그램 경보가 없는지, 웹 스크리너 패널이 갱신 단추 대신 `ready` 상태를 보이는지 확인한다. 첫 주에는 `lastExport.millis`·`bytes`와 갱신 중 조회 풀 `/api/bars` p95 지연을 함께 기록한다. 확인이 끝나면 `~/screener-before`를 지운다.

### 스크리너 수집 전환 되돌리기

어느 단계에서든 1분 안에 되돌릴 수 있다. 스크리너 유닛을 멈추고 서버의 사본 모드 드롭인을 지운 뒤 `vally-server`를 재시작한다. 데몬이 쓴 파일이 같은 `~/vally-data/server/screener.duckdb`이므로 자료가 갈라지지 않으며, 서버가 쓰기와 사본 내보내기를 다시 맡는다.

```sh
systemctl --user disable --now vally-screener.service
rm ~/.config/systemd/user/vally-server.service.d/screener-copy.conf
rm -f ~/vally-data/server/screener-copy.status.json
systemctl --user daemon-reload
systemctl --user restart vally-server.service
systemctl --user is-active vally-server.service
```

데몬이 남긴 상태 파일(`screener-copy.status.json`)이 있어야 사본을 읽는 서버가 상태의 `writer`를 싣는다. 파일이 없으면 `writer`를 싣지 않아 화면에 수집기 데몬 경고가 뜨지 않는다. 되돌린 뒤에도 파일이 남으면 하트비트가 낡아 `tikk-api` 사용자에게 응답 없음 배너가 계속 뜨므로 위 `rm -f`로 지운다.

## ETF 수집 전환

ETF 원자료 수집(구성내역 PDF, 상장좌수·백필)을 `vally-server`에서 수집기의 `vally-etf.service`로 옮기는 절차다([ETF API](etf-api.md#일별-구성내역-수집)). 사용자 승인 뒤 장 마감 이후 서버 PC에서 진행한다. `tikk-api`는 같은 폴더(`TIKK_API_ETF_PDF_DIR`·`TIKK_API_ETF_SHARES_DIR`)를 그대로 읽으므로 전환 중에도 조회가 끊기지 않는다. 실시간 수집과 감독 데몬은 건드리지 않는다.

아래에서 `~/vally-data/server`는 서버 PC의 ETF 폴더 부모이고, 서버 주소는 `http://127.0.0.1:8080`이다. 키 값은 화면에 내지 않는다.

1. **전제를 확인한다.** 수집기 공용 자료에 `symbols` 파일이 쌓이고 있는지, `tikk-api`와 `vally-server`가 같은 ETF 폴더를 가리키는지 확인한다.

   ```sh
   ls -lt ~/vally-data/hoga/shared/symbols/ | head -n 5
   systemctl --user cat tikk-api.service | grep -E 'TIKK_API_ETF_(PDF|SHARES)_DIR'
   ls -ld ~/vally-data/server/etf-pdf ~/vally-data/server/etf-shares
   ```

2. **배포한다.** `orch deploy`로 서버와 수집 바이너리를 배포한다. 서버는 기본값(`VALLY_ETF_COLLECT=on`)이므로 동작이 바뀌지 않는다. 이 단계에서는 `vally-etf.service`를 설치하지 않는다. 수집 시간 안이면 마감 뒤 `collector-restart`가 `~/.local/bin/collector.next`를 옮길 때까지 기다린다.

   ```sh
   ls ~/.local/bin/collector.next
   ```

   파일이 없다고 나와야 한다.

3. **전환 전 상태를 저장한다.** 7단계에서 대조할 고정 펀드 3개와 자금 흐름 응답을 저장한다.

   ```sh
   mkdir -p ~/etf-before
   for code in 091160 445290 069500; do
       curl -sS "http://127.0.0.1:8080/api/etf/funds/$code" > ~/etf-before/fund-$code.json
   done
   curl -sS 'http://127.0.0.1:8080/api/etf/flows?window=5&direction=all' > ~/etf-before/flows.json
   ```

4. **거래소 자료 키 파일을 만든다.** `server.env`에 `VALLY_KRX_API_KEY`가 있으면 값만 파일로 옮긴다. 값은 화면에 나오지 않는다. 권한과 크기만 본다.

   ```sh
   ( umask 077; grep '^VALLY_KRX_API_KEY=' ~/.config/vally/server.env | cut -d= -f2- > ~/.config/vally/krx-api-key )
   chmod 600 ~/.config/vally/krx-api-key
   stat -c '%a %s' ~/.config/vally/krx-api-key
   ```

   `600`과 0보다 큰 크기가 나와야 한다. 좌수 수집을 쓰지 않는 환경이면 유닛 드롭인에서 `--krx-key`를 뺀다.

5. **서버의 ETF 수집을 끈다.** 드롭인에 `VALLY_ETF_COLLECT=off`를 넣고 `vally-server`를 재시작한다. 두 프로세스가 같은 폴더에 동시에 쓰지 않도록 반드시 유닛을 켜기 전에 한다.

   ```sh
   mkdir -p ~/.config/systemd/user/vally-server.service.d
   printf '[Service]\nEnvironment=VALLY_ETF_COLLECT=off\n' > ~/.config/systemd/user/vally-server.service.d/etf-off.conf
   systemctl --user daemon-reload
   systemctl --user restart vally-server.service
   systemctl --user is-active vally-server.service
   ```

   저널에 `VALLY_ETF_COLLECT=off로 ETF 수집을 끄고 폴더만 읽습니다`가 남아야 한다.

6. **ETF 유닛을 설치하고 켠다.** "ETF 유닛 첫 설치" 절차를 따른다.

   ```sh
   systemctl --user is-active vally-etf.service
   journalctl --user -u vally-etf.service -n 50 --no-pager
   ```

7. **대조한다.** 3단계에서 저장한 고정 펀드 3개와 자금 흐름 응답이 전환 뒤에도 같은지 비교한다.

   ```sh
   for code in 091160 445290 069500; do
       curl -sS "http://127.0.0.1:8080/api/etf/funds/$code" | cmp - ~/etf-before/fund-$code.json && echo "같음 $code"
   done
   curl -sS 'http://127.0.0.1:8080/api/etf/flows?window=5&direction=all' | cmp - ~/etf-before/flows.json && echo "같음 flows"
   ```

8. **다음 관측일 마감 뒤 자동 수집을 확인한다.** 장중에는 `vally-etf.service`가 외부 호출을 시작하지 않고, 마감 뒤(PDF 16:00, 좌수 19:10) 새 날짜 파일이 `etf-pdf/pdf/<YYYYMMDD>/`와 `etf-shares/days/<YYYYMMDD>.json`에 쓰이며 `tikk-api` ETF 페이지에 반영되는지 확인한다. 3거래일 무사히 지나면 `~/etf-before`를 지운다.

### ETF 수집 전환 되돌리기

어느 단계에서든 1분 안에 되돌릴 수 있다. ETF 유닛을 멈추고 서버의 수집 끔 드롭인을 지운 뒤 `vally-server`를 재시작한다. 폴더와 파일 형식이 같으므로 자료가 갈라지지 않는다.

```sh
systemctl --user disable --now vally-etf.service
rm ~/.config/systemd/user/vally-server.service.d/etf-off.conf
systemctl --user daemon-reload
systemctl --user restart vally-server.service
systemctl --user is-active vally-server.service
```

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

조회 응답마다 새 판정 기계(능력별 건강 재설계의 `Query`, [계획](plans/broker-capability-health.md))에도 증거를 넣어 두고, 지금 관문의 결정과 다를 때만 `kiwoom_query_shadow` 로그 한 줄을 남긴다(그림자 판정). 요청을 보내고 막는 일, 알림, 소켓 재연결 간격은 지금 관문이 그대로 한다. 한 줄은 `api_id`, `category`, `strength`(`Weak`·`Strong`), `old_decision`(지금 관문), `new_decision`(새 판정), `new_state`로 이뤄지고 결정은 "닫지 않음·재전송 1회(550ms 뒤)"처럼 관문 범위(닫지 않음·경로 관문 닫음·공유 관문 닫음)와 재전송을 함께 적는다. 본문·키·계좌는 싣지 않는다. 같은 결정이면 아무것도 쓰지 않고 성공 응답과 주문 쓰기는 보지 않는다. 다음 거래일의 문턱 숫자(재전송 지연, 같은 TR 연속 실패 횟수, 서로 다른 TR 두 곳의 창)는 이 로그로 확정한다. 세는 법은 서버 PC에서 거래일 하루를 잘라 결정 쌍(재전송 대기 시간만 뗀 것)별로 묶는 것이다.

```sh
journalctl --user -u vally-server.service --since "<거래일> 07:50" --until "<거래일> 20:10" --no-pager -o cat \
  | grep ' kiwoom_query_shadow: ' \
  | sed -E 's/.*category=([A-Za-z()]+) strength=([A-Za-z]+) old_decision=(.*) new_decision=(.*) new_state=([A-Za-z]+)$/\1 \2 | 옛 \3 | 새 \4 | \5/; s/\([0-9]+ms 뒤\)//g' \
  | sort | uniq -c | sort -rn
```

`옛 닫지 않음·재전송 1회 | 새 공유 관문 닫음·재전송 없음`은 새 판정이 강한 증거 한 건에 바로 닫았을 자리다. 같은 TR의 재전송이 이어서 성공했는지(`journalctl`에서 그 `api_id`의 다음 응답)가 그 오탐 비율의 근거다. `옛 공유 관문 닫음 | 새 닫지 않음`은 새 판정이 닫지 않았을 자리라 약한 증거 문턱을 올릴지 판단하는 근거다. 재전송 대기 시간은 옛 값이 고정 500ms이고 새 값이 300~800ms 안에서 흩어지므로 시간만 다른 줄은 같은 쌍으로 합쳐 센다.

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

**전환 전까지는 지금의 개발 PC `~/.local/bin/vally-deploy-{server-build,web-build,backup,restart}` 래퍼가 그대로 쓰인다.** 아래 스크립트는 저장소에 올라가 있을 뿐 `orch deploy`가 아직 부르지 않는다. 래퍼를 `host` 설정과 이 스크립트로 바꾸는 전환과 되돌리기 순서는 orch 저장소 `docs/deploy.md`를 따른다. 실계좌 서버라 전환 시각과 첫 원격 배포는 사용자가 따로 승인한다.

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

orch를 돌리는 PC의 `~/.claude/orch/deploy.json`이다. 아래는 서버 PC에 ssh로 배포하는 예이고 `<...>`는 자리 표시 값이다. 항목의 뜻은 orch 저장소 `docs/deploy.md`에 있다.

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

## 되돌리기

개발 PC 서버를 켜기 전에 서버 PC 서버를 반드시 먼저 끈다. 같은 키움 키로 두 서버가 동시에 붙으면 안 된다.

1. 서버 PC를 끈다.

   ```sh
   systemctl --user disable --now vally-server.service
   tailscale serve --https=443 off
   systemctl --user is-active vally-server.service
   ```

   `is-active`가 `inactive`인 것을 보고 다음으로 간다.

2. 서버 PC에서 생긴 자료(관심종목, 레이아웃, 주문 명령 기록)를 살리려면 서버 PC가 멈춘 뒤 개발 PC로 거꾸로 복사한다. 개발 PC의 기존 파일은 지우지 않고 `*.before-rollback`으로 이름을 바꿔 둔다. 살릴 필요가 없으면 이 단계를 건너뛰고 개발 PC의 정지 시점 자료를 그대로 쓴다.

   ```sh
   cd ~/vally-data/server
   for name in vally.db vally.db-wal vally.db-shm; do [ -e "$name" ] && mv "$name" "$name.before-rollback"; done
   rsync -a --ignore-missing-args <서버 PC>:vally-data/server/vally.db <서버 PC>:vally-data/server/vally.db-wal <서버 PC>:vally-data/server/vally.db-shm ~/vally-data/server/
   ```

   상태 파일도 같은 방식으로 되돌린다. 주문 사용 스위치(`kiwoom-orders.json`), 시세 공급원 키 표시(`kiwoom-keys.json`), 키움·한투 토큰이 서버 PC에서 바뀌었을 수 있다.

   ```sh
   cd ~/.local/state/vallythevally
   for name in kiwoom-key.json kiwoom-keys.json kiwoom-orders.json token*.json kis-token*.json kiwoom-ip*.json; do [ -e "$name" ] && mv "$name" "$name.before-rollback"; done
   rsync -a --ignore-missing-args <서버 PC>:.local/state/vallythevally/kiwoom-key.json <서버 PC>:.local/state/vallythevally/kiwoom-keys.json <서버 PC>:.local/state/vallythevally/kiwoom-orders.json '<서버 PC>:.local/state/vallythevally/token*.json' '<서버 PC>:.local/state/vallythevally/kis-token*.json' '<서버 PC>:.local/state/vallythevally/kiwoom-ip*.json' ~/.local/state/vallythevally/
   stat -c "%a %n" ~/.local/state/vallythevally/*.json
   ```

3. 서버 PC에서 더 새 버전이 돌며 DB를 옮겼다면 개발 PC의 옛 release 바이너리가 그 DB를 못 열 수 있다. 서버 PC에서 돌던 SHA를 확인하고 개발 PC 배포 checkout을 그 SHA로 맞춰 release 빌드를 다시 한다.

   ```sh
   ssh -o BatchMode=yes <서버 PC> 'git -C ~/apps/vallythevally rev-parse HEAD'
   cd ~/apps/vallythevally
   git fetch origin
   git checkout --detach <그 SHA>
   flock "$(git rev-parse --path-format=absolute --git-common-dir)/compile.lock" env CARGO_BUILD_JOBS=4 cargo build --locked --release -p server
   (cd web && pnpm install --frozen-lockfile && pnpm build)
   git checkout main
   ```

   마지막 `git checkout main`은 `orch deploy`가 지정 브랜치를 요구하기 때문이다. 빌드 산출물은 Git이 무시하므로 checkout이 깨끗하게 남는다. 이후 배포 전까지 checkout을 다시 pull하지 않는다.

4. 개발 PC 서버를 켠다.

   ```sh
   systemctl --user enable --now vally-server.service
   curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/api/system/market-source
   ```

   `200`이어야 한다.

5. 배포를 되돌린다. `*.local`로 보관한 개발 PC 스크립트를 제자리로 돌리고, orch 저장소의 `deploy.json` 커밋을 되돌린다. 배포 checkout 경로가 같아 배포 장부는 그대로 쓴다.

   ```sh
   cd ~/.local/bin
   for name in server-build web-build backup restart; do mv vally-deploy-$name.local vally-deploy-$name; done
   python3 ~/.claude/skills/orch/orch.py deploy resume --repo vallythevally
   ```

   `resume`은 `deploy.json`을 되돌린 뒤에 한다.

## 모의 서버

개발 PC의 모의 서버(`127.0.0.1:8081`)는 그대로 둔다. 개발과 시험에 쓰고 모의 키라 실서버와 부딪히지 않는다. 띄우는 법은 [키움 모의투자 서버 띄우기](kiwoom-mock-trading.md)에 있다. `mock/` 데이터와 모의 설정은 서버 PC로 옮기지 않는다.
