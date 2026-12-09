# 봉인일 보관 뿌리와 R2

오래된 봉인일의 원본(`store/<YYYYMMDD>/`)을 SSD에서 다른 디스크(HDD)의 보관 뿌리로 옮긴다. 봉인일은 바뀌지 않으므로 읽는 쪽은 어느 디스크에 있는지만 다르다. 목록(`manifest.json`) 형식은 [수집 저장소 형식](collector-store-format.md)에 있다.

## 폴더

```
<데이터 폴더>/store/<YYYYMMDD>/     최근 봉인일(기본 30일)
<데이터 폴더>/store/warm.json       보관 뿌리가 어디인지 알리는 표지. 옮기기 명령이 쓴다
<보관 뿌리>/.vally-warm-root        표식 파일. 디스크를 준비할 때 사람이 만든다
<보관 뿌리>/store/<YYYYMMDD>/       옮긴 날. 로컬과 같은 구조
```

## 읽기

서버(`CollectedStore`를 쓰는 모든 읽기)는 날짜 폴더가 로컬에 있으면 로컬을, 없으면 `warm.json`이 가리키는 보관 뿌리를 연다. 날짜 목록은 두 곳을 합친다. 읽는 프로세스에는 설정이 따로 없다. 보관 뿌리가 닿지 않으면(디스크 고장, 마운트 풀림) 옮긴 날만 자료 없음이 되고 로컬의 날은 그대로 답한다.

## 옮기기

```sh
collector warm manifest --data <데이터 폴더>
collector warm move --data <데이터 폴더> [--warm <보관 뿌리>] [--keep-days 30]
collector warm verify --data <데이터 폴더>
```

- 보관 뿌리는 `--warm`이나 `VALLY_WARM_DIR`로 준다. 비어 있으면 아무것도 하지 않고 성공으로 끝난다.
- 표식 파일이 없으면 거절한다. 마운트가 풀린 빈 폴더에 써서 SSD를 채우지 않기 위해서다. 보관 뿌리가 데이터 폴더 안에 있거나 데이터 폴더를 품어도 거절한다.
- 로컬의 봉인일 가운데 새것 `--keep-days`개를 남기고 나머지를 옮긴다. 휴장일은 봉인일이 없으므로 거래일 수와 같다.
- 하루의 순서: 로컬을 목록과 대조 → 보관 뿌리의 `<날짜>.tmp/`에 복사 → 디스크에 내려쓰고 페이지 캐시를 비운 뒤 목록과 대조 → 이름을 바꿔 확정 → 확정한 사본을 다시 대조 → 로컬 폴더를 `<날짜>.moved-<시각>/`으로 바꾼 뒤 지운다.
- 어느 지점에서 멈춰도 다시 돌리면 이어서 끝난다. 덜 쓴 `.tmp`는 버리고 다시 복사한다. 남은 `.moved-*`는 보관 사본이 대조를 통과할 때만 마저 지운다.
- 목록이 없거나, 로컬이 목록과 다르거나(목록에 없는 파일 포함), 확정한 보관 사본이 로컬 목록과 다른 날은 SSD에 남기고 실패로 센다. 다른 날은 계속 옮긴다. 하나라도 실패하면 종료 코드 1이다.
- 보관 사본이 상한 날은 로컬이 남아 있으면 `<보관 뿌리>/store/<날짜>/`를 사람이 치운 뒤 다시 돌린다.
- 보관 뿌리를 다른 경로로 바꿀 때는 앞 뿌리의 날을 먼저 복사한다. 앞 뿌리에만 있는 날이 있으면 거절한다. 앞 뿌리에 표식 파일이 없으면(마운트 풀림, 디스크 고장) 무엇이 있는지 알 수 없으므로 거절한다. 앞 디스크를 되살릴 수 없을 때만, 새 뿌리에 있어야 할 날을 모두 채웠는지 확인한 뒤 사람이 `<데이터 폴더>/store/warm.json`을 지우고 다시 돌린다.
- `warm verify`는 로컬과 보관 뿌리의 모든 봉인일을 목록과 대조한다. `warm.json`이 가리키는 보관 뿌리에 표식 파일이 없으면 실패한다.

## 준비와 타이머

보관 뿌리를 켜기 전에 원본을 읽는 프로세스(`tikk-api`, 은퇴 전 `vally-server`, 수집기의 query 자식)가 모두 이 기능이 든 판이어야 한다. 옛 판은 옮긴 날을 자료 없음으로 답한다. 옮긴 뒤 옛 판으로 되돌려도 같다.

1. 디스크를 UUID로 `nofail` 마운트하고, 수집기 사용자가 쓸 수 있는 보관 뿌리 폴더에 `.vally-warm-root`를 만든다.
2. `~/.config/vally/warm.env`에 `VALLY_WARM_DIR=<보관 뿌리 절대 경로>`를 적는다.
3. [`vally-warm-move.service`](../deploy/systemd/vally-warm-move.service)와 [`vally-warm-move.timer`](../deploy/systemd/vally-warm-move.timer)를 `~/.config/systemd/user/`에 복사하고 `systemctl --user daemon-reload` 뒤 `systemctl --user enable --now vally-warm-move.timer`. 배포는 이 두 유닛을 설치하지 않는다.
4. 처음에는 `systemctl --user start vally-warm-move.service`로 돌려 `journalctl --user -u vally-warm-move`와 `warm verify`를 본다.

타이머는 매일 02:30(KST)에 목록 채우기와 옮기기를 돌리고 실패하면 텔레그램으로 알린다. 보관 뿌리가 마운트되지 않은 날도 여기서 알림이 온다. 끄려면 타이머를 끈다. 이미 옮긴 날은 `warm.json`이 있는 동안 계속 읽힌다.

## R2에 올리기

집 밖 한 벌이다. 봉인일의 파일을 Cloudflare R2에 `store/v1/<날짜>/<로컬과 같은 경로>`로 올린다. 올리기는 SSD의 날을 지우거나 옮기지 않는다.

```sh
collector warm upload --data <데이터 폴더> [--config <R2 설정 파일>] [--date YYYYMMDD]
```

설정은 `--config`나 `VALLY_WARM_R2_CONFIG`가 가리키는 파일 한 개다. 권한이 600이 아니면 거절한다. 파일이 없으면 아무것도 하지 않고 성공으로 끝난다. 값은 저장소·보고·로그에 남기지 않는다.

```
endpoint=https://<R2 계정 ID>.r2.cloudflarestorage.com
bucket=<버킷 이름>
access_key_id=<토큰 ID>
secret_access_key=<토큰 비밀>
```

- 올림 기록(`store/uploads/<날짜>.json`)이 없는 봉인일을 새 날부터 올린다. 옛 날짜를 채우는 중에 새로 봉인된 날은 다음 차례가 된다. 보관 뿌리로 옮긴 날은 거기서 읽어 올린다. 올리는 중인 날은 올리기가 끝날 때까지 옮기지 않고 기다린다.
- 하루의 순서: 폴더 전체를 목록과 대조(다르면 아무것도 보내지 않음) → 파일마다 `If-None-Match: *`로 올리고 다시 내려받아 크기·sha256 대조 → `manifest.json`을 마지막에 올려 대조 → 올림 기록. R2에 `manifest.json`이 있는 날은 목록의 파일이 모두 대조를 통과한 날이다.
- 덮어쓰지 않는다. 이미 있는 객체(412, 버킷 잠금이면 409)는 내려받아 대조하고 같으면 넘어간다. 다르면 그날은 실패다. 멈춘 뒤 다시 돌리면 이어서 끝난다.
- 같은 날짜를 다시 `finalize`해 내용이 바뀌었고 R2에 `manifest.json`이 있으면 아무것도 더하지 않고 "덮어쓰기 거부"로 실패한다(아래 "덮어쓰기를 거부한 날").
- 전송 오류·429·5xx는 세 번까지 다시 한다. 그 밖의 거절은 바로 실패한다. 한 날이 실패해도 다른 날은 계속하고 종료 코드 1이다.
- `--date`는 올림 기록이 있어도 그날을 다시 대조하고 없는 객체를 채운다.
- 올림 기록은 endpoint와 bucket에 묶인다. 설정을 다른 버킷으로 바꾸면 모든 날을 다시 올린다.

### R2 준비와 타이머

1. 원본 전용 버킷(Standard, 위치 힌트 `apac`)과 그 버킷에만 읽고 쓰는 API 토큰을 만든다. 계정 DB 백업용 버킷·토큰과 따로 둔다.
2. **처음에는 잠금이 없는 시험 버킷으로** `--date` 하루를 올려 보고 `journalctl`과 버킷의 객체를 본다. 잠금을 건 버킷에 잘못 올린 객체는 보존 기간 동안 지우지도 덮어쓰지도 못한다.
3. 원본 버킷에 `store/v1/` 접두사 보존 2년의 버킷 잠금을 걸고 설정 파일(`~/.config/vally/warm-r2`, 600)을 쓴다.
4. [`vally-warm-upload.service`](../deploy/systemd/vally-warm-upload.service)와 [`vally-warm-upload.timer`](../deploy/systemd/vally-warm-upload.timer)를 `~/.config/systemd/user/`에 복사하고 `systemctl --user daemon-reload`.
5. 쌓인 날은 장외 밤에 `systemctl --user start vally-warm-upload.service`로 한 번 올린다. 하루치를 올리고 다시 내려받아 대조하므로 회선을 올린 양만큼 더 쓴다. 끝난 뒤 `systemctl --user enable --now vally-warm-upload.timer`.

타이머는 10분마다 돈다. 새 날이 없으면 요청을 보내지 않는다.

### 알림

`VALLY_WARM_ALERT_COMMAND`(유닛은 텔레그램 스크립트)가 있으면 명령이 실패를 (날짜, 종류)별로 한 번씩 알린다. 새 날짜나 새 종류의 실패는 다른 실패가 이어지는 중에도 알린다. 그날의 올림 기록이 지금 내용과 맞게 되면 그날의 기록은 지워지고, 다시 실패하면 다시 알린다. 보낸 기록은 `store/uploads/alerted.json`이고 알림 명령이 실패하면 다음 실행에서 다시 보낸다.

| 알림의 종류 | 뜻 | 볼 것 |
|---|---|---|
| R2 덮어쓰기 거부 | R2에 같은 열쇠의 다른 내용이 있다 | 아래 절차 |
| 날짜 폴더·디스크 문제 | 목록이 없거나 폴더가 목록과 다르거나 읽지 못했다 | `collector warm verify --date`, 디스크 |
| R2가 요청을 거절 | 4xx. 토큰·버킷 이름·권한·시계 | 설정 파일, 토큰 만료 |
| R2에 닿지 않음 | 연결 오류·429·5xx가 세 번 | 회선, Cloudflare 상태. 대개 다음 실행에서 풀린다 |
| 보관 뿌리에 닿지 않음 | 옮긴 날을 읽을 수 없다 | HDD 마운트 |
| 설정·실행 오류 | 설정 파일을 읽지 못했거나 명령이 시작하지 못했다 | `journalctl --user -u vally-warm-upload` |

명령이 끝까지 돌지 못한 경우(신호, 시간 초과, 실행 파일 없음)는 유닛이 "비정상 종료"를 한 번 알린다.

### 덮어쓰기를 거부한 날

올린 뒤 그 날짜를 다시 `finalize`했을 때 생긴다. 업로더는 R2를 바꾸지 않고, 버킷 잠금이 있으면 보존 기간 동안 사람도 바꿀 수 없다.

1. 왜 다시 정리했는지 `journalctl --user -u vally-collector`에서 확인한다.
2. R2의 `store/v1/<날짜>/manifest.json`을 내려받아 로컬 `store/<날짜>/manifest.json`과 파일별 크기·sha256을 견준다.
3. **R2의 것이 맞으면** 로컬 날짜 폴더를 이름을 바꿔 치우고(예: `<날짜>.refused`), R2의 파일을 `manifest.json`까지 같은 경로로 `store/<날짜>/`에 내려받은 뒤 `collector warm verify --date <날짜>`가 통과하는지 본다. 다음 실행이 올린 날로 인정한다.
4. **새 로컬 것이 맞으면** 잠긴 객체는 바꿀 수 없으므로 R2에는 옛 판이 남는다. 새 판은 SSD와 HDD에만 있다는 것을 기록하고 그대로 둔다. 업로더는 실행마다 요청 하나로 거부를 확인하고 실패로 끝나지만 같은 알림은 다시 보내지 않는다. 잠금이 없는 버킷이면 `store/v1/<날짜>/`의 객체를 지운 뒤 `collector warm upload --date <날짜>`로 다시 올린다.

## R2에서 내려받는 캐시

HDD가 없는 기계(클라우드 VM)에서는 보관 뿌리 자리에 캐시 폴더를 둔다. 읽는 코드와 `warm.json`은 같고, 캐시 뿌리의 날짜 폴더에는 처음에 목록(`manifest.json`, `complete.json`, `verify.json`)만 있다. 읽는 프로세스가 없는 파일을 열려 할 때 그 파일만 R2에서 받아 목록의 크기·sha256과 대조한 뒤 둔다.

```sh
collector warm cache --data <데이터 폴더> [--cache <캐시 뿌리>] [--config <R2 설정 파일>] [--capacity-gb 50] [--keep-days N]
```

- 캐시 뿌리는 `--cache`나 `VALLY_WARM_CACHE_DIR`로 준다. 비어 있으면 아무것도 하지 않고 성공으로 끝난다. 용량은 `--capacity-gb`나 `VALLY_WARM_CACHE_GB`(1GB = 10^9바이트)다.
- 실행마다: `cache.json`과 `warm.json`을 쓰고 → R2에 있는 날짜를 훑어 없는 날의 목록을 받고(`manifest.json`이 R2에 있는 날만) → Parquet 합계가 용량을 넘으면 가장 오래전에 읽은 파일부터 지운다. 최근 10분 안에 읽은 파일은 넘쳐도 지우지 않는다. 목록 파일은 지우지 않는다.
- 캐시 뿌리에는 표식 파일 `.vally-warm-cache`가 있어야 한다. 캐시는 파일을 지우므로 보관 뿌리(`.vally-warm-root`), 날짜 폴더가 이미 있는 폴더, 데이터 폴더와 서로 품는 폴더는 거절한다. 데이터 폴더가 이미 HDD 보관 뿌리를 쓰고 있어도 거절한다. 반대로 `warm move`는 캐시 뿌리로 옮기지 않고, `warm upload`·`warm verify`는 캐시의 날을 보지 않는다.
- 첫 읽기만 R2를 기다린다. 파일 하나를 60초 안에 받지 못하거나 내용이 목록과 다르면 그 읽기는 오류가 되고 파일은 남지 않는다. 자료 없음으로 답하지 않는다.
- 장전 화면(`/api/premarket/*`)의 지난 날은 모든 종목을 보므로 그날의 `0H`·`0g`·`0B` 파일을 전부 받는다.
- 용량은 타이머가 돌 때 맞춘다. 그 사이에 읽은 만큼은 넘칠 수 있으므로 디스크에 여유를 둔다.
- 한 번에 여러 파일이 필요한 읽기(진입 호가, 호가 복기의 분 목록과 구간)는 없는 파일을 모아 한꺼번에(동시에 최대 8개) 받는다.

### 로컬 보관 창

캐시를 쓰는 기계에서 `store/<날짜>/`가 끝없이 늘지 않게, 오래된 봉인일을 로컬에서 지운다. `--keep-days`나 `VALLY_WARM_LOCAL_KEEP_DAYS`를 주면 `warm cache`가 캐시를 맞춘 뒤 새것 N개를 남기고 지운다. 주지 않으면 아무것도 지우지 않는다. 지운 날은 캐시 뿌리에서 읽는다.

- 다음을 모두 통과한 날만 지운다. R2의 `manifest.json`이 로컬 목록과 바이트까지 같고(올리기는 모든 파일을 대조한 뒤 목록을 마지막에 올린다), 캐시 뿌리에 같은 목록과 `complete.json`이 있고, 로컬 폴더가 목록과 크기·sha256까지 같다.
- 통과하지 못한 날은 로컬에 남기고 실패로 세어 종료 코드 1이다. 아직 올리지 못한 날도 여기에 든다.
- 로컬 폴더를 `<날짜>.moved-<시각>/`으로 바꾼 뒤 지운다. 도중에 멈추면 다음 실행이 R2와 캐시의 목록을 다시 확인하고 마저 지운다.
- 데이터 폴더가 캐시를 쓰지 않으면(HDD 보관 뿌리, 표지 없음) 거절한다.
- 지운 날에는 [옮긴 날에 하지 않는 일](#옮긴-날에-하지-않는-일)이 같이 적용된다.

### 캐시 준비

VM에 실제로 설치하고 R2 토큰을 발급하는 일은 사용자 승인을 받은 뒤에 한다.

1. 원본 버킷을 **읽기만** 하는 API 토큰을 만들어 `~/.config/vally/warm-r2-read`(600)에 위 설정 형식으로 적는다. 캐시를 읽는 서버 프로세스가 이 파일을 읽으므로 올리기용 쓰기 토큰은 쓰지 않는다.
2. 빈 폴더를 만들고 `.vally-warm-cache`를 둔다. 읽는 프로세스(`tikk-api` 등)와 같은 사용자가 쓸 수 있어야 한다. 읽는 쪽이 파일을 받아 쓰고 읽은 시각을 남긴다.
3. `~/.config/vally/warm.env`에 `VALLY_WARM_CACHE_DIR=<절대 경로>`와 필요하면 `VALLY_WARM_CACHE_GB`를 적는다. 로컬의 오래된 날을 지우려면 `VALLY_WARM_LOCAL_KEEP_DAYS`(설계값 30)도 적는다.
4. [`vally-warm-cache.service`](../deploy/systemd/vally-warm-cache.service)와 [`vally-warm-cache.timer`](../deploy/systemd/vally-warm-cache.timer)를 `~/.config/systemd/user/`에 복사하고 `systemctl --user daemon-reload` 뒤 한 번 `start`해 `journalctl --user -u vally-warm-cache`를 보고 타이머를 켠다.
5. 읽는 프로세스가 수집기와 같은 사용자의 샌드박스 없는 유닛이면 더 할 일이 없다. `cache.json`이 가리키는 토큰 파일(600)을 그대로 읽는다.
6. 저장소의 [`tikk-api.service`](../deploy/multiuser/tikk-api.service)(`DynamicUser=yes`, `ProtectHome=yes`)로 띄우면 토큰은 systemd 자격 증명으로 넘긴다. 읽는 프로세스는 `$CREDENTIALS_DIRECTORY/warm-r2-read`가 있으면 `cache.json`의 경로 대신 그 파일을 쓴다.
   - 읽기 토큰 설정을 `/etc/tikk/warm-r2-read`(root, 600)에 하나 더 둔다.
   - 그룹 `tikk-warm`을 만들고 수집기 사용자를 넣는다. 캐시 뿌리는 `/srv/tikk/warm-cache`(그룹 `tikk-warm`, 2770)로 둔다.
   - [`tikk-api-warm-cache.conf`](../deploy/multiuser/tikk-api-warm-cache.conf)를 `/etc/systemd/system/tikk-api.service.d/`에 복사하고 `systemctl daemon-reload` 뒤 다시 띄운다.
   - 데이터 폴더(`TIKK_API_HOGA_DIR`)도 `/home` 밖에 두고 `tikk-api`가 읽을 수 있어야 한다. 이 배치는 실제 호스트에서 아직 돌려 보지 않았다.

캐시의 `cache.json`과 내려받은 파일은 644로 둔다. 접근은 캐시 뿌리 폴더의 권한이 가른다.

캐시에 쓰지 못하거나 토큰을 열지 못하면 아직 받지 않은 파일이 필요한 요청이 오류가 된다.

타이머는 10분마다 돈다. 실행마다 날짜 목록 요청을 보낸다. 실패는 journal에만 남는다.

## 옮긴 날에 하지 않는 일

다음은 로컬 저장소만 본다.

- `finalize --micro-minutes` 범위 채우기와 마감 뒤 분 호가 채우기는 옮긴 날을 건너뛴다.
- 원문 지우기는 옮긴 날의 원문이 남아 있으면 지우지 않는다(`no_complete`).
- 수집기 상태의 수집 범위·디스크 사용량에는 로컬의 날만 나온다.

옮긴 날에 `finalize --date`를 돌리면 로컬에 그날이 다시 생기고 읽는 쪽은 로컬을 쓴다. 다음 옮기기는 두 목록이 같으면 로컬을 지우고, 다르면 둘 다 남기고 실패로 알린다.
