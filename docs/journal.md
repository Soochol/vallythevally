# 매매 복기 일지 문서 (`journal`)

공개 모드에서 매매 복기의 진입 맥락·메모는 계정 소유 문서 `DocumentKind::Journal`(wire 이름 `journal`)에 월 단위로 저장한다([ADR 0083](adr/0083-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md), [POLICIES §3.2](POLICIES.md)).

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
