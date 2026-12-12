# 매매 복기 일지 문서 (`journal`)

공개 모드에서 매매 복기의 진입 맥락·메모는 계정 소유 문서 `DocumentKind::Journal`(wire 이름 `journal`)에 월 단위로 저장한다([ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md), [POLICIES §3.2](POLICIES.md)).

## 문서 열쇠와 크기 상한

- 경로: `/v1/documents/journal/<YYYY-MM>`
- 문서 `id`: `YYYY-MM` 형식(`1970-01`~`2999-12`). 월이 `01`~`12` 밖이거나 형식이 다르면 `400 invalid_request`로 거절한다.
- 문서 본문 상한: `JOURNAL_MONTH_BYTES = 256 KiB`
- 항목 상한: 월 `MAX_JOURNAL_ENTRIES = 500`건
- 메모 상한: 항목당 `MAX_JOURNAL_MEMO_CHARS = 2000`자
- 태그 상한: 항목당 `MAX_JOURNAL_TAGS = 16`개, 태그당 `1~40`자
- 진입 화면 설정 맥락 상한: 주기 `1~16`자, 지표 `MAX_JOURNAL_INDICATORS = 24`개(이름 `1~64`자)
- `(accountRef, day, orderNo)`는 같은 월 문서 안에서 중복될 수 없다.
- 계정 삭제(`DELETE /v1/account`) 시 다른 문서 종류와 함께 일괄 삭제된다.

## 본문 모양 (`JournalMonth`)

```json
{
  "revision": 1,
  "entries": [
    {
      "accountRef": "acc_opaque_9a8b7c",
      "day": "2026-11-09",
      "orderNo": "0001234",
      "code": "005930",
      "memo": "돌파 진입 후 분할 청산",
      "tags": ["돌파", "오전장"],
      "chart": {
        "period": "5m",
        "indicators": ["vwap", "ema20"]
      }
    }
  ]
}
```

## 넣는 것과 넣지 않는 것

| 구분 | 항목 |
|---|---|
| 저장함 | 불투명 계좌 참조(`accountRef`), 체결 날짜(`day`, 문서 월과 일치), 주문 번호(`orderNo`), 선택 종목 코드(`code`), 사용자 메모(`memo`), 태그(`tags`), 진입 시 화면 설정 맥락(`chart.period`, `chart.indicators`) |
| 저장하지 않음 (쓰기 시 `400 invalid_request`) | 체결 원문(`price`, `entryPrice`, `quantity`, `amount`), 계좌번호 원문(`accountNo`, `accountNumber`, 또는 8~12자리 숫자/`DDDDDDDD-DD` 형태의 `accountRef`), 시세 원문·파생 계산값(`daily`, `size`, `volume`, `market`, `intraday`, `flow`, `book`, `mfePct`, `maePct`, `slippageTicks`, `ohlcv`, `bars`, `candles`, `quotes`) |

시세 파생 계산값은 서버 문서에 저장하지 않고 브라우저에서 공용 읽기 자료와 체결 내역으로 다시 계산한다. 운영자 서버 셋업 묶음에서 진입 맥락을 가져올 때도 금지 칸은 떼고 저장하며 화면에 "시세 값은 다시 계산됩니다"를 안내한다.

## 순수 계산 코어와 WASM 경계 (`journal-core` · `journal-wasm`)

체결 포렌식과 진입 장중 맥락의 순수 계산은 `crates/journal-core`에 두고, 서버(`crates/server/src/trading/{forensics,entry_intraday}.rs`)는 입출력만 모아 같은 코어를 참조로 호출한다. 코어는 `domain`과 `serde`만 쓰며 `tokio`·`reqwest`·`Instant`·파일·환경 변수를 쓰지 않고 체결 내역을 로그나 전역 상태에 남기지 않는다.

브라우저용 WASM 묶음 `crates/journal-wasm`은 `scripts/web.py`가 `web/src/wasm/journal/`에 빌드하며 두 함수를 내보낸다.

- `computeForensics(inputJson: string)`: `ForensicsDayInput`(`date`, `account`, `fills`, `intendedPrices`, `symbols: { [code]: { kind?, ticks?, bars?, program?, microEvents? } }`)을 받아 `ExecutionForensics` JSON 객체를 돌려준다. `ticks`가 비어 있으면 1분봉 `bars`로 틱 점을 합성해 MFE/MAE와 기준가를 계산한다.
- `computeEntryIntraday(inputJson: string)`: `EntryIntradayInput`(`minutes`, `entrySecs`, `price`, `indexMinutes?`, `indexPrevClose?`, `programPoints?`)을 받아 `EntryIntradaySummary`(`toEntry`, `volumeBefore`, `indexChangePct`, `program`) JSON 객체를 돌려준다.

## 공개 모드 자료 흐름과 확정일 캐시

공개 모드에서 `/journal`과 `/journal/analytics`는 운영자 서버 경로(`/api/trading/executions/*`)를 호출하지 않는다. 갈림은 `web/src/journal/tradingApi.ts` 한 곳에서 수행하며, 계산 모듈(`publicHistory`·`publicForensics`·`journalDocuments`)과 `journal-wasm`은 공개 모드 일지 경로에서만 지연 로드된다. 체결 이력만은 전송 런타임이 있으면 운영자 모드에서도 `publicHistory.ts`로 받는다.

1. **체결 이력**: 키가 연결된 계좌가 준비되면 직결·전송 런타임(`orders.executionHistory`)으로 체결 내역을 조회한다. 키가 없으면 중립 안내만 보이고 조회하지 않으며, 오늘만 지원하는 계좌가 지난 기간을 요청하면 `TodayOnlyNotice`로, 증권사가 주지 않는 지난 날이 있으면 첫 제공일을 담아 `PastUnavailableNotice`로 안내한다. 지난 날 조회 규칙은 [직결 주문](direct-trading.md)을 따른다.
2. **확정일 캐시(IndexedDB `tikk-journal-history-v1`)**:
   - 열쇠: `(accountId, opaqueAccountRef, day)`. 계좌 참조는 SHA-256 기반 불투명 값(`acc_<24hex>`)으로 바꾸어 계좌번호 원문을 저장하지 않는다.
   - 오늘(`today`) 이전의 확정일만 저장한다. 당일은 항상 새로 조회한다.
   - 다시 연 확정일은 엔진·증권사 호출 0건으로 캐시에서 즉시 읽는다.
   - 미캐시 기간은 최신 날부터 순차 조회하고 답마다 바로 저장한다. 키움은 평일 하루씩, 한투는 구간 하나다. 한 번에 평일 20일까지 받고 남은 평일 수를 `pendingDays`로 돌려주면 화면이 진행을 보이며 이어 받는다.
   - 증권사가 주지 않는 날(첫 제공일보다 앞)은 저장하지 않고 더 묻지 않는다. 첫 제공일은 날짜가 바뀌거나 새로고침하면 다시 확인한다.
   - 증권사 계좌마다 최대 400일을 유지하며 초과 시 오래된 날부터 삭제한다.
   - 로그아웃, 계정 전환, 키·계좌 삭제 시 해당 계정의 캐시를 즉시 비운다.
3. **브라우저 WASM 포렌식**: 전용 Web Worker(`web/src/journal/forensicsWorker.ts`)가 `journal-wasm`을 로드해 계산하므로 메인 스레드를 막지 않으며, 날짜가 바뀌면 이전 계산을 폐기한다. 시세 입력은 공용 읽기(`/api/bars/jump`, `/api/symbols/{code}/program-series`, `/api/symbols/{code}/micro-events`)에서 종목당 최대 3건·동시 4건·React Query 열쇠 공유로 모은다. 해당 날짜의 공용 시세 자료가 없으면 포렌식 패널에 "이 날의 시세 자료가 없어 분석을 보여 줄 수 없습니다"를 보이고 체결 목록은 그대로 유지한다.
4. **메모·태그 문서**: `web/src/journal/journalDocuments.ts`가 보이는 1~2개월의 `/v1/documents/journal/<YYYY-MM>` 문서만 읽고 쓰며, 요청 본문에는 불투명 계좌 참조·날짜·주문번호·종목코드·메모·태그·화면 설정 맥락만 싣고 체결 가격·수량·시세 값은 싣지 않는다.
