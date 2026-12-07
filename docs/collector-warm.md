# 봉인일 보관 뿌리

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
- 보관 뿌리를 다른 경로로 바꿀 때는 앞 뿌리의 날을 먼저 복사한다. 앞 뿌리에만 있는 날이 있으면 거절한다.
- `warm verify`는 로컬과 보관 뿌리의 모든 봉인일을 목록과 대조한다. `warm.json`이 가리키는 보관 뿌리에 표식 파일이 없으면 실패한다.

## 준비와 타이머

보관 뿌리를 켜기 전에 원본을 읽는 프로세스(`tikk-api`, 은퇴 전 `vally-server`, 수집기의 query 자식)가 모두 이 기능이 든 판이어야 한다. 옛 판은 옮긴 날을 자료 없음으로 답한다. 옮긴 뒤 옛 판으로 되돌려도 같다.

1. 디스크를 UUID로 `nofail` 마운트하고, 수집기 사용자가 쓸 수 있는 보관 뿌리 폴더에 `.vally-warm-root`를 만든다.
2. `~/.config/vally/warm.env`에 `VALLY_WARM_DIR=<보관 뿌리 절대 경로>`를 적는다.
3. [`vally-warm-move.service`](../deploy/systemd/vally-warm-move.service)와 [`vally-warm-move.timer`](../deploy/systemd/vally-warm-move.timer)를 `~/.config/systemd/user/`에 복사하고 `systemctl --user daemon-reload` 뒤 `systemctl --user enable --now vally-warm-move.timer`. 배포는 이 두 유닛을 설치하지 않는다.
4. 처음에는 `systemctl --user start vally-warm-move.service`로 돌려 `journalctl --user -u vally-warm-move`와 `warm verify`를 본다.

타이머는 매일 02:30(KST)에 목록 채우기와 옮기기를 돌리고 실패하면 텔레그램으로 알린다. 보관 뿌리가 마운트되지 않은 날도 여기서 알림이 온다. 끄려면 타이머를 끈다. 이미 옮긴 날은 `warm.json`이 있는 동안 계속 읽힌다.

## 옮긴 날에 하지 않는 일

다음은 로컬 저장소만 본다.

- `finalize --micro-minutes` 범위 채우기와 마감 뒤 분 호가 채우기는 옮긴 날을 건너뛴다.
- 원문 지우기는 옮긴 날의 원문이 남아 있으면 지우지 않는다(`no_complete`).
- 수집기 상태의 수집 범위·디스크 사용량에는 로컬의 날만 나온다.

옮긴 날에 `finalize --date`를 돌리면 로컬에 그날이 다시 생기고 읽는 쪽은 로컬을 쓴다. 다음 옮기기는 두 목록이 같으면 로컬을 지우고, 다르면 둘 다 남기고 실패로 알린다.
