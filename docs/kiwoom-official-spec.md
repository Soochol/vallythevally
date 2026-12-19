# 키움 공식 REST 명세 계약 시험

키움 공식 REST API 명세 JSON(최신 포털 명세 스냅샷)을 `third_party/kiwoom-rest-api/`에 그대로 두고, 우리 코드가 그 명세와 맞는지 자동 시험으로 고정한다. 키움이 명세를 바꾸면 운영에서 터지기 전에 시험이 먼저 깨진다.

## 위치

| 파일 | 내용 |
|---|---|
| `third_party/kiwoom-rest-api/kiwoom_api_spec.json` | 원본 그대로. TR 377개와 오류코드 `errorCodeList`(39개) |
| `third_party/kiwoom-rest-api/LICENSE`, `NOTICE` | 원본 저장소의 Apache-2.0 원문과 NOTICE |
| `third_party/kiwoom-rest-api/SOURCE.md` | 명세 출처, 받은 날짜, 명세 파일 SHA-256 |
| `scripts/kiwoom-spec.py` | 갱신·가져오기·차이 요약 스크립트 |
| `crates/server/tests/integration/kiwoom_spec_contract.rs` | 계약 시험 |

명세 파일은 다른 곳에 복사하지 않는다. 시험은 이 파일만 읽고 네트워크를 쓰지 않는다.

## 시험이 보는 것

- 오류코드: 명세의 `errorCodeList`가 모두 `CODE_TABLE`에 `Official` 근거로 있고, `Official`이라 적은 REST 코드가 모두 명세에 있다.
- TR 목록: `ApiId`·`TradingApiId`의 모든 값이 명세에 있고 URL과 Method가 같다. 열거형에 값을 더하면 소스를 문법대로 읽어(`syn`) 비교하므로 시험이 샘플을 요구한다.
- 요청 필드: 우리 요청 타입을 직렬화한 본문의 필드 이름이 명세 `requestIo`에 있고, 명세가 필수(`required=Y`)로 둔 필드를 빠뜨리지 않는다. `type`이 빈 항목(HTTP 헤더 `api-id`, `authorization`, `cont-yn`, `next-key`)은 본문 필드로 세지 않는다. 토큰 발급 본문은 합성 transport로 실제 발급 경로를 한 번 돌려 얻는다.
- 응답 필드: 우리 응답 타입이 선언한 필드 이름(serde rename 포함)이 명세 `responseIo`에 있다. `itemId` 앞의 `"- "` 반복 횟수로 중첩 깊이를 해석하고 리스트 타입은 `List<Map>`으로 판정한다. serde가 `deserialize_struct`에 넘기는 필드 목록을 모아 목록 안의 행까지 따라간다. 이 방법으로 필드를 얻지 못하는 응답은 해석기가 읽는 이름을 직접 모은다. 호가(`ka10004`)는 `StockOrderBookResponse::read`가 묻는 이름을 모두 적고, 여러 종목 현재가(`ka10095`)는 행 타입 `QuoteRow`가 선언한 필드를 더하고, `flatten`을 쓰는 테마(`ka90001`, `ka90002`)는 빈 행 하나를 읽어 다시 직렬화한 이름을 쓴다. 응답 타입의 필드를 끝까지 알아내지 못하면 시험이 실패한다.

한계도 있다. 값의 타입과 단위, 실시간(WebSocket) 필드, 거래 TR(`kt`·`ka00001`·`ka10075`)의 요청·응답 본문은 보지 않는다. 거래 요청 타입이 `server::trading` 안에서 비공개라 TR 목록·URL·Method만 본다.

## 명세 갱신

사람이 직접 돌린다. 시험과 CI는 쓰지 않는다. `update`와 네트워크 `diff`는 `gh`가 로그인되어 있어야 한다.

```sh
python3 scripts/kiwoom-spec.py import <명세.json>
python3 scripts/kiwoom-spec.py diff --offline
python3 scripts/kiwoom-spec.py diff
python3 scripts/kiwoom-spec.py update
```

- `import`는 로컬 명세 JSON 파일로 `kiwoom_api_spec.json`과 `SOURCE.md`를 교체하고, 교체 전에 우리 TR과 오류코드의 차이 요약을 출력한다.
- `diff --offline`은 네트워크 없이 받아 둔 파일이 `SOURCE.md`의 SHA-256과 같은지, 우리 TR이 모두 들어 있는지만 확인한다.
- `diff`는 받아 둔 명세와 GitHub 공식 저장소(`Kiwoom-Securities/Kiwoom-REST-API`) 최신 명세를 견주어 우리가 쓰는 TR의 필드 추가·삭제·타입·필수 변경, URL·Method 변경, 오류코드 변화를 보인다. 차이가 있으면 종료 코드 1이다.
- `update`는 GitHub 공식 저장소 최신 커밋의 명세·LICENSE·NOTICE를 받아 파일과 `SOURCE.md`를 바꾼다.
- 우리 TR 목록은 `crates/kiwoom-core/src/api_id.rs`에서 읽는다. 하나도 찾지 못하면 실패한다. 스크립트를 고치면 `python3 scripts/test-kiwoom-spec.py`를 돌린다.

## 시험이 깨졌을 때

1. 어떤 키로 깨졌는지 본다. 출력은 `<TR> <종류> <필드>` 한 줄씩이다.
2. 명세를 막 갱신했다면 `diff`로 무엇이 바뀌었는지 보고, 우리 요청·해석기가 새 명세를 따르는지 판단한다. 운영 영향이 있으면 먼저 고친다.
3. 우리 코드가 명세와 일부러 다르면(운영에서 관측한 동작 등) 시험의 `KNOWN`에 TR·종류·필드와 이유를 함께 적는다. 이유 없이 허용 목록에 더하지 않는다.
4. `KNOWN`에 있던 항목이 더는 어긋나지 않으면 시험이 목록에서 지우라고 알린다.
5. 새 TR을 `ApiId`나 `TradingApiId`에 더했다면 `market_samples`에 샘플 요청을, 거래 TR이면 `TRADING_TRS`에 값을 더한다.
