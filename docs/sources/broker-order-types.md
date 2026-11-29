# 증권사 신규 주문 유형 코드 출처 (키움·한투)

조사일: 2026-11-29. 실제 증권사·모의투자 서버에는 주문을 보내지 않았다.

## 키움 REST API (`kt10000` 매수, `kt10001` 매도)

- 출처
  - [키움 REST API 가이드 `kt10000`](https://openapi.kiwoom.com/m/guide/apiguide/01/kt10000)
  - [키움 REST API 가이드 `kt10001`](https://openapi.kiwoom.com/m/guide/apiguide/01/kt10001)
- 경로: `POST /api/dostk/ordr` (운영 `https://api.kiwoom.com`, 모의투자 `https://mockapi.kiwoom.com`).
- `trde_tp` (매매구분, `String`, 필수 `Y`, 길이 2) 원문 설명 발췌:
  - `0:보통, 3:시장가, 5:조건부지정가, 81:장마감후시간외, 61:장시작전시간외, 6:최유리지정가, 7:최우선지정가, ...`
- `ord_uv` (주문단가, `String`, 필수 `N`, 길이 12, 단위 원):
  - 보통 지정가(`"0"`)는 정수 가격 문자열을 넣는다.
  - 시장가(`"3"`)와 최유리지정가(`"6"`)는 가격을 지정하지 않으므로 빈 문자열 `""`을 보낸다.
- 모의투자(`VALLY_KIWOOM_ENV=mock`) 제약 여부:
  - 두 공식 가이드 모두 모의투자 도메인 `https://mockapi.kiwoom.com`을 명시하며 `trde_tp`에 대한 모의 제한은 적지 않았다.
  - [docs/kiwoom-mock-trading.md](../kiwoom-mock-trading.md)에도 확인된 제한 기록이 없다.
  - 실제 `mockapi.kiwoom.com`에서의 시장가·최유리지정가 체결 동작은 아직 수동 확인하지 않았다(확인 못 함).

## 한국투자증권 Open API (`TTTC0012U` 매수, `TTTC0011U` 매도)

- 출처
  - 공식 GitHub 저장소 [koreainvestment/open-trading-api](https://github.com/koreainvestment/open-trading-api) 커밋 `b0a0d33b7e5f863a8f3c6790f50adb840829c806` (2026-11-24)
    - `examples_llm/domestic_stock/order_cash/order_cash.py`
    - `examples_llm/domestic_stock/inquire_psbl_order/inquire_psbl_order.py`
  - KIS Developers 공식 포털(`apiportal.koreainvestment.com`) 국내주식 현금주문 `[v1_국내주식-001]` 규격
- 경로: `POST /uapi/domestic-stock/v1/trading/order-cash` (매수 `TTTC0012U`, 매도 `TTTC0011U`).
- `ORD_DVSN` (주문구분, `String`, 필수):
  - `"00"`: 지정가
  - `"01"`: 시장가
  - `"03"`: 최유리지정가
- `ORD_UNPR` (주문단가, `String`, 필수):
  - 지정가(`"00"`)는 정수 가격 문자열을 넣는다.
  - 시장가(`"01"`)와 최유리지정가(`"03"`)는 `"0"`을 보낸다. `order_cash.py`가 빈 문자열(`""`)을 거부하며, 공식 포털과 샘플 주석은 단가가 없는 주문의 주문 금액을 상한가로 산정한다고 명시한다(`ORD_UNPR(주문단가)가 없는 주문은 상한가로 주문금액을 선정하고 이후 체결이되면 체결금액로 정산됩니다`).
- 실제 한투 실전 계좌에서의 시장가·최유리지정가 주문 전송은 아직 수동 확인하지 않았다(확인 못 함).

## 이 저장소 매핑 요약

| `api::OrderType` | `price` | 키움 `trde_tp` | 키움 `ord_uv` | 한투 `ORD_DVSN` | 한투 `ORD_UNPR` |
|---|---|---|---|---|---|
| `limit` (기본) | 필수 양수 | `"0"` | `"<가격>"` | `"00"` | `"<가격>"` |
| `market` | 없음 (`null`/생략/0) | `"3"` | `""` | `"01"` | `"0"` |
| `best_limit` | 없음 (`null`/생략/0) | `"6"` | `""` | `"03"` | `"0"` |
