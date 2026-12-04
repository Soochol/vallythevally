# 유사 패턴 검색 경로 `POST /api/patterns/similar`

스크리너 메모리 판(`Edition`)의 확정 일봉에서 기준 구간과 모양이 닮은 과거 구간을 찾는다. 탐색 엔진은 `crates/pattern`, 서버 경로와 캐시는 `crates/server/src/pattern_run/`에 있다. 타입은 `Pattern*`·`Similar*`이며 `web/src/api/generated/`에 생성된다. 구조체 필드는 camelCase, 열거 값은 snake_case다.

## 요청

`PatternSimilarRequest`(본문 한도 `setup::JSON_LIMIT`, 64KB):

| 필드 | 뜻 |
|---|---|
| `ref` | 필수. 기준 패턴(`PatternReferenceInput`). `kind`로 두 가지 중 하나를 보낸다 |
| `filters` | 선택. `SimilarWindowFilters`. 생략하면 기본값(`align: true`, 나머지 기본)을 쓴다 |
| `untilDate` | 선택. `YYYY-MM-DD`. 이 날짜 이하에 끝나는 구간만 탐색한다. 판의 첫 거래일보다 이른 날짜면 0건으로 답한다 |
| `minScore` | 선택. 최소 일치도(0~100, 기본 60.0) |
| `maxResults` | 선택. 최대 결과 수(1~50, 기본 30) |
| `session` | 선택. 운영자 리스너에서 같은 화면(탭)을 가리키는 64바이트 이하 글자. 같은 `session`의 새 요청이 이전 실행을 멈춘다. 공개 리스너에서는 무시하고 계정을 쓴다 |

### `ref`(`PatternReferenceInput`)

- `kind: "bars"`: 메모리 판의 종목과 날짜 구간으로 기준을 뽑는다.
  - `code`(6자리 종목코드), `start`(`YYYY-MM-DD`), `end`(`YYYY-MM-DD`, `start <= end`).
  - 구간 길이는 3~15봉이어야 하며, 끝 봉에 60일선과 ATR(20) 이력이 있어야 한다.
- `kind: "features"`: 저장된 패턴처럼 ATR 정규화 특징 열과 추세 프레임을 직접 보낸다.
  - `bars`: `PatternBarFeature[]`(3~15봉). 각 원소는 `body`, `upperTail`, `lowerTail`, `gap`, `volRatio`, `ma5Dist`, `ma20Dist`, `dir`(`down`·`flat`·`up`)다.
  - `frame`: `PatternTrendFrame`(`alignment`, `slope20`, `slope60`, `position`).
  - `code`, `name`, `start`, `end`, `market`(`kospi`·`kosdaq`), `excludeSelf`(기본 `true`)는 선택이다.
  - `excludeSelf`가 참이고 `code`와 `end`가 메모리 판에 존재하면 자기 자신과 겹치는 구간을 뺀다. 종목이 상장폐지되거나 판에 없어도 특징 열만으로 탐색한다.

### `filters`(`SimilarWindowFilters`)

| 필드 | 기본 | 값과 뜻 |
|---|---|---|
| `align` | `true` | 사례 끝 봉의 5·20·60 이평 배열이 기준과 같아야 한다 |
| `pos` | `false` | 봉마다 종가의 5·20선 위아래 부호와 거리를 조건과 점수에 넣는다 |
| `dtw` | `false` | 사코에-치바 띠 안에서 시간 신축을 허용한다 |
| `vol` | `off` | `off`(무시), `similar`(거래량 비율 점수 반영), `spike`(거래량 급증 여부 일치 + 점수 반영) |
| `slope` | `off` | `off`(무시), `same`(20일선 기울기 일치) |
| `slope60` | `false` | 60일선 기울기 일치 |
| `barPosition` | `false` | 끝 봉의 이평선 위치 분류 일치 |
| `dir` | `all` | 봉 방향 일치 기준. `all`(모두 같음), `most`(80% 이상), `any`(상관없음) |
| `period` | `all` | 탐색 기간. `all`(전체), `3y`(750거래일), `1y`(250거래일), `6m`(125거래일). 기준점은 `untilDate` 또는 판의 마지막 날이다 |
| `scope` | `all` | 종목 범위. `all`(전 종목), `market`(기준과 같은 시장), `self`(기준 종목만) |

스크리너 메모리 판(`Edition`)은 종목별 업종 코드 대신 시장 구분(`kospi`·`kosdaq`)을 갖는다. 따라서 같은 범주 필터는 `scope: "market"`으로 제공한다. `ref.kind = "features"`에서 `scope: "market"`을 쓰려면 종목이 판에 있거나 `ref.market`을 보내야 한다. `scope: "self"`는 기준 종목이 판에 있어야 한다.

## 응답

HTTP 200으로 `PatternSimilarResponse`를 돌려준다.

| 필드 | 뜻 |
|---|---|
| `generation` | 탐색에 쓴 스크리너 메모리 판 세대 |
| `lastDay` | 판의 마지막 확정 거래일(`YYYY-MM-DD` 또는 `null`) |
| `reference` | `PatternReferenceSummary`. `code`, `name`, `start`, `end`, `barCount`, `frame`, `features`, `bars`(핵심 구간과 직전 4봉의 OHLCV·`ma5`·`ma20`·`ma60`·`atr20`·`vma20`), `coreStartIndex` |
| `scanned` | `PatternSearchStats`. `total`(검사한 후보 일 수), `passedFrame`(프레임 통과 수), `aboveMinScore`(최소 일치도 이상 수) |
| `matches` | `PatternMatchItem[]`. `code`, `name`, `start`, `end`, `score`, `components`(`body`, `tail`, `gap`, `maPosition`, `volume`), `dtwShift`, `dirMismatches`, `frame`, `bars`(핵심 구간 + 직전 4봉), `coreStartIndex` |
| `elapsedMs` | 계산에 걸린 시간(밀리초) |
| `cached` | 메모리 캐시에서 바로 답했는지 여부 |

`ref.kind = "features"`에서 종목이나 날짜가 판에 없으면 `reference.bars`는 빈 배열, `reference.coreStartIndex`는 `0`으로 내려간다.

## 실행·캐시·취소

- 파생 인덱스(`pattern::PatternIndex`)는 첫 요청 때 현재 `Edition` 세대에 대해 지연 생성하고, 같은 세대의 후속 요청은 이를 재사용한다. 세대가 바뀌면 새 인덱스를 한 번만 다시 만든다.
- 결과 캐시 키는 `(정규 요청 SHA-256, 세대)`다. `session`은 키에 넣지 않으며, `minScore`·`maxResults`·`excludeSelf`의 생략과 기본값은 같은 키로 정규화한다. 최근 64건을 메모리에 보관한다.
- 서버 전체 동시 탐색은 4건까지다. 넘으면 앞 실행이 끝날 때까지 기다린다.
- 같은 실행 주체(공개 리스너는 계정, 운영자 리스너는 `session` 또는 기본 운영자 레인)의 새 요청은 이전 실행을 취소하고 차례로 실행한다. 요청 연결이 끊겨도 실행을 멈춘다.
- 탐색 한 건의 시간 한도는 5초다. 취소되거나 시간 한도를 넘긴 실행은 캐시에 넣지 않는다.

## 레이아웃 창 `WindowContent::Similar`

작업 영역 레이아웃의 `similar` 창은 마지막 기준과 필터만 저장한다. 결과 목록과 탐색 기록은 브라우저 세션 상태에 둔다.

```json
{
	"id": "sim-1",
	"link": "a",
	"kind": "similar",
	"lastRef": {
		"code": "005930",
		"start": "2024-03-04",
		"end": "2024-03-08"
	},
	"filters": {
		"align": true,
		"pos": false,
		"dtw": false,
		"vol": "off",
		"slope": "off",
		"slope60": false,
		"barPosition": false,
		"dir": "all",
		"period": "all",
		"scope": "all"
	}
}
```

- `lastRef`와 `filters`는 모두 선택이다. 둘 다 없으면 SQLite `layout_windows.similar` 열에 `NULL`로 저장한다.
- 레이아웃 저장 검증(`crates/server/src/setup_documents.rs`)은 `lastRef`가 있을 때 6자리 주식 코드 형식, `YYYY-MM-DD` 날짜 형식, `start <= end`를 검사한다.

## 오류

| 상황 | HTTP 상태 | `error.code` |
|---|---|---|
| JSON 본문 오류, 날짜·종목코드 형식 오류, 3~15봉 범위 밖, 이력 부족, `minScore`·`maxResults` 범위 밖, `scope` 전제 부족, 시간 한도(5초) 초과 | 400 | `bad_request` |
| 공개 리스너에서 로그인하지 않음 | 401 | `signed_out` |
| `ref.kind = "bars"`의 종목 또는 시작·종료일 일봉이 판에 없음 | 404 | `not_found` |
| 같은 실행 주체의 새 요청이 이 실행을 취소함 | 409 | `conflict` |
| 스크리너 저장소가 비어 있음 | 409 | `screener_not_ready` |
| 요청 본문이 64KB(`setup::JSON_LIMIT`)를 넘음 | 413 | `payload_too_large` |

## 공개 리스너

공개 리스너에도 `POST /api/patterns/similar`를 연다. 로그인한 계정만 호출할 수 있으며, 계정 단위로 취소 레인을 분리한다. 키움 API는 호출하지 않는다. 계정마다 분당 8건(`VALLY_PUBLIC_PATTERN_SIMILAR_ACCOUNT_PER_MINUTE`)이 넘으면 `429`와 `Retry-After`다. 여러 사용자 서버(`api` + `shared-reads`)도 같은 경로를 같은 한도(분당 8건·몰아 4건)로 연다([ADR 0065](adr/0065-similar-pattern-explicit-search-and-setup-document.md)).

## 저장 패턴 셋업 문서 `/api/setup/similar-patterns`

`DocumentKind::SimilarPattern`(`"similar_pattern"`)으로 내 패턴 라이브러리를 저장·동기화한다([ADR 0065](adr/0065-similar-pattern-explicit-search-and-setup-document.md)). 운영자 리스너와 공개 리스너(로그인 필수) 모두 같은 경로를 제공한다.

| 경로 | 응답 |
|---|---|
| `GET /api/setup/similar-patterns` | `SimilarPatternSummary[]` (수정 시각 내림차순) |
| `GET /api/setup/similar-patterns/{id}` | `SimilarPattern` (없으면 404 `not_found`) |
| `PUT /api/setup/similar-patterns/{id}` | `SimilarPatternInput` 저장 후 `SimilarPattern` 반환 (본문 한도 64KB, 계정당 최대 200개, 구 revision은 409 `stale_revision`) |
| `DELETE /api/setup/similar-patterns/{id}` | 204 No Content (삭제 표시로 동기화) |
