# 히트맵 테마 CLI

`scripts/themes.py`는 히트맵 **테마**를 명령 하나씩 바꾼다. AI 에이전트가 테마를 넣고 빼고 고칠 때 쓴다. 테마 원본은 운영자 계정의 `heatmap_themes/main` 문서(작업 공간)이고 CLI는 `tikk-api`의 내부 경로(`crates/api/src/heatmap_catalog.rs`)만 부른다. 테마 모양과 상한은 히트맵 테마 API(`crates/setup/src/lib.rs`)와 같다. 그 경로를 curl로 직접 `PUT`하지 않는다. 문서 전체를 갈아 끼우므로 테마 하나를 빠뜨리면 그 테마가 지워진다.

## 명령

저장소 루트에서 실행한다. 주소는 `--url` 하나이고 기본은 `http://127.0.0.1:8790`(`tikk-api`)이다. 모든 호출에 환경 변수 `TIKK_API_CATALOG_TOKEN`의 토큰을 붙인다.

`/internal/*`은 공개 호스트에서 404라 서버 안에서만 닿는다. 개발 PC에서는 SSH 포워드를 열고 같은 기본 주소를 쓴다.

```sh
ssh -N -L 8790:127.0.0.1:8790 <사용자>@<서버>
```

서버의 `tikk-api`에는 `TIKK_API_CATALOG_TOKEN`과 `TIKK_API_CATALOG_WORKSPACE`(작업 공간 계정)가 있어야 한다([공용 서비스 운영](public-operations.md)).

```sh
python3 scripts/themes.py list
python3 scripts/themes.py show "반도체 소부장"
python3 scripts/themes.py create "로봇" --after "조선·방산"
python3 scripts/themes.py add "반도체 소부장" 한미반도체 HPSP 403870
python3 scripts/themes.py remove "2차전지" 엘앤에프
python3 scripts/themes.py rename "로봇" "로봇·자동화"
python3 scripts/themes.py move "로봇·자동화" --before "금융"
python3 scripts/themes.py delete "로봇·자동화"
python3 scripts/themes.py add "AI 반도체" 삼성전자 --dry-run
```

| 명령 | 하는 일 |
|---|---|
| `list` | 테마 이름과 종목 수 |
| `show <테마>` | 테마의 종목, 저장 순서 |
| `create <이름> [--before T \| --after T \| --first]` | 빈 테마를 만든다. 자리를 주지 않으면 맨 뒤다. 같은 이름이 있으면 바꾸지 않는다 |
| `rename <테마> <새 이름>` | 이름을 바꾼다 |
| `move <테마> --before T \| --after T \| --first \| --last` | 순서를 바꾼다 |
| `delete <테마>` | 테마를 지운다 |
| `add <테마> <종목>…` | 종목을 맨 뒤에 넣는다 |
| `remove <테마> <종목>…` | 종목을 뺀다 |

고치는 명령은 모두 `--dry-run`을 받는다. 바뀔 내용만 보이고 보내지 않는다. `--json`은 명령 앞에 둔다(`themes.py --json list`). 결과를 JSON 한 줄로 내고, 고치는 명령의 `result`는 `saved`, `unchanged`, `dry_run` 중 하나다.

## 규칙

- **테마는 이름으로 가리킨다.** 이름은 테마끼리 겹치지 않는다. 없는 이름이면 있는 테마 목록을 보이고 실패한다.
- **종목은 이름이나 6자리 코드다.**
  - 코드는 서버 종목 목록에 있어야 넣는다. 다만 `remove`는 목록에서 사라진(상장폐지 등) 코드도 테마에 있으면 뺀다.
  - 이름은 서버 종목 검색 결과 중 이름이 정확히 같은 종목 하나를 고른다. 그런 종목이 없으면 후보를 보이고 실패한다. 예를 들어 `삼성`은 실패하고 `삼성전자`는 된다.
  - 지수는 넣지 않는다.
- **하나라도 정해지지 않으면 아무것도 보내지 않는다.** `add`에 종목 셋을 주고 하나가 애매하면 셋 다 넣지 않는다.
- **이미 있는 종목 넣기, 없는 종목 빼기는 알리기만 한다.** 바뀐 것이 없으면 PUT하지 않는다.
- **명령마다 최신 문서에 적용한다.**
  1. GET으로 최신 테마 문서를 읽고, 명령만 적용한다. 작업 공간에 문서가 없으면 빈 테마에서 시작한다.
  2. revision은 `max(저장된 값 + 1, 지금 밀리초)`로 보낸다. 셋업 동기화가 revision이 큰 쪽을 이기게 하므로([ADR 0024](adr/0024-setup-storage-and-sync.md)) 브라우저와 같은 밀리초 시각을 쓴다.
  3. 읽은 문서 버전을 함께 보낸다. 다른 편집과 겹쳐 409를 받으면 다시 읽어 같은 명령을 다시 적용한다. 3번까지 하고 그래도 겹치면 실패한다.
- **상한과 이름 모양은 서버가 검사한다.** 서버가 거절하면 그 이유를 그대로 보인다.

종료 코드는 0(성공, 바뀐 것 없음, `--dry-run` 포함), 1(거절: 애매한 종목, 없는 테마, 서버 400, 계속 겹침), 2(서버에 닿지 못함)다.

## 추천 테마 게시

작업 공간 테마와 추천 테마 카탈로그를 조회·비교하고, 작업 공간 테마를 카탈로그로 게시한다. 대상 경로는 `/internal/v1/heatmap/catalog`이다. 대상 주소를 따로 둘 때만 `--to`를 주며, 없으면 `--url`이다.

```sh
TIKK_API_CATALOG_TOKEN=… python3 scripts/themes.py catalog show
TIKK_API_CATALOG_TOKEN=… python3 scripts/themes.py catalog diff
TIKK_API_CATALOG_TOKEN=… python3 scripts/themes.py catalog publish --note "12월 정리" --reasons reasons.json --dry-run
TIKK_API_CATALOG_TOKEN=… python3 scripts/themes.py catalog publish --note "12월 정리" --reasons reasons.json
```

| 명령 | 하는 일 |
|---|---|
| `catalog show [--to <대상>]` | 게시된 카탈로그 버전과 테마 목록을 보인다. 원본 테마는 읽지 않는다 |
| `catalog diff [--to <대상>]` | 원본(작업 공간)과 카탈로그의 차이를 테마 이름 기준으로 보인다 |
| `catalog publish [--to <대상>] [--note <메모>] [--reasons <JSON 파일>] [--dry-run]` | 원본 테마를 카탈로그에 게시한다. `--note`는 최대 40자다. `--reasons`는 종목별 사유 JSON 배열 파일을 함께 보낸다. `--dry-run`은 사유 파일을 검증하고 차이와 사유 건수만 보인 뒤 PUT하지 않는다. 작업 공간에 문서가 아직 없으면 게시하지 않는다 |

- **인증 토큰은 환경 변수 `TIKK_API_CATALOG_TOKEN`으로만 넘긴다.** 셸 명령 인자로는 받지 않는다. 값이 비어 있거나 공백뿐이면 요청을 보내지 않고 종료 코드 1로 끝낸다.
- **차이는 테마 이름으로 비교한다.** 추가(`+`), 삭제(`-`), 종목 추가·삭제·순서 변경(`~`), 테마 순서 변경을 요약한다. 바뀐 것이 없으면 `publish`는 PUT하지 않고 끝낸다.
- **사유 파일(`--reasons`)은 UTF-8 JSON 배열이다.** 각 항목은 필수 문자열 `theme`, `symbol`, `reason`과 선택 객체 `source`(`name`, `url`)를 갖는다. 알 수 없는 필드가 있거나 필수 값이 비어 있으면 HTTP 요청을 보내기 전에 종료 코드 1로 거절한다. `--dry-run`에서도 파일을 먼저 검증하고 사유 건수(`사유 N건 포함`, `--json`에서는 `"reasons": N`)를 함께 보인다. 글자 수 상한과 `https://` 주소 형식은 서버가 검사한다(`crates/contract/src/heatmap_catalog.rs`).

```json
[
	{
		"theme": "AI 반도체",
		"symbol": "042700",
		"reason": "HBM 본더 수주 확대",
		"source": {
			"name": "한국경제",
			"url": "https://www.hankyung.com/article/example"
		}
	}
]
```

- **버전 충돌(409)이 나면 자동으로 다시 시도하지 않는다.** `publish`는 최신 카탈로그를 다시 읽어 새 차이를 출력한 뒤 종료 코드 1로 끝낸다. 내용을 확인하고 명령을 다시 실행한다.
- **`--json`은 한 줄 JSON을 출력한다.** `catalog publish`의 `result`는 `published`, `unchanged`, `dry_run`, `conflict` 중 하나다.
- **종료 코드는 기존 명령과 같다.** 0은 성공, 바뀐 것 없음, `--dry-run`이다. 1은 토큰 비어 있음, 인증 실패(401), 경로 꺼짐(404), 요청 거절(400), 버전 충돌(409)이다. 2는 서버에 닿지 못함이다.

## 시험

```sh
python3 -I scripts/test-themes.py
```

루프백의 가짜 서버에 붙어 명령별 결과, 이름 해석, 409 뒤 다시 적용, 카탈로그 조회·비교·게시·충돌·토큰 검증, `--dry-run`, 종료 코드를 확인한다. 실제 서버는 부르지 않는다. 이 시험은 `python3 -I scripts/test-themes.py`로 돌린다.
