# tikk 차별화 기능 — 상위 10 명세, 6개월 로드맵, PR 분할 (`vision-features-opus`)

작성 2026-12-05. 기준 커밋 `439cf3c1`(worktree `bolt-vision-features-opus`, `git status` 깨끗함). 인터랙티브 시안(`vision-features-proposal.html`)은 저장소 밖 작업 폴더에만 있습니다. 숫자 예시는 모두 가짜이고, 성능 숫자는 표시가 없으면 **추정**입니다.

## 0. 결론

- tikk는 국내 앱에 없는 재료를 이미 갖고 있습니다. 전 FID 원시 호가·체결 저장소, 고래 스트림, 허수 취소·아이스버그 감지, 거래원 이동 추정, ETF 동시 매집, 진입 맥락 7축 매매일지가 그것입니다. 다만 이 재료가 서로 다른 창에 흩어져 있어, 합치는 일은 사람이 하고 있습니다.
- 가장 큰 빈틈은 **사용자 알림 엔진이 없다는 것**입니다. ADR 0005와 `GLOSSARY.md:805-821`은 결정만 해 두었고, `crates/server/src/alert/`는 운영 알림(`model.rs:65-95`)입니다. 경쟁 앱이 기본으로 주는 기능이 비어 있습니다.
- 후보 36개를 점수(효과×3 + 차별×3 + (6−비용)×2 + 데이터×2, 만점 50)로 줄 세워 상위 10개를 골랐습니다. 비슷한 후보는 묶었습니다.
- 로드맵은 두 분기입니다.
  - Q1(12~2월) **판단을 입체로**: 입체 알림, 수급 합의 레이더, 호가 진정성 지도, 단일가 판독기, 주문 전 거울.
  - Q2(3~5월) **내 매매가 나를 가르친다**: 고스트 복기, 복기→규칙 루프, 상황 검색, 장전 작전판, 테마 전염.
- PR은 26개, 기능 트랙은 10개입니다. 분기마다 공용 파일만 건드리는 이음매 PR을 먼저 머지합니다.

## 1. 근거

### 1.1 고유 자산(직접 연 줄만 인용)

| ID | 자산 | 근거 |
|---|---|---|
| A1 | 원시 호가·체결 저장소. 키움 실시간 11종을 전 FID Parquet으로 영구 보관합니다 | `docs/collector-store-format.md:1-52`, `crates/collector/src/protocol.rs:92-115` |
| A2 | 호가·틱 복기. 장중에도 지난 날을 재생하고, 여러 창이 같은 커서를 씁니다 | `crates/server/src/book_replay/mod.rs:88-95`, `web/src/features/replay-core/replayEngine.ts` |
| A3 | 고래 스트림. 1천만 원 이상 부호 있는 체결입니다 | `crates/server/src/shared_data/whales.rs:12`, `web/src/features/whale/WhaleWindow.tsx:249` |
| A4 | 미시구조 감지. 허수 취소, 아이스버그, OFI, 새 호가벽을 계산합니다 | `crates/domain/src/micro.rs:15-38`, `crates/server/src/micro_events/mod.rs:309`, `crates/server/src/fresh_walls.rs:472` |
| A5 | 거래원 입체·이동 추정 | `web/src/features/brokers/transfer.ts:9` |
| A6 | 프로그램, 투자자 13주체, 장중 표본, 선물 원장 | ADR 0034·0073, `crates/server/src/micro_series/mod.rs:980` |
| A7 | 장전 동시호가 비교와 예상체결 이력 | `web/src/features/premarket/logic.ts:4-7`, `crates/server/src/premarket/mod.rs:578-580`, ADR 0067 |
| A8 | 실시간 스크리너(호가벽·고래·프로그램·VI 조건) | `web/src/api/screener.ts:20`, `web/src/api/generated/Condition.ts` |
| A9 | 유사 패턴(DTW) | `crates/pattern/src/score.rs:372`, `crates/pattern/src/index.rs:402` |
| A10 | 백테스트, 판정 6신호, 자연어→코드 | `web/src/features/backtest-page/verdict.ts:10`, ADR 0063 |
| A11 | 매매일지, 진입 맥락 7축, 체결 포렌식 | `web/src/api/generated/EntryContext.ts`, `ExecutionForensic.ts`, `journalPatternConditions.ts:1`, `journalPatternModel.ts:15` |
| A12 | ETF 컨빅션(동시 매집, 역추적, 좌수 자금) | `web/src/features/etf-page/ConvictionRadar.tsx:28`, `crates/server/src/etf/mod.rs:325-333` |
| A13 | 히트맵·테마 | `web/src/features/heatmap-page/HeatmapPage.tsx:98`, `crates/server/src/heatmap_flow/mod.rs:55` |
| A14 | 시장 종합(RRG, 세션 DNA, X-Ray, 지수 기여, 공시 레이더) | `web/src/features/market-page/RrgQuadrantCard.tsx:484`, `SessionDnaCard.tsx:134` |
| A15 | 창 18종, 링크 10색, 명령 팔레트 | `web/src/layout/kinds.ts:19-38`, `web/src/stores/layout.ts:736` |
| A16 | 판정, 섹터, 주도 사례 | `GLOSSARY.md:823-898`, `research/leader-cases/README.md` |
| A17 | 주문, 모으기 서명 규칙 | `crates/server/src/trading/routes.rs:33-59`, ADR 0065(임대) |
| A18 | AI 원장(운영자 키, 원자 예산) | ADR 0077, `docs/backtest-api.md:103-190` |
| A19 | 닫힌 분봉, 분 호가, 24바이트 호가 셀 | `docs/collector-shared-data.md:152-236` |

### 1.2 코드에서 찾은 빈틈

| ID | 빈틈 | 근거 |
|---|---|---|
| G1 | 사용자 알림 엔진이 없습니다. 웹에는 스크리너 진입 알림만 있습니다 | ADR 0005, `web/src/features/screener/entryAlert.ts` |
| G2 | LLM 쓰임은 `POST /api/script/assist` 하나뿐입니다 | `crates/server/src/script_assist/` |
| G3 | 유사 패턴이 일봉 모양만 봅니다 | `docs/pattern-api.md` |
| G4 | 전략이 장중에 돌지 않습니다. 자동감시 주문 생성은 `auto_orders_unwired`입니다 | `crates/server/src/trading/routes.rs:42-44` |
| G5 | 미시 이벤트가 보조지표·스크리너 조건에서 멈추고, 알림이나 합성으로 이어지지 않습니다 | `web/src/api/microEvents.ts` |
| G6 | 전략 언어에 장중 수급·호가 계열이 없습니다 | `docs/strategy-python.md` |
| G7 | 수급 창들이 흩어져 있습니다 | `web/src/layout/kinds.ts:19-38` |

### 1.3 경쟁 앱(요약, 근거는 HTML §5·§8)

- **키움**
  - 복기차트 [0605]는 장 마감 뒤(16:00~익일 07:00)에만 분·틱 봉을 재생합니다.
  - 자동일지차트 [0606], 봉패턴분석 [1519], 거래원입체분석, 실시간 조건검색이 있습니다.
- **미래에셋 카이로스**: 유사패턴종목검색 [0550]이 있습니다.
- **토스·한투·NH·키움**: 2025~2026 신기능이 AI 요약·검색과 웹 트레이딩에 몰려 있습니다.
- **해외 도구**
  - Bookmap: 유동성 히트맵과 아이스버그 추적이 있습니다.
  - TradingView: 히트맵, Pine, AI Copilot이 있습니다.
  - Bloomberg: EQS, BTST, ASKB가 있습니다.
  - thinkorswim: 알림 5종이 있습니다.
- 국내 증권사의 호가 리플레이, ETF 구성 기반 수급, 사용자 조건 알림 칸은 대부분 **미확인**입니다.
- 수급 주체 합의나 주문 전 내 성적 같은 조합 기능은 이번 조사에서 찾지 못했습니다(미확인).

## 2. 평가와 선택

점수는 효과 E, 차별 D, 구현 비용 cost(1 작음~5 큼), 데이터 확보 A로 매겼고, 식은 `3E + 3D + 2(6−cost) + 2A`입니다. 36개 전체 표와 지도는 HTML §3에 있습니다.

| 순위 | 후보(묶음) | E | D | cost | A | 점수 |
|---|---|---|---|---|---|---|
| 1 | 수급 합의 레이더 (#11) | 5 | 5 | 2 | 5 | 48 |
| 2 | 주문 전 거울 (#19) | 5 | 5 | 2 | 4 | 46 |
| 3 | 고스트 복기 (#28) + 자동 복기 노트 (#26) | 5 | 5 | 3 | 5 | 46 |
| 4 | 단일가 판독기 (#2 장전 + #8 VI 보드 + #25 장마감) | 4 | 5 | 2 | 5 | 45 |
| 5 | 입체 알림 (#10) | 5 | 5 | 4 | 5 | 44 |
| 6 | 복기→규칙 루프 (#29) | 5 | 5 | 3 | 4 | 44 |
| 7 | 장전 작전판 (#1) | 5 | 4 | 3 | 5 | 43 |
| 8 | 호가 진정성 지도 (#12) | 4 | 5 | 3 | 5 | 43 |
| 9 | 상황 검색 (#17) | 5 | 5 | 4 | 4 | 42 |
| 10 | 테마 전염 추적 (#15) | 4 | 5 | 3 | 4 | 41 |

다음 순위로 시초 동시 신호 레이더(39), 갭 시나리오 카드, 시간대 레이아웃 전환, 창구 추적자, 숨은 고래 묶음, 근거 인용형 AI 해설(각 38)이 있습니다.

**점수 순서와 실행 순서가 다른 이유.** 입체 알림(5위)이 ①·⑥·⑩의 출력 통로이고, 사용자 알림이 없다는 것 자체가 경쟁 열위입니다. 그래서 Q1 첫 트랙으로 둡니다.

**설계 원칙.** 아래 세 원칙은 모든 명세에 적용합니다.

1. **표시 vs 지불.** 신호는 공짜로 꾸밀 수 있는 값(호가 잔량)과 돈이 드는 값(체결, 창구 순매수)을 교차합니다. 신호마다 속이기 비용 등급(높음=체결, 중간=창구·흡수된 호가, 낮음=표시 호가)을 보입니다. 1차원 문턱값은 입력으로만 씁니다.
2. **숫자는 자료에서.** 문장은 결정론 템플릿으로 만듭니다. LLM은 Q6 결정 뒤 인용 검사를 붙여 선택 기능으로만 씁니다.
3. **서빙 분리.** 각 기능마다 공용 자료(수집 데몬이 만들고 서버는 읽기, ADR 0043)인지 개인 엔진(내 계좌·내 종목, ADR 0045)인지 먼저 정합니다.

## 3. 상위 10 상세 명세

각 명세 끝의 PR 번호는 §5를 가리킵니다.

### ① 수급 합의 레이더 (B1·B2)

- **문제**: 프로그램·거래원·고래·ETF 창을 따로 열어, 누가 실제로 사는지를 머릿속으로 합칩니다.
- **화면**: 새 창 `consensus`(link `follows`, 최소 300×260)를 만듭니다.
  - 오각 레이더 축: 고래 체결, 프로그램, 외국계 창구, ETF 매집, 체결 압력(OFI).
  - 축별 방향 막대와 근거 한 줄, 속이기 비용 배지를 붙입니다.
  - 최근 30분 × 5주체 띠(1분 칸)를 둡니다.
  - 관심종목에는 다섯 점 열(`watch/columns.ts`)로 들어갑니다.
- **계산**
  - 축별 방향값 v∈[−1,1]은 그 종목 같은 주체의 20관측일 30분 순매수 분포에서 지금 30분 값의 분위를 `2q−1`로 바꾼 값입니다.
  - 합의 점수 S = Σ wᵢvᵢ / Σ wᵢ이고, w는 비용 등급 3·2·1입니다.
  - "엇갈림"은 비용 높음 축 둘 이상이 서로 반대 부호이고 |v|≥0.4일 때입니다.
  - 자료가 없는 축(ETF 미편입 종목, 거래원 상위 5 밖)은 빼고 분모를 줄입니다. 남은 주체 수를 점수 옆에 적습니다.
- **자료**
  - `/api/watch/micro`, `/program-series`, `/foreign-broker-series`, `feed_ofi`, 고래 보드, `/api/etf/accumulation`.
  - 새 TR은 없습니다.
  - ETF는 일 단위라 장중엔 고정입니다(Q5).
- **서빙**: 개인 엔진이 1분 롤링으로 계산하고, `consensus` WS 메시지로 링크 종목만 밀어 줍니다. 관심종목 열은 일괄 GET입니다.
- **성능 목표(추정, 측정 필요)**: 50종목 일괄 p95 120ms, 창 하나 갱신 1분 1회, 메모리 종목당 30×5 칸.
- **빈·오류 상태**
  - 자료 부족 축은 빗금으로 접습니다.
  - 장 시작 전에는 "전 관측일 마감 기준" 배지를 붙입니다.
  - 실시간이 끊기면 마지막 판을 두고 `LiveStatus`로 알립니다.
- **시험**
  - Rust: 분위 계산과 엇갈림 판정 표 시험, 축 누락 분모 시험.
  - web: 레이더 모델 단위 시험, `consensus.spec.ts`(링크 따라가기, 축 클릭 → 근거 창 열림).

### ② 주문 전 거울 (E1·E2)

- **문제**: 주문 직전에 "나는 이런 상황에서 보통 어땠나"를 모릅니다.
- **화면**: 호가주문창 주문 칸 위에 접힌 한 줄이 있고, 가격 칸에 포인터를 올리면 펼쳐집니다.
  - 승률, 건수, 비용 후 평균, 가장 크게 갈린 축, 7축 칩을 보입니다.
  - 표본이 8건 미만이면 결론 없이 축 값만 보입니다(`PATTERN_MIN_TRADES`).
- **계산**
  - 서버 `GET /api/trading/executions/context/live?code=`는 지금 시각의 `EntryContext`와 같은 모양을 돌려줍니다. 기존 `context` 계산을 재사용합니다.
  - 브라우저는 일지 자료로 만든 `PatternIndex`(`journalPatternModel.ts:326`)에서 같은 칸의 내 거래를 찾습니다. 새 통계 모델은 없습니다.
- **정책**: 주문을 막지 않습니다. 버튼 색과 단축키도 그대로 둡니다(Q4).
- **서빙**: 개인 엔진(내 계좌)입니다. 맥락은 종목당 5초 캐시입니다.
- **성능**: 펼침 계산 16ms 이하(브라우저).
- **시험**
  - Rust: live context가 같은 시각 과거 context와 같은 값을 내는지 비교합니다(합성 transport·가짜 시계).
  - web: 거울 모델 단위 시험(유리·불리·표본 부족), `pretrade.spec.ts`(펼침, 복기 모드에서 시각 고정).

### ③ 고스트 복기 + 자동 복기 노트 (F1·F2·F3)

- **문제**: 키움 복기차트는 봉만, 그것도 장 마감 뒤에만 재생합니다. 주문 순간의 대기열·허수·창구는 다시 볼 수 없습니다.
- **화면**
  - 일지 행에서 "고스트 복기"를 누르면 호가 복기가 주문 1분 전부터 재생합니다.
  - 차트에 내 진입·청산 유령, 사다리에 내 주문 가격 점선과 "앞 N억 추정" 배지를 그립니다.
  - 하단 타임라인에 내 주문·체결, 허수 취소, 아이스버그, 고래, VI를 놓습니다.
  - 체결 사후 분석 카드를 붙입니다.
  - 마감 뒤에는 그날 체결마다 카드를 모은 자동 복기 노트를 일지에 붙입니다(메모는 사람이 씁니다).
- **계산**
  - 대기열 앞 잔량은 주문 접수 시각 직전 사다리에서 같은 가격 잔량을 봅니다. 그 뒤 같은 가격 체결량을 빼서 추정합니다.
  - 증권사 내부 순서와 다를 수 있어 "추정" 배지를 답니다(Q7).
  - 수집 끊김 구간은 빗금으로 칠하고 판단하지 않습니다.
- **서빙**: 수집 저장소는 공용 자료입니다. 내 주문 겹침은 브라우저가 합니다.
- **성능**: 체결당 DuckDB 한 번, 200ms 이하(추정). 구간 파일은 기존 그대로 씁니다.
- **시험**
  - Rust: 합성 구간 파일로 대기열 추정 표 시험, 끊김 구간 거르기.
  - web: 타임라인 모델, `ghost.spec.ts`(일지 → 복기 진입, 실시간 복귀 Esc).

### ④ 단일가 판독기 (D1·D2)

- **문제**: 예상체결가가 허수로 흔들려도 진위를 가릴 근거가 없습니다. 장마감과 NXT 애프터는 근거가 더 적습니다.
- **화면**: 장전 창 머리에 장전·VI·장마감 모드를 둡니다. 시각에 따라 저절로 넘어가고, 사용자가 고르면 고정합니다(창 상태에 저장).
  - 장전·장마감: 과거 분포 띠 위에 오늘 경로를 그리고, 08:58(또는 15:28) 뒤 허수 취소를 ✕로 찍습니다. 신뢰도 막대와 과거 비슷한 흔들림 통계를 붙입니다.
  - VI 보드: 발동 종목, 남은 시간, 후반 60초 예상가, 함정 경고, 해제 뒤 1분 방향 과거 비율(n≥8)을 보입니다.
- **계산**: 신뢰도는 2축입니다.
  - (a) 마지막 2분 예상체결량 중 취소 비율.
  - (b) 그 물량을 낸 쪽의 같은 구간 실제 체결·창구 순매수 방향.
  - (a)가 높고 (b)가 반대면 "낮음"입니다.
- **서빙**: 장전 비교는 서버에 이미 있습니다. 장마감 비교 창과 마지막 구간 취소 집계를 더합니다. VI 보드는 `VI:ALL` 구독을 거르기만 합니다.
- **시험**
  - Rust: 가짜 시계로 08:57~09:00 경계, 15:20~15:40(KRX→NXT) 이음매, 단일가 호가 판정 시험.
  - web: `premarket*.spec.ts`(모드 자동 전환, 고정 유지, VI 행 → 링크 전송).

### ⑤ 입체 알림 (A1·A2·A3)

- **문제**: 사용자 알림이 없습니다(G1). 경쟁 앱 알림도 가격·지표 한 줄이라, 표시 호가만으로 속일 수 있습니다.
- **규칙 모델**
  - `AlertRule { id, symbols | watchGroup, all: [Cond], none: [Cond], window: Duration, delivery, mode: live | dry }`.
  - `Cond`는 스크리너 `Condition`을 재사용하고 미시 조건을 더합니다: `whale_net(window, ≥won)`, `fresh_wall(side, hold≥s, absorbed≥won)`, `spoof_cancel(side, ratio≥)`, `program_net(window)`, `foreign_broker_net(window)`.
  - 가격·드로잉 조건은 체결로, 지표 조건은 확정 봉으로 판단합니다(ADR 0005). 같은 (알림, 봉 시작, 출처)로 두 번 울리지 않고, 소급하지 않습니다.
  - 속이기 비용 등급은 조건마다 고정 표에서 오고, 규칙 전체는 가장 비싼 필수 조건과 그 금액 문턱으로 문장을 만듭니다.
- **화면**
  - 새 창 `alerts`(목록·편집·기록), 드로잉 우클릭 "알림 걸기", 지표 범례에서 알림 걸기.
  - 울리면 근거 세 줄이 담긴 토스트와 함께 "그 순간 복기" 버튼을 보입니다.
  - 기록 표에 봉 출처를 적습니다.
- **전달**: 앱 토스트, 소리, 브라우저 알림입니다. 권한 흐름은 `entryAlert.ts`와 같습니다. 텔레그램은 Q3입니다.
- **서빙**: 1단계는 개인 엔진·호스팅 엔진입니다. 앱이나 탭이 열려 있을 때만 판단합니다. 상시 실행은 Q2입니다.
- **자체 데이터 모드**(kiwoom-outage 세션과 연결): 실시간이 아니면 판단을 멈추고 "실시간 아님"을 표시합니다. 회복해도 소급하지 않습니다.
- **성능**: 종목별 규칙 색인, 체결 수신 → 토스트 p99 300ms(추정). 규칙 상한은 계정당 200개입니다(Q 결정 전 기본값).
- **시험**
  - Rust: 규칙 평가 표 시험(AND·NOT·시간 창 경계), 중복 방지 키, 불완전 봉 대기, 재시작 뒤 무소급. 모두 가짜 시계와 합성 스트림으로 합니다.
  - web: 편집기 모델, `alerts.spec.ts`(만들기 → 합성 체결 주입 → 토스트 → 복기 열림).

### ⑥ 복기 → 규칙 → 검증 → 알림 루프 (G1·G2)

- **문제**: 일지에서 배운 것이 규칙으로 이어지지 않습니다.
- **흐름**
  1. 일지 교차표(`journalPatternModel.ts:434`)의 칸을 누르면 "전략 만들기"가 나옵니다.
  2. 그 칸을 전략 코드로 바꿉니다. `fromScreen.ts`와 같은 방식이고, 컴파일 검사를 거칩니다.
  3. 백테스트 판정 6신호로 검증합니다.
  4. 통과나 보류면 "모의 알림 2주"로 배포합니다.
  5. 모의 성적이 판정 구간 성적의 60% 이상이면 실제 알림으로 켭니다.
- **언어 확장(G6)**: 분봉 계열 두 개를 더합니다.
  - `bid_wall_dist()`·`ask_wall_dist()`: 분 호가 셀의 가장 가까운 벽까지 거리 %.
  - `program_net_m(n)`: 최근 n분 프로그램 순매수.
  - 수집 시작일 뒤에만 있어 "범위" 배지가 붙습니다. 브라우저 WASM 분봉 백테스트 한도(1년·20종목)를 그대로 씁니다.
- **시험**: 칸 → 코드 변환 표 시험, 새 계열 미래참조 검사, `journal-rule.spec.ts`(칸 → 판정 → 모의 알림 생성).

### ⑦ 장전 작전판 (I1·I2·I3)

- **문제**: 밤사이 바뀐 것을 종목마다 창 여러 개로 확인합니다.
- **화면**: 새 페이지 `/brief`입니다.
  - 내 관심·보유 종목 중 변화가 있는 카드만, 변화 크기 순으로 보입니다.
  - 칩 종류: 판정 변화, ETF 신규 편입·비중 변화, 외국계 창구 연속, 전날 고래 순매수, 프로그램 연속, VI 횟수, 공시(뉴스 세션 연결).
  - 오른쪽에 시장 카드(지수선물 수급, RRG 이동, 20일선 위 비율)를 둡니다.
  - 08:30부터 카드에 예상체결 미니 띠(④와 같은 계산)가 붙습니다.
  - 휴장일에는 다음 관측일 안내를 보입니다.
- **계산**: 수집 데몬이 07:30에 전 종목 "밤사이 변화" 공용 자료를 만듭니다. 칩마다 그 종목 1년 분포에서의 분위로 크기를 잽니다. 개인 엔진은 내 종목만 거릅니다.
- **서빙**: 공용 자료 + 개인 거르기입니다. 서버는 읽기만 합니다(ADR 0043). 키 배정표에 일 `morning_board`를 더합니다.
- **시험**: 수집기 합성 입력 → 칩 생성 표 시험, 휴장일 달력, `brief.spec.ts`(07:52/08:51/휴장 가짜 시계).

### ⑧ 호가 진정성 지도 (C1·C2)

- **문제**: 벽이 진짜인지 모릅니다. Bookmap도 표시 물량만 그립니다.
- **화면**: 새 차트 보조지표 `bookTruth`입니다. 새 호가 벽 띠와 같은 자리에 색을 입힙니다.
  - 진짜(흡수): 실선. 허수 의심(닿기 전 취소): 빗금. 시험 안 됨: 외곽선. 아이스버그(표시보다 많이 흡수): 숨은 벽.
  - 벽 표와 말풍선에 상위 체결 창구를 보입니다.
- **계산**
  - 벽마다 표시 물량 D, 닿은 뒤 체결로 흡수된 물량 X, 닿기 전 취소 물량 K, 유지 시간 T를 셉니다.
  - X/D ≥ 0.5이면 진짜, K/D ≥ 0.7이면서 가격 접근 0.2% 안에서 취소되면 허수 의심, X > D면 숨은 벽입니다.
  - 단일가 동안은 멈춥니다.
- **서빙**: 장중은 기존 `feed_fresh_wall`·`feed_micro`를 합칩니다. 닫힌 날은 수집 Parquet을 W로 다시 계산하고 일 캐시에 둡니다.
- **성능**: 닫힌 날 한 종목 400ms 이하(추정). 화면 갱신은 1분 단위입니다.
- **시험**: 합성 호가 열로 판정 표 시험(벽 생성·접근·취소·흡수·아이스버그), `book-truth.spec.ts`(지표 추가, 복기에서 다시 계산 배지, 단일가 흐림).

### ⑨ 상황 검색 (H1·H2·H3)

- **문제**: 유사 차트는 모양만 찾고, 그 뒤 결과 분포가 없습니다(키움 [1519], 미래에셋 [0550]).
- **화면**: 유사 패턴 창에 "모양|상황" 전환을 둡니다.
  - 상황 칩: 20일선 위, 신고가 거리, 프로그램 5일, 고래, 호가 위치, 장세.
  - 이후 20봉 수익 부채꼴(P10~P90), 상승 비율, 중앙값, 하위 10%, 사례 수를 먼저 보이고, 그 아래 사례 목록을 둡니다.
  - 표본이 30 미만이면 부채꼴을 숨기고, "칩을 끄면 몇 건" 안내를 보입니다.
- **계산**
  - 후보 생성은 지금 DTW 엔진 그대로입니다. 상황 칩은 후보 필터로만 씁니다(점수 체계 불변).
  - 종목당 3건으로 자릅니다.
  - 장중 맥락이 없는 날짜는 "모양만" 배지를 답니다(Q11).
- **성능**: 기존 한도(동시 4, 5초) 안입니다. 필터는 후보를 줄이는 쪽입니다.
- **시험**: 필터 조합 표 시험, 이후 수익 계산(상장폐지·거래정지 끝 처리), `similar-situation.spec.ts`.

### ⑩ 테마 전염 추적 (J1·J2)

- **문제**: 히트맵은 같은 시각의 색이라 순서가 안 보입니다.
- **화면**: 테마 확대 옆 "전염" 보기입니다.
  - 대장 t0에 맞춘 등락 선, 종목별 지연(분), 따라옴(대장 대비 %), 상태(대장·따라옴·아직·되밀림)를 보입니다.
  - 과거 비율 문장은 사례 8건부터 보입니다.
- **계산**
  - 대장은 그날 테마 안에서 문턱(테마 등락 분포 상위)을 가장 먼저 넘은 종목입니다. 사용자가 고정할 수도 있습니다.
  - 지연은 분봉에서 대장 움직임의 절반에 처음 닿은 시각의 차이입니다.
  - 전염 실패는 대장이 고점 대비 −2% 되밀렸을 때입니다.
- **서빙**: `heatmap_flow`를 넓힙니다. 분봉은 공용 자료라 테마당 1분 캐시를 둡니다.
- **시험**: 합성 분봉으로 지연·실패 판정, `heatmap-contagion.spec.ts`.

## 4. 6개월 로드맵

| 기간 | 주제 | 목표(완료 기준) |
|---|---|---|
| 12월 | Q1 이음매 + 알림 엔진 코어 + 단일가 서버 | S1 머지, A1 머지(가격·지표·드로잉 알림이 개인 엔진에서 울림), D1 |
| 1월 | 판단을 입체로 (본편) | A2·A3(입체 알림 공개), B1·B2 합의 레이더, C1, E1, D2 |
| 2월 | 판단을 입체로 (마무리) | C2 진정성 지도, E2 주문 전 거울. Q1 회고와 성능 측정 보고 |
| 3월 | Q2 이음매 + 복기 코어 | S2, F1·F2 고스트 복기, H1, J1 |
| 4월 | 내 매매가 나를 가르친다 (본편) | F3 자동 복기 노트, G1 루프, H2·H3 상황 검색, J2 테마 전염, I1 |
| 5월 | 마무리 | G2(모의 알림 배포, 입체 알림에 의존), I2·I3 장전 작전판. 전체 e2e와 배포 |

## 5. PR 분할

| PR | 제목 | 범위 | 검사 |
|---|---|---|---|
| S1 | Q1 이음매 | 창 `alerts`·`consensus` 등록(`api.rs` WindowContent, `setup_documents.rs`, `userdata.rs`, `layout.ts`, `kinds.ts`, `contents.tsx`, generated 3개). 장전 창 `mode` 필드. `OrderWindow.tsx`에 `<PreTradeMirror/>` 자리 한 줄. 서버 `user_alerts`·`consensus`·`book_truth` 빈 `routes()`와 `lib.rs`·`http.rs` 등록. `crates/domain/src/lib.rs` 모듈 선언과 빈 파일. WS `alert_fired`·`consensus` 변형. GLOSSARY 5용어(입체 알림, 수급 합의, 속이기 비용, 호가 진정성, 주문 전 거울). ADR 2건(알림 실행 위치, 표시·지불 교차 원칙). 새 창은 기능 폴더의 `ready.ts`가 `false`라 팔레트에 숨김 | clippy, test, web, contract 시험 |
| A1 | 알림 엔진 코어 | 가격·지표·드로잉 규칙 저장(사용자 SQLite·셋업 문서), 평가기, 중복 방지, 불완전 봉 대기, 무소급, REST CRUD | clippy, test |
| A2 | 미시 조건·시간 창 | whale·fresh_wall·spoof·program·foreign_broker 조건, all/none/window, 속이기 비용 표 | clippy, test |
| A3 | 알림 창 | `features/alerts/**`, 토스트·소리·브라우저 알림, 드로잉 우클릭 진입, 기록 표, `ready=true` | web, e2e:alerts |
| B1 | 합의 벡터 서버 | 분 롤링, 분위 정규화, 엇갈림, watch 일괄 | clippy, test |
| B2 | 합의 창·열 | `features/consensus/**`, 관심종목 다섯 점 열, `ready=true` | web, e2e:consensus |
| C1 | 진정성 서버 | 벽 단위 D·X·K·T, 닫힌 날 Parquet 다시 계산, 일 캐시 | clippy, test |
| C2 | bookTruth 보조지표 | `chart/indicators/**`, `chart/quotes/bookTruth*.ts`, 설정, 명령 입력 | web, e2e:book-truth |
| D1 | 장마감·VI 서버 | 15:20~15:40 비교, 마지막 2분 취소 집계, VI 해제 뒤 방향 통계 | clippy, test |
| D2 | 판독기 모드 | 장전 창 3모드, VI 보드, 신뢰도 막대 | web, e2e:premarket |
| E1 | live context | `trading/live_context.rs`, `GET /api/trading/executions/context/live` | clippy, test |
| E2 | 거울 띠 | `features/pretrade/**`, 일지 색인 재사용 | web, e2e:pretrade |
| S2 | Q2 이음매 | `/brief` 등록(`pages.ts`, `PageStage.tsx`, `main.tsx`), 서버 `morning_board` 빈 routes, GLOSSARY 4용어, ADR 1건(장전 작전판 공용 자료) | clippy, test, web |
| F1 | 고스트 서버 | 대기열 앞 잔량 추정, 내 주문 겹침 자료 | clippy, test |
| F2 | 고스트 레이어 | `replay-core/**`, `book-replay/**`, 타임라인 | web, e2e:ghost |
| F3 | 자동 복기 노트 | `journal-page/**` 노트·링크 | web |
| G1 | 일지 → 전략 + 분봉 계열 | `crates/script/**`, `crates/backtest/**`, `journal-page/**`, `backtest-page/fromJournal.ts`, `docs/strategy-python.md` | clippy, test, web |
| G2 | 판정 → 모의 알림 | `backtest-page/**` 배포 버튼. 알림 API 사용(Q1 alerts 뒤) | web, e2e:journal-rule |
| H1 | pattern 맥락 필터 | `crates/pattern/**` 필터, 이후 수익 | clippy, test |
| H2 | pattern_run 확장 | 응답에 분포, `docs/pattern-api.md` | clippy, test |
| H3 | 상황 모드 | `features/similar/**` 부채꼴, 칩 | web, e2e:similar-situation |
| I1 | 수집기 morning_board | `crates/collector/**` 일 추가, 키 배정표, `docs/collector-shared-data.md` | clippy, test |
| I2 | 서버 읽기 | `crates/server/src/morning_board/**` | clippy, test |
| I3 | /brief 페이지 | `features/brief/**` | web, e2e:brief |
| J1 | 전염 서버 | `heatmap_flow/**` 지연·실패 | clippy, test |
| J2 | 전염 보기 | `heatmap-page/**` | web, e2e:heatmap-contagion |

## 6. 트랙 분할과 선언

### 6.1 Q1

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
|---|---|---|---|---|
| seam-q1(별도 작업 `vision-seam-q1`) | S1 | 없음 | `crates/server/src/{api,http,lib,setup_documents,userdata}.rs`, `crates/server/src/{user_alerts,consensus,book_truth}/mod.rs`, `crates/domain/src/lib.rs`, `web/src/stores/layout.ts`, `web/src/layout/kinds.ts`, `web/src/features/workspace/contents.tsx`, `web/src/features/order/OrderWindow.tsx`, `web/src/api/generated/{WindowContent,LayoutWindow,ServerMessage}.ts`, `GLOSSARY.md`, `docs/adr/**`, `crates/server/tests/integration/contract.rs` | 순차(먼저 머지) |
| alerts | A1 → A2 → A3 | seam-q1 | `crates/server/src/user_alerts/**`, `crates/domain/src/alert_rule.rs`, `web/src/features/alerts/**`, `web/src/features/drawings/**`, `web/src/api/alerts.ts`, `web/src/api/generated/Alert*.ts`, `web/e2e/alerts*.spec.ts`, `docs/alerts-api.md` | 병렬 |
| consensus | B1 → B2 | seam-q1 | `crates/server/src/consensus/**`, `crates/domain/src/consensus.rs`, `crates/server/src/micro_series/**`, `web/src/features/consensus/**`, `web/src/features/watch/columns*.ts`, `web/src/api/consensus.ts`, `web/src/api/generated/Consensus*.ts`, `web/e2e/consensus*.spec.ts` | 병렬 |
| truth | C1 → C2 | seam-q1 | `crates/server/src/book_truth/**`, `crates/domain/src/book_truth.rs`, `web/src/chart/indicators/**`, `web/src/chart/quotes/bookTruth*.ts`, `web/src/chart/settings.ts`, `web/src/features/indicator-command/parseInput.ts`, `web/src/api/bookTruth.ts`, `web/src/api/generated/BookTruth*.ts`, `web/e2e/book-truth.spec.ts` | 병렬 |
| auction | D1 → D2 | seam-q1(mode 필드) | `crates/server/src/premarket/**`, `crates/server/src/expected_history/**`, `web/src/features/premarket/**`, `web/src/features/expected-history/**`, `web/src/api/premarket.ts`, `web/e2e/premarket*.spec.ts` | 병렬 |
| mirror | E1 → E2 | seam-q1(OrderWindow 자리) | `crates/server/src/trading/{mod,routes,live_context}.rs`, `web/src/features/pretrade/**`, `web/src/api/pretrade.ts`, `web/e2e/pretrade*.spec.ts` | 병렬 |

**겹침 점검**

- 다섯 기능 트랙 사이에 겹치는 파일은 없습니다.
- `policy.toml [hot]` 파일(`layout.ts`, `OrderWindow.tsx`, `ChartController.ts`, `api.rs`, `http.rs`, `app.rs`, `lib.rs`, `GLOSSARY.md`, `design-system.md`, `tokens.css`)은 이음매만 건드립니다. `ChartController.ts`는 아무도 건드리지 않습니다. 새 보조지표는 `chart/indicators/**`만 고칩니다(freshWall 도입 커밋 `95c1f1b7`의 변경 파일로 확인).
- 이음매가 만든 빈 `mod.rs`는 기능 트랙이 이어 채웁니다. 머지 순서는 `--land-after`로 고정하고, 겹침은 `--accept-overlap`로 수용합니다.

```sh
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task vision-seam-q1 --series-total 1 \
  --touch 'crates/server/src/api.rs' --touch 'crates/server/src/http.rs' --touch 'crates/server/src/lib.rs' \
  --touch 'crates/server/src/setup_documents.rs' --touch 'crates/server/src/userdata.rs' \
  --touch 'crates/server/src/user_alerts/mod.rs' --touch 'crates/server/src/consensus/mod.rs' --touch 'crates/server/src/book_truth/mod.rs' \
  --touch 'crates/domain/src/lib.rs' --touch 'web/src/stores/layout.ts' --touch 'web/src/layout/kinds.ts' \
  --touch 'web/src/features/workspace/contents.tsx' --touch 'web/src/features/order/OrderWindow.tsx' \
  --touch 'web/src/api/generated/WindowContent.ts' --touch 'web/src/api/generated/LayoutWindow.ts' --touch 'web/src/api/generated/ServerMessage.ts' \
  --touch 'GLOSSARY.md' --touch 'docs/adr/**' --touch 'crates/server/tests/integration/contract.rs'

python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task vision-features-opus --land-after vision-seam-q1 \
  --accept-overlap 'vision-seam-q1=이음매가 만든 빈 mod.rs를 기능 트랙이 이어 채움(머지 순서 고정)' \
  --track alerts:3 --track consensus:2 --track truth:2 --track auction:2 --track mirror:2 \
  --track-touch 'alerts=crates/server/src/user_alerts/**' --track-touch 'alerts=crates/domain/src/alert_rule.rs' \
  --track-touch 'alerts=web/src/features/alerts/**' --track-touch 'alerts=web/src/features/drawings/**' \
  --track-touch 'alerts=web/src/api/alerts.ts' --track-touch 'alerts=web/src/api/generated/Alert*.ts' \
  --track-touch 'alerts=web/e2e/alerts*.spec.ts' --track-touch 'alerts=docs/alerts-api.md' \
  --track-touch 'consensus=crates/server/src/consensus/**' --track-touch 'consensus=crates/domain/src/consensus.rs' \
  --track-touch 'consensus=crates/server/src/micro_series/**' --track-touch 'consensus=web/src/features/consensus/**' \
  --track-touch 'consensus=web/src/features/watch/columns*.ts' --track-touch 'consensus=web/src/api/consensus.ts' \
  --track-touch 'consensus=web/src/api/generated/Consensus*.ts' --track-touch 'consensus=web/e2e/consensus*.spec.ts' \
  --track-touch 'truth=crates/server/src/book_truth/**' --track-touch 'truth=crates/domain/src/book_truth.rs' \
  --track-touch 'truth=web/src/chart/indicators/**' --track-touch 'truth=web/src/chart/quotes/bookTruth*.ts' \
  --track-touch 'truth=web/src/chart/settings.ts' --track-touch 'truth=web/src/features/indicator-command/parseInput.ts' \
  --track-touch 'truth=web/src/api/bookTruth.ts' --track-touch 'truth=web/src/api/generated/BookTruth*.ts' \
  --track-touch 'truth=web/e2e/book-truth.spec.ts' \
  --track-touch 'auction=crates/server/src/premarket/**' --track-touch 'auction=crates/server/src/expected_history/**' \
  --track-touch 'auction=web/src/features/premarket/**' --track-touch 'auction=web/src/features/expected-history/**' \
  --track-touch 'auction=web/src/api/premarket.ts' --track-touch 'auction=web/e2e/premarket*.spec.ts' \
  --track-touch 'mirror=crates/server/src/trading/mod.rs' --track-touch 'mirror=crates/server/src/trading/routes.rs' \
  --track-touch 'mirror=crates/server/src/trading/live_context.rs' --track-touch 'mirror=web/src/features/pretrade/**' \
  --track-touch 'mirror=web/src/api/pretrade.ts' --track-touch 'mirror=web/e2e/pretrade*.spec.ts'
```

### 6.2 Q2

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
|---|---|---|---|---|
| seam-q2(별도 작업 `vision-seam-q2`) | S2 | `vision-features-opus`(Q1) 머지 뒤 | `web/src/features/page-rail/{pages.ts,PageStage.tsx}`, `web/src/main.tsx`, `crates/server/src/{http,lib}.rs`, `crates/server/src/morning_board/mod.rs`, `GLOSSARY.md`, `docs/adr/**` | 순차(먼저 머지) |
| journal | F1 → F2 → F3 → G1 → G2 | seam-q2. G2는 Q1 alerts | `crates/server/src/book_replay/**`, `crates/script/**`, `crates/script-wasm/**`, `crates/backtest/**`, `web/src/features/{replay-core,book-replay,tick-replay,journal-page,backtest-page}/**`, `web/src/api/bookReplay.ts`, `web/e2e/{ghost,journal-rule}*.spec.ts`, `docs/strategy-python.md` | 병렬 |
| situation | H1 → H2 → H3 | seam-q2 | `crates/pattern/**`, `crates/server/src/pattern_run/**`, `web/src/features/similar/**`, `web/src/api/similarPatterns.ts`, `web/e2e/similar-situation.spec.ts`, `docs/pattern-api.md` | 병렬 |
| morning | I1 → I2 → I3 | seam-q2 | `crates/collector/**`, `crates/server/src/morning_board/**`, `web/src/features/brief/**`, `web/src/api/brief.ts`, `web/e2e/brief.spec.ts`, `docs/collector-shared-data.md` | 병렬 |
| contagion | J1 → J2 | seam-q2 | `crates/server/src/heatmap_flow/**`, `web/src/features/heatmap-page/**`, `web/src/api/heatmapFlow.ts`, `web/e2e/heatmap-contagion.spec.ts`, `docs/heatmap-flow-api.md` | 병렬 |

Q2의 bolt 작업 ID는 Q1과 겹치지 않게 `vision-q2`로 제안합니다. Q1 승인과 별개로 Q2 시작 때 다시 선언합니다.

```sh
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task vision-seam-q2 --series-total 1 --land-after vision-features-opus \
  --touch 'web/src/features/page-rail/pages.ts' --touch 'web/src/features/page-rail/PageStage.tsx' --touch 'web/src/main.tsx' \
  --touch 'crates/server/src/http.rs' --touch 'crates/server/src/lib.rs' --touch 'crates/server/src/morning_board/mod.rs' \
  --touch 'GLOSSARY.md' --touch 'docs/adr/**'

python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task vision-q2 --land-after vision-seam-q2 \
  --accept-overlap 'vision-seam-q2=이음매가 만든 빈 morning_board/mod.rs를 morning 트랙이 이어 채움' \
  --track journal:5 --track situation:3 --track morning:3 --track contagion:2 \
  --track-touch 'journal=crates/server/src/book_replay/**' --track-touch 'journal=crates/script/**' \
  --track-touch 'journal=crates/script-wasm/**' --track-touch 'journal=crates/backtest/**' \
  --track-touch 'journal=web/src/features/replay-core/**' --track-touch 'journal=web/src/features/book-replay/**' \
  --track-touch 'journal=web/src/features/tick-replay/**' --track-touch 'journal=web/src/features/journal-page/**' \
  --track-touch 'journal=web/src/features/backtest-page/**' --track-touch 'journal=web/src/api/bookReplay.ts' \
  --track-touch 'journal=web/e2e/ghost*.spec.ts' --track-touch 'journal=web/e2e/journal-rule*.spec.ts' \
  --track-touch 'journal=docs/strategy-python.md' \
  --track-touch 'situation=crates/pattern/**' --track-touch 'situation=crates/server/src/pattern_run/**' \
  --track-touch 'situation=web/src/features/similar/**' --track-touch 'situation=web/src/api/similarPatterns.ts' \
  --track-touch 'situation=web/e2e/similar-situation.spec.ts' --track-touch 'situation=docs/pattern-api.md' \
  --track-touch 'morning=crates/collector/**' --track-touch 'morning=crates/server/src/morning_board/**' \
  --track-touch 'morning=web/src/features/brief/**' --track-touch 'morning=web/src/api/brief.ts' \
  --track-touch 'morning=web/e2e/brief.spec.ts' --track-touch 'morning=docs/collector-shared-data.md' \
  --track-touch 'contagion=crates/server/src/heatmap_flow/**' --track-touch 'contagion=web/src/features/heatmap-page/**' \
  --track-touch 'contagion=web/src/api/heatmapFlow.ts' --track-touch 'contagion=web/e2e/heatmap-contagion.spec.ts' \
  --track-touch 'contagion=docs/heatmap-flow-api.md'
```

## 7. 시험 계획

- **Rust**(`docs/development-builds.md`를 따름): 각 서버 PR은 판정 표 시험과 경계 시험을 넣습니다.
  - 키움은 주입한 합성 transport·세션으로만 시험하고(AGENTS.md), 시간은 가짜 시계로 정합니다.
  - 수집 저장소 시험은 합성 Parquet·구간 파일을 작업 폴더 안에 만듭니다.
  - `clippy`·`test`를 보고에 적습니다.
- **web**: 모델은 단위 시험으로 봅니다. 각 기능 PR은 `docs/web-checks.md`의 기준대로 관련 e2e spec만 돌립니다.
  - spec: alerts, consensus, book-truth, premarket, pretrade, ghost, journal-rule, similar-situation, brief, heatmap-contagion.
  - e2e는 애플리케이션 응답을 쓰고(ADR 0016), 시각은 가짜 시계로 고정합니다.
  - 전체 e2e는 배포 전 수동으로 돌립니다.
- **성능**: 위 목표 숫자는 추정입니다. 각 서버 PR이 고정 합성 자료로 처리 시간을 재는 시험을 넣고, 결과를 PR 본문에 적습니다. 부하 재현은 지연 주입과 가짜 시계로만 합니다(`docs/e2e-tests.md`). 무한 루프나 같은 시험 여러 벌 돌리기는 하지 않습니다.
- **디자인**: 새 창·페이지는 `docs/design-system.md` 부품만 씁니다. 창 폭 단계(W0~W3)에서 가로 넘침 0건을 정적 시험(`findWindowStepViolations`)으로 확인합니다. 최종 시각은 design-language-opus 결과에 맞춥니다.

## 8. 위험과 범위 밖

- **분포 기준의 표본 길이.** 수집 자료(고래, 미시 이벤트, 분 호가)는 수집 시작일 뒤에만 있습니다. 합의 레이더의 20관측일 분포, 상황 검색의 장중 칩, 루프의 분봉 계열은 초기 표본이 짧습니다. 모든 화면에 표본 수를 같이 보이고, 문턱 미만이면 결론을 내지 않습니다.
- **ETF PDF 원천은 비공식 웹 경로입니다**(ADR 0035-etf). 끊기면 합의 레이더는 ETF 축을 접습니다.
- **추정치 표시.** 대기열 앞 잔량, 창구 이동, 숨은 벽은 추정입니다. "추정" 배지를 달고, 확정처럼 쓰는 문장을 만들지 않습니다.
- **범위 밖**: 자동 주문(조건부 시나리오 주문 #36, `auto_orders_unwired`), 전략 공유 커뮤니티(#33), LLM 해설(#34, Q6 뒤), 키움 장애·KIS 원천·뉴스 원천 설계(별도 세션).

## 9. 다른 세션 연결 지점

- **kiwoom-outage-resilience-opus**: 자체 데이터 모드에서 입체 알림은 "실시간 아님"으로 멈추고 소급하지 않습니다. 합의 레이더·진정성 지도는 수집 자료로 그리고 받은 시각을 배지로 보입니다. 고스트 복기·상황 검색은 수집 저장소만 읽습니다.
- **kis-secondary-feed-opus**: 장전 작전판 지수선물 수급과 합의 레이더 선물 축(Q5 대안)은 한투 보조 원천에 기댑니다. 미연결이면 조용히 접습니다.
- **realtime-news-opus**: 장전 작전판 공시 칩과 고스트 복기 타임라인의 뉴스 표시는 그 세션의 종목 매핑 API를 읽기만 합니다. 입체 알림 "사건" 조건은 Q2 뒤 후속입니다.
- **design-language-opus**: 새 창 2종과 `/brief`의 최종 시각을 받습니다.

## 10. 사용자 결정 질문

- **Q1** 상위 10과 두 분기 주제·순서를 승인하나요?
- **Q2** 입체 알림 실행 위치는 (a) 개인·호스팅 엔진만(열려 있을 때, 권장 1단계)과 (b) 게이트웨이 셀 상시(ADR 0065 임대 확장, 별도 설계) 중 어느 쪽인가요?
- **Q3** 알림 전달은 앱·소리·브라우저 알림으로 시작하나요? 사용자 텔레그램(본인 봇 토큰)을 Q1에 넣을까요?
- **Q4** 주문 전 거울을 기본 켬으로 할까요? "불리"여도 막지 않고 보이기만 하는 것(권장)이 맞나요?
- **Q5** 합의 레이더 다섯 주체를 고래·프로그램·외국계 창구·ETF 매집·체결 압력으로 할까요? ETF 대신 지수선물(한투)을 넣을까요?
- **Q6** LLM 문장을 쓸까요? 권장은 Q1~Q2는 결정론 템플릿만 쓰고, LLM은 인용 검사를 붙여 Q2 뒤 선택 기능으로 두는 것입니다(ADR 0077 원장).
- **Q7** 고스트 복기의 대기열 앞 잔량을 "추정" 배지로 보일까요?
- **Q8** 새 창 2종(`alerts`, `consensus`)과 새 페이지 1개(`/brief`) 추가에 동의하나요?
- **Q9** 장전 작전판을 새 페이지 `/brief`(권장)에 둘까요, 시장 종합 페이지의 섹션으로 둘까요?
- **Q10** Q1 기능 5트랙을 동시에 돌릴까요, 3트랙(alerts·consensus·auction)부터 돌릴까요?
- **Q11** 상황 검색에서 장중 맥락이 없는 날짜를 "모양만" 배지로 섞을까요, 뺄까요?

## 11. 출처(경쟁 앱, 2026-12-05 조사)

- 키움 영웅문4 도움말: [0605 복기차트](https://download.kiwoom.com/hero4_help_new/0605.htm), [0606 자동일지차트](https://download.kiwoom.com/hero4_help_new/0606.htm), [1519 봉패턴분석](https://download.kiwoom.com/hero4_help_new/1519.htm), [0128 거래원입체분석](https://download.kiwoom.com/hero4_help_new/0128.htm), [대량체결 색인](https://download.kiwoom.com/hero4_help_new/whgdata/whlstt16.htm), [길라잡이(0210 시장지도)](https://download.kiwoom.com/hero4_help_new/intro/i100-1.htm)
- 키움 AI 검색 보도: <https://www.ddaily.co.kr/page/view/2026090809395785094>
- 미래에셋: [카이로스 0550 유사패턴종목검색](https://securities.miraeasset.com/kairos/0550.htm), [MAPS 개편](https://www.mt.co.kr/stock/2026/10/01/2026100109153897204)
- 한투: [eFriend Smart 앱 소개](https://apps.apple.com/kr/app/한국투자증권-efiend-smart/id1166032655), [AI 시황](https://core.asiae.co.kr/article/2026052109220480313)
- 토스: [AI 시그널·시장 탭](https://core.asiae.co.kr/article/2026101409292455419), [오픈API·대화 주문](https://core.asiae.co.kr/article/2026081310375054345), [PC 4차트](https://core.asiae.co.kr/article/2026060409263696047)
- 삼성: [글로벌톡·투자대가레시피](https://www.smarttoday.co.kr/ko-kr/articles/112205)
- NH: [나무Max](https://news.mtn.co.kr/article/2026112411015060047)
- TradingView: [히트맵](https://www.tradingview.com/support/solutions/43000766446), [바 리플레이](https://kr.tradingview.com/support/solutions/43000712747/), [AI Copilot](https://www.fxstreet.com/press-releases/tradingview-launches-ai-copilot-an-ai-assistant-that-works-directly-on-your-charts-202610201208)
- Bloomberg: [ASKB](https://professional.bloomberg.com/products/bloomberg-terminal/ai/askb/), [BTST](https://www.bloomberg.com/professional/?p=133339), [EQS(HBS)](https://www.library.hbs.edu/services/help-center/bloomberg-screening-for-equities-securities)
- thinkorswim: [알림 5종](https://www.schwab.com/learn/story/5-types-alerts-on-thinkorswim-platform), [Active Trader](https://toslc.thinkorswim.com/center/howToTos/thinkManual/Trade/Active-Trader)
- Robinhood: [Cortex](https://robinhood.com/us/en/support/articles/cortex/)
- IBKR: [Ask IBKR](https://www.interactivebrokers.com/campus/traders-insight/securities/technical-analysis/ibkr-toolbox-using-ask-ibkr-in-desktop/)
- Bookmap: [기능](https://bookmap.com/features), [아이스버그 추적](https://bookmap.com/wiki/Iceberg_Orders_Tracker)
