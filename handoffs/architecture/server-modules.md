# server 모듈 의존 조사

기준 커밋 a896e86fa(main, #1692 `market-time` 머지 뒤), 2026-12-12. 티켓 #1664의 결과이고, `shared-data`·`broker-io` 추출 순서를 정할 다음 Rust 플랜의 입력이다.

## 재현

```sh
cargo metadata --format-version 1 --no-deps --locked | python3 -I handoffs/architecture/server_modules.py . > server-modules.json
```

- `crates/server/src/lib.rs`의 `mod` 선언을 따라가 파일을 최상위 모듈에 매긴다(`#[path]`, `#[cfg(test)] mod x;` 포함). 매기지 못한 파일은 `lib.rs`뿐이다(`main.rs`, `bin/` 제외).
- 주석·문자열을 지운 뒤 `crate::<모듈>`, `use crate::{a, b::c}` 묶음, `super::`(파일 모듈 경로 기준)를 최상위 모듈 사이 간선으로 센다. 같은 모듈 안 참조는 세지 않는다.
- `#[cfg(test)]` 블록과 시험 파일의 참조는 test로 따로 센다. 덩어리(SCC)와 도달 범위는 **prod 간선만** 쓴다. 파일 모듈 안의 인라인 `mod tests`가 쓰는 `super::`는 한 단계 덜 올라가게 풀리지만 test 간선이라 결과에 영향이 없다.
- 바깥 크레이트는 `server`를 의존으로 적은 워크스페이스 크레이트의 `.rs` 전부에서 `server::<모듈>`을 센다. `tests/`·`benches/`와 `#[cfg(test)]` 블록은 test다.

## 전체 모양

| 값 | |
|---|---|
| 최상위 모듈 | 79 |
| 줄 수(전체 / prod) | 172,294 / 119,587 |
| prod 간선(모듈 쌍) / test에만 있는 간선 | 614 / 65 |
| 강결합 덩어리 | **1개, 모듈 73개, 170,929줄(prod 118,902)** |
| 덩어리 밖(다른 모듈을 쓰지 않는 잎) | `backtest_trades` `http_log` `instance` `pause_gate` `public_ip` `sync_log` |
| 라우터 층(`app` `http` `ws` `account_routes` `user_routes` `system_routes` `drawing_api`)을 빼도 남는 덩어리 | 모듈 63개, 162,947줄 |

모듈 단위로 보면 `server`는 사실상 한 덩어리다. 위쪽 라우터가 묶는 것이 아니라 아래 모듈들이 서로 위를 참조한다. 그래서 바깥 크레이트가 모듈 하나만 써도 prod 도달 범위는 79개 모듈 전부다.

큰 모듈(줄 수 / prod): `kiwoom` 18,863 / 11,036, `screener` 16,349 / 11,871, `trading` 14,070 / 7,396, `market` 10,994 / 5,022, `shared_data` 9,777 / 7,437, `market_overview` 7,648 / 6,953, `kis` 7,110 / 6,257, `history` 5,983 / 3,584, `api` 5,439 / 5,065.

## 바깥 크레이트가 쓰는 모듈

괄호는 prod 참조 수다.

| 크레이트 | prod로 쓰는 모듈 | 시험에서만 쓰는 모듈 |
|---|---|---|
| `collector` | `kiwoom`(72) `shared_data`(67) `config`(24) `api`(24) `screener`(22) `collected_store`(19) `kis`(18) `market_source`(17) `instance`(10) `collector`(10) `history`(9) `symbols`(5) 외 | (prod와 겹침) |
| `rest-pool` | `kiwoom`(13) `api`(2) `market_source`(1) | `instance` |
| `shared-reads` | `api`(5) `quote_minutes`(5) `saved_bars`(4) `calendar`(4) `screener`(3) `pattern_run`(3) `financials` `symbols` `market_source` `micro_series`(각 2) `shared_data` `shared_reads`(각 1) | `kiwoom` `market_overview` `http` `investor_days` |
| `api` | `script_assist`(19) `api`(16) `shared_reads`(11) `account` `config`(각 4) `public`(3) `setup_documents`(2) `calendar` `symbols` `accumulate` `collector` `market_source`(각 1) | — |
| `feed-ingest` | `market_source`(7) `market`(3) `api`(2) `quotes` `shared_data` `shared_reads` `symbols`(각 1) | — |
| `feed-hub` | **없음** | `shared_data` |

## 바로 할 수 있는 것: `feed-hub`

#1692로 `clock`이 `market-time`으로 나간 뒤 `feed-hub`의 prod 코드는 `server`를 전혀 쓰지 않는다(`lib.rs`의 `server::`는 자기 `mod server`다). 시험(`tests/server.rs`)만 `server::shared_data`의 고래 로그 쓰기를 쓴다. `feed-hub/Cargo.toml`의 `server`를 dev-dependency로 내리면 `feed-hub -> server` 위반이 사라지고, `feed-hub` 실행 파일이 23만 줄을 링크하지 않는다. 티켓 #1663 때의 판단("`feed-hub`는 `server`의 여러 모듈을 쓴다")은 #1692 전의 상태였다.

## `shared-data`를 뽑으려면 먼저 끊을 참조

`shared_data`(9,777줄)는 다른 모듈 8개를 쓰고, 29개 모듈이 `shared_data`를 쓴다.

| 대상 | 쓰는 것 | 처리 방향 |
|---|---|---|
| `api`(3) | `Market` `ViDirection`, 순위 DTO 묶음(`Ranking` `RankingFigures` …) | 아래 `api` 정리 뒤 의존으로 둔다 |
| `config`(2) | `SharedData::from_config(&Config)`, `DEFAULT_SCREENER_SNAPSHOT_STALE_LIMIT` | 설정값을 인자로 받게 뒤집는다 |
| `market_source`(2) | `stream::TradeSide`, `rankings::condition_key` | 열거형·순수 함수를 `shared_data`나 공용 어휘로 내린다 |
| `kiwoom`(1) | `wire::screener_listing` | 형식 변환을 호출 쪽으로 옮긴다 |
| `kiwoom_themes`(1) | `KiwoomTheme` | 타입을 내린다 |
| `market_overview`(1) | 개요 타입 | 타입을 내린다 |
| `screener`(1) | `minute::CompactMinuteBar` | 타입을 내린다 |
| `symbols`(1) | `Directory` | 트레이트로 받거나 타입을 내린다 |

## DTO 모듈 `api`가 덩어리를 묶는 고리

`api`(5,439줄)는 59개 모듈이 쓰는데, 스스로는 `market_source`(12)와 `collector`(1)만 쓴다. 쓰는 것은 작은 열거형뿐이다: `market_source::vi::{ViMarket, ViDirection}`, `market_source::rankings::RankingKind`, `market_source::{OverviewFeature, MarketFeature}`, `collector::DaemonJudgment`. 이 다섯을 `api` 쪽으로 내리면 `api`는 잎이 되고, 이것이 `shared-data`·`broker-io` 추출 모두의 첫 단계다.

## `broker-io`(`kiwoom`+`kis`+`market_source`)를 뽑으려면

세 모듈은 서로를 쓰고(`kiwoom`→`market_source` 19·`kis` 5, `kis`→`market_source` 13·`kiwoom` 6, `market_source`→`kiwoom` 10·`kis` 7) 바깥으로는 다음을 쓴다.

- 공통: `api`(24 / 4 / 10), `config`, `symbols`, `investor_days`, `trading`(6 / 3 / 1)
- `kiwoom`만: `history`(11), `instance`(3), `key_owner_client`(2), `alert` `app` `http` `saved_bars` `screener` `shared_data`(각 1)
- `kis`만: `market_overview` `quotes` `sector_taxonomy`(각 1)
- `market_source`만: `bars`(3), `market` `market_overview` `rankings` `system_routes`(각 1)

`kiwoom`→`app`·`http`, `market_source`→`system_routes` 같은 위쪽 참조와 `trading`·`history` 참조가 가장 먼저 끊을 대상이다. `shared-data`보다 일이 크다.

## `calendar`

`calendar`(389줄)는 `shared_data::CollectorPaths` 하나 때문에 덩어리에 들어 있다. 경로를 인자로 받게 하면 `market-time`으로 옮길 수 있다.

## 다음 플랜에 넘기는 순서 제안

1. `feed-hub`의 `server`를 dev-dependency로 내린다(위반 1줄 제거, 작음).
2. `api`가 쓰는 열거형 다섯을 `api`로 내려 `api`를 잎으로 만든다.
3. `calendar`가 경로를 인자로 받게 하고 `market-time`으로 옮긴다.
4. `shared_data`의 바깥 참조 8개를 위 표대로 끊고 `shared-data` 크레이트로 뽑는다.
5. `broker-io`는 4 뒤에 따로 조사한다.
