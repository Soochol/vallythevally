# 분 호가 조회 API

차트 보조지표(총잔량, 호가 잔량 히트맵)가 공용 자료 **분 호가**([ADR 0050](adr/0050-quote-minutes-are-shared-data-made-by-the-collector.md))를 차트 **봉 주기** 단위로 묶어 받는 경로다. **운영자 리스너**와 **공개 리스너** 둘 다 제공하며, 키움 REST를 부르지 않는다.

## 요청

- `GET /api/symbols/{code}/quote-totals?period=1m&venue=combined&from=2026-11-23&to=2026-11-24[&after=1795481880]`
- `GET /api/symbols/{code}/quote-depth?period=3m&venue=combined&source=priceMax&from=2026-11-23&to=2026-11-24[&after=1795481880]`

| 인수 | 뜻 |
|---|---|
| `code` | 주식·ETF 종목 코드(`005930`). 지수와 종목 코드가 아닌 문자열은 `400 bad_request`다. |
| `period` | 분봉 주기(`1m`, `3m`, `5m`, `10m`, `15m`, `30m`, `60m`). 필수다. 일봉 이상(`D`~`Y`)은 `400 bad_request`다. |
| `venue` | `combined`(기본), `krx`, `nxt`. `nxt` 요청에서 종목 목록에 이미 있고 NXT 대상이 아니면 `combined`로 돌려준다. 목록이 아직 없으면 기다리지 않고 요청 거래소 그대로 쓴다. |
| `from`, `to` | 한국 날짜(`YYYY-MM-DD`, 양 끝 포함). 필수다. `from > to`이거나 31일을 넘으면 `400 bad_request`다. |
| `after` | Unix 초(선택). `t >= after`인 점만 돌려준다. 장중 5초마다 꼬리만 다시 받을 때 쓴다. |
| `source` | `quote-depth` 전용. `priceMax`(기본), `peak`, `close` 가운데 하나다. |

## 응답

### 총잔량 (`QuoteTotalsPage`)

`web/src/api/generated/QuoteTotalsPage.ts`.

| 칸 | 뜻 |
|---|---|
| `available` | 서버에 분 호가 자료 폴더(`VALLY_SHARED_DATA_DIR` 또는 `VALLY_HOGA_DATA_DIR`)나 보관소가 설정되었는지 여부. `false`면 기능이 꺼져 있다 |
| `venue` | 실제로 적용된 거래소(`combined`, `krx`, `nxt`) |
| `days` | 요청 범위 날짜마다 `{date, state}`. `state`는 `closed`(닫힌 날 파일 있음), `live`(장중 파일 있음), `notCollected`(그날 폴더는 있으나 요청 종목 없음), `none`(그날 폴더 없음 또는 공용 자료 꺼짐). 보관소로 메운 날은 `closed`이고, 보관소에 그날은 있으나 요청 종목이 없으면 `notCollected`다 |
| `points` | 값이 있는 봉마다 `{t, ask, bid, askWon, bidWon, askBandWon, bidBandWon, askSpanPpm, bidSpanPpm}`. `t`는 봉 시작 시각(Unix 초), `ask`·`bid`는 매도·매수 총잔량(주), `askWon`·`bidWon`은 10호가 금액(원), `askBandWon`·`bidBandWon`은 중간값 ±0.5% 대역 금액(원), `askSpanPpm`·`bidSpanPpm`은 실제 덮은 폭(ppm, 1% = 10,000) |

### 호가 사다리 (`QuoteDepthPage`)

`web/src/api/generated/QuoteDepthPage.ts`.

| 칸 | 뜻 |
|---|---|
| `available` | `QuoteTotalsPage`와 같다 |
| `venue` | 실제로 적용된 거래소 |
| `source` | 적용된 기준(`priceMax`, `peak`, `close`) |
| `days` | `QuoteTotalsPage`와 같다 |
| `points` | 값이 있는 봉마다 `{t, asks, bids}`. `asks`는 `[가격, 잔량]` 오름차순, `bids`는 `[가격, 잔량]` 내림차순 |

## 봉 묶기와 공백 규칙

- 각 날짜는 그날 첫 분이 속한 봉부터 시작한다. 닫힌 날은 20:00 전까지, 장중은 현재 시각이 속한 봉까지 낸다. 날짜를 넘겨 직전 값을 잇지 않는다.
- 유효한 분은 **단일가 호가**가 아니고(`singlePrice: false`) 해당 거래소의 `close` 사다리가 비어 있지 않은 분이다.
- 봉 안에 유효한 분이 하나라도 있으면 점을 낸다. `quote-totals`와 `quote-depth`의 `close`는 마지막 유효한 분을 쓴다. `quote-depth`의 `peak`는 유효한 분 가운데 총잔량(매도+매수)이 가장 큰 분을 고르고 같으면 이른 분을 쓴다. `priceMax`는 유효한 분들의 가격별 최댓값을 합친다. 유효한 분이 하나도 없으면 세 기준 모두 점을 내지 않는다.
- 봉 안에 분이 없으면 같은 날 직전 분의 `close`를 잇는다(`quote-depth`도 세 기준 모두 그 `close`). 직전 분이 점이 없는 분이거나 `gaps`의 시작 초가 `[직전 분의 closeSec, 이 봉의 끝 초)` 안에 있으면 잇지 않는다.

## 읽기와 캐시

- 공용 자료 폴더(`VALLY_SHARED_DATA_DIR`)가 있으면 그 폴더에서, 없으면 `<VALLY_HOGA_DATA_DIR>/shared`에서 `quote_days`와 `read_quote_day`를 블로킹 스레드 풀(`spawn_blocking`)로 읽는다. 여러 날이 캐시에 없으면 나란히 읽고, 봉 묶기도 블로킹 스레드에서 수행한다.
- 닫힌 날은 `(날짜, 종목)` 단위로 최대 64개까지 LRU 캐시에 두고 다시 압축을 풀지 않는다.
- 장중 날과 날짜 폴더 목록(`quote_days`)은 서버 시계 기준 2초 동안 캐시한다.
- 공용 자료 폴더의 파일 읽기 오류는 캐시하지 않고 `500 internal`로 답한다.
- 보관소(`VALLY_HOGA_ARCHIVE_DIR`, 공개 서버 `api`는 `TIKK_API_HOGA_ARCHIVE_DIR`)를 주면 위 폴더에 그날 그 종목 분 호가가 없을 때만 보관소의 호가(`<날짜>/<종목>/hogaplay/snapshots.parquet`)로 만든다. 둘 다 있으면 공용 자료가 이긴다. 보관소는 KRX 단독이라 `combined`와 `krx`가 같고 `nxt`는 점이 없다. 보관소 날은 `(날짜, 종목)` 단위로 최대 128개까지 따로 캐시한다. 보관소 색인과 동시 2개 조회 한도는 같은 서버의 다른 수집 저장소 읽기와 함께 쓴다.
- 보관소의 한 날 파일이 깨져 해석하지 못하면(Parquet이 아니거나 잘렸거나 페이지·푸터가 손상됐거나 열이 맞지 않음) 그날만 `notCollected`로 답하고 경고를 남긴다. 나머지 날은 그대로 답한다. 보관소 폴더 훑기, 파일 상태 확인, 파일 열기·읽기, DuckDB 연결, 메모리 부족, 조회 중단처럼 파일 내용 탓이 아닌 실패는 `500 internal`이다. 웹은 `200`으로 받은 범위를 다시 묻지 않으므로 일시 오류를 `notCollected`로 답하지 않는다. DuckDB는 손상 파일에 `IO Error`나 `INTERNAL Error`도 내므로, 환경 오류로 정해 둔 종류가 아니고 파일을 끝까지 다시 읽을 수 있으면 손상으로 본다.
- 손상 파일이 DuckDB 인스턴스를 쓸 수 없게 만들면, 그 뒤 처음 무효화 오류를 받은 수집 저장소 읽기가 공유 인스턴스를 버리고 따로 연 인스턴스에서 한 번 다시 읽는다. 다음 읽기는 새 공유 인스턴스를 쓴다. 연결할 때마다 확인 쿼리를 하지 않는다. 파일별 실패를 건너뛰고 결과를 내는 분 요약 읽기만은 오류가 호출자까지 올라오지 않으므로, 요청을 시작할 때 연결을 한 번 확인한다.
- 공용 폴더에 없는 날은 모두 보관소에 묻는다. 보관소에 그날이나 그 종목이 없다는 결과와 읽기 실패는 캐시하지 않으므로, 그런 날은 요청마다 조회 자리를 거쳐 다시 확인한다.

## 시험

- 경로·규칙: `python3 scripts/dev.py cargo test -p server --test quote_routes`
- 공개 리스너: `python3 scripts/dev.py cargo test -p server --test public_shared`
- TypeScript 계약: `python3 scripts/dev.py cargo test -p server --test contract`
