# 누구나 가입 준비 + api 저장소 SQLite 전환 — 설계 제안

작업 public-open-sqlite · 2026-12-07 · 설계(구현 없음). 사용자 확인 2026-12-07 반영판. 전제: 직결 #1532(bolt/direct-feed-policy-opus)가 Postgres 위에서 먼저 머지된 뒤 착수한다. 아래 코드 인용은 그 브랜치 기준이다.

## 결정 기록(2026-12-07 사용자 확인)

| Q | 결정 |
|---|---|
| Q1 | PgStore를 지울 때 MemoryStore도 지운다 |
| Q2 | 내구성 2등급: 주문·감사·AI·금고·문서·가입은 커밋마다 fsync, 박동·세션 touch는 생략 |
| Q3 | 전환은 장 마감 뒤 또는 주말, 정지 5분 이내, 되돌리기 시한은 다음 장 시작 전. 실행 전 사용자 확인 |
| Q4 | Litestream → Cloudflare R2. **업로드 전 암호화(age) 필수, 복호화 키는 R2와 다른 곳에 보관** |
| Q5 | 서버 PC + 터널 유지 + UPS·복제·외부 감시. 클라우드 이전 조건은 B-3 |
| Q6 | 가입 상한 100 → 1,000 → 10,000, 동시 접속 첫 상한 300 |
| Q7 | AI는 공개 때 켬. 무료 하루 10회·월 100회, 가입 24시간 뒤부터, 전역 하루 10달러 |
| Q8 | 로그인 창 고지 + 계정 생성 때 약관 버전 기록(체크박스 없음) |
| Q9 | **보류.** 운영 주체·보호책임자·연락 이메일은 사용자가 나중에 정한다. 페이지는 자리표시로 만들고, 값이 채워지기 전에는 가입 상한을 100 이상으로 올리지 못한다(공개 차단 조건, `TODO.md`에 기록) |
| Q10 | 운영자 서버 은퇴의 userdata 트랙은 store S4 뒤에 한다 |
| 추가 | **쓰기 연결에 묶음 확정(group commit)을 기본 설계로 넣는다.** 측정에 "동시 쓰기 처리량(묶음 확정 켬/끔)"을 포함한다. 목표: Synced 쓰기 초당 300건 한계를 넘고 주문 의도 p99 예산을 지킨다 |

## 0. 먼저 알릴 사실 다섯 가지

조사에서 나온, 전제를 바꾸는 사실이다.

1. **Store는 trait이 아니라 enum이다.** `crates/api/src/store/mod.rs`의 `enum Store { Memory, Postgres }`와 `dispatch!` 매크로가 약 75개 메서드를 두 구현으로 보낸다. SQLite는 세 번째 갈래로 넣었다가 마지막에 갈래를 하나로 줄인다.
2. **"주문 감사 왕복 p50 2.8 / p99 4.1ms" 기준선에는 저장소 시간이 0이다.** `web/e2e/direct-measure.spec.ts`는 `fixtures/direct-app.ts`의 `route.fulfill` 모의 api로 잰다. 그래서 저장소를 바꿔도 그 숫자는 안 움직이고, 실제 api+DB를 포함한 기준선은 지금 없다. 이 설계는 저장소 단독 측정을 새로 만들고(A-2), e2e 통과선은 그대로 둔다.
3. **서버 PC 디스크의 동기 쓰기는 한 번에 약 2.6ms다(실측).** 2026-12-07 12:15 KST, 장중·수집기 가동 상태에서 `dd oflag=dsync` 4KB × 300회가 0.78초. 디스크는 Samsung 750 EVO 500GB(SATA, 정전 보호 없음) 한 개, 334GB 중 97GB 여유, 16코어·30GB(여유 22GB)·부하 0.15. 커밋마다 fsync하는 설계는 Postgres든 SQLite든 이 2.6ms가 지배한다.
4. **api DB를 쓰는 프로세스는 tikk-api 하나뿐이다.** `TIKK_API_DATABASE_URL`을 읽는 곳은 `crates/api`뿐이고, 게이트웨이는 HTTP(`/internal/v1/audit`), 테마 CLI도 HTTP(`/internal/v1/heatmap/catalog`), 수집기·vally-server·account-server는 각자 SQLite를 쓴다. 예외는 사람 손이다: ADR 0077이 "한도 덮어쓰기는 `ai_limits`에 직접 넣는다"고 적었다.
5. **지금 운영 값**: `TIKK_API_MAX_ACCOUNTS=10`, AI 운영자 키 없음(AI 보조 꺼짐), Postgres는 도커 컨테이너(`tikk-postgres`, 자료 `~/vally-data/tikk-pgdata`), 입구는 `cloudflared-tikk`. 서버 PC에 UPS는 보이지 않는다.

숫자 표기: **실측**은 위 3번과 문서에 있던 값뿐이다. 나머지 지연·용량 숫자는 모두 **추정**이고 A-2의 측정으로 확정한다.

---

## A. SQLite 저장소

### A-1. SqliteStore의 모양

이 저장소에 이미 같은 패턴이 있다(`crates/server/src/db.rs`의 `AppDb`: 쓰기 연결 1 + 읽기 풀 + `BEGIN IMMEDIATE`). 그 모양을 api에 맞춰 쓴다.

| 항목 | 정하는 것 |
|---|---|
| 드라이버 | sqlx 0.9 `sqlite` 기능(작업공간에 이미 있음, libsqlite3-sys 0.37 내장 빌드). `RETURNING`·`ON CONFLICT … DO UPDATE … WHERE`·생성 열·부분 색인·`STRICT` 표를 모두 쓴다 |
| 쓰기 | 쓰기 연결 1개를 **쓰기 작업자**(태스크 하나)가 혼자 쥔다. 모든 쓰기는 `SqliteStore::write(Durability, 작업)` 한 곳으로 들어가 대기열에 서고, 작업자가 `BEGIN IMMEDIATE` 한 번에 여러 작업을 묶어 확정한다(A-2 묶음 확정). 대기는 먼저 온 순서다 |
| 읽기 | `read_only(true)` 연결 8개 풀. 읽기 풀로 쓰면 SQLite가 거절하므로 "읽기 연결로 몰래 쓰기"가 구조적으로 막힌다. WAL이라 읽기는 쓰기를 막지 않고 쓰기도 읽기를 막지 않는다 |
| PRAGMA | `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`(백업 프로세스와만 겹침), `temp_store=memory`, `cache_size` 64MB, 쓰기 연결 `wal_autocheckpoint=0` |
| 체크포인트 | 주문 커밋 경로 밖에서 한다. 자동 체크포인트는 "운 나쁜 커밋"에 4MB 쓰기+fsync를 얹어 p99 꼬리를 만든다. 백그라운드 작업이 1초마다 `PASSIVE`로 돌리거나, Litestream을 쓰면 Litestream에 맡긴다(A-4) |
| 문서 변경 알림 | `LISTEN/NOTIFY`와 `PgListener` 재연결 루프를 없앤다. 커밋 성공 뒤 같은 프로세스의 `broadcast`로 보낸다(MemoryStore가 이미 이 방식). 근거는 0-4: 쓰는 프로세스가 하나다 |
| 설정 | `TIKK_API_DB_PATH=<절대 경로>`. 공존 기간에는 `TIKK_API_DATABASE_URL` / `TIKK_API_DB_PATH` / `TIKK_API_DEV_MEMORY_STORE=1` 중 정확히 하나 |
| 오류 타입 | `sqlx::Error` 그대로. 호출부(`app.rs` 등)는 바뀌지 않는다 |

**Postgres 전용 구문 대응표** (전수 조사 결과):

| Postgres | SQLite |
|---|---|
| `SELECT … FOR UPDATE`(계정 행·주문 행·카탈로그 행), `pg_advisory_xact_lock` 4곳(로그인 대기 상한·계정 생성·셀 배정·카탈로그) | 전부 삭제. `BEGIN IMMEDIATE`가 DB 전체 쓰기 잠금이라 더 강한 직렬화다 |
| `LISTEN/NOTIFY` | 커밋 뒤 프로세스 내 broadcast |
| `BYTEA`/`BIGINT`/`BOOLEAN`/`SMALLINT` | `BLOB`/`INTEGER` (`STRICT` 표로 타입 섞임을 막음) |
| `JSONB`(vault_blobs.blob, accumulate_runs.reply, accumulate_claims.plan) | `TEXT`. 주의: `accumulate_claims.plan = $6`은 PG에선 의미 비교, SQLite에선 바이트 비교다. 양쪽 모두 같은 serde 직렬화라 성립하지만, **이전 도구는 JSONB를 글자 그대로 복사하면 안 되고 Rust 타입으로 읽어 다시 직렬화해야 한다**(PG는 jsonb 글자를 정규화한다) |
| `DATE`(ai_*.day) | `INTEGER` 날짜 번호. 코드가 이미 `DATE '1970-01-01' + $n::int`로 바꿔 쓰고 있어 오히려 단순해진다 |
| `BIGSERIAL` | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| plpgsql 트리거(audit_log 덧붙이기 전용, 카탈로그 버전 덧붙이기 전용+탈퇴 예외) | SQLite 트리거 + `RAISE(ABORT, …)`. **확인점**: 계정 삭제 연쇄에서 "계정이 없을 때만 지움" 조건이 그대로 성립하는지 1단계 시험으로 증명(기존 `tests/audit.rs` 탈퇴 시험이 판정) |
| `~ '^[0-9a-f]{64}$'` CHECK | `length(x)=64 AND x NOT GLOB '*[^0-9a-f]*'` |
| 생성 열 `command::jsonb ->> 'type'` | `GENERATED ALWAYS AS (json_extract(command,'$.type')) STORED` |
| 식 색인 `(entry::jsonb->>'atMs')` + 부분 조건 | audit_log에 `at_ms`·`event_type` 열을 두고 넣을 때 채운다(해시 사슬 입력인 `entry` 글자는 그대로). 색인이 단순해지고 `gateway_drain`이 JSON을 다시 풀지 않는다 |
| `= ANY($3)`(장부 결과 키 32개까지) | `IN (SELECT value FROM json_each(?))` |
| 종류 CHECK를 늘리는 마이그레이션 5개(documents.kind) | CHECK 대신 `document_kinds` 참조 표 + FK. 종류 추가가 표 다시 만들기 없이 `INSERT` 한 줄이 된다 |
| `GREATEST`, `IS NOT DISTINCT FROM`, `char_length`, `::bigint` | `MAX(a,b)`, `IS`, `length`, 캐스트 삭제 |

**PgStore·MemoryStore 처리(권장)**:

- 1단계: SqliteStore를 세 번째 갈래로 넣고 api 시험 전부를 SQLite로 돌린다. `tests/common`의 `fresh_store()` 기본값을 MemoryStore에서 "임시 폴더의 SQLite 파일"로 바꾼다(`TIKK_API_TEST_DATABASE_URL`이 있으면 지금처럼 Postgres).
- 운영 전환 뒤 **5거래일** 무사고면 마지막 단계에서 PgStore·`postgres` 기능·PG 마이그레이션 22개·PG 시험 하네스를 지운다.
- **같은 단계에서 MemoryStore도 지운다(Q1).** 지금은 저장 규칙이 두 벌(메모리 약 900줄 + PG)이라 주문 장부 규칙 3 같은 판정을 두 번 구현하고 맞춰야 한다. SQLite는 시험마다 새 파일을 여는 비용이 밀리초라 "시험용 가짜"가 필요 없다. 구현이 하나가 되면 `Store`는 enum이 아니라 구조체가 되고 "메모리에선 통과, 운영 DB에선 다름" 부류의 결함이 사라진다. `TIKK_API_DEV_MEMORY_STORE=1`은 임시 파일 SQLite로 뜻을 바꾼다.

### A-2. 동시성과 지연

**규칙 3·409 판정이 그대로 성립하는 근거.** 지금 PG 구현의 안전성은 "계정 행 `FOR UPDATE`로 같은 계정의 쓰기를 직렬화한다" 하나에 기댄다. `BEGIN IMMEDIATE`는 트랜잭션 첫 문장 전에 DB 전체 쓰기 잠금을 잡으므로 **모든 계정의 모든 쓰기가 전역으로 직렬화**된다. 계정 단위 직렬화의 상위 집합이다.

- `record_order_intent`: 창 밖 행 삭제 → 같은 키 확인(Duplicate/Conflict) → 같은 계좌의 열린 Place 확인(`409 unknown_pending`) → 삽입 → `order_version + 1` → 감사 사슬 잇기. 잠금을 잡은 뒤에 읽으므로 "확인과 삽입 사이에 다른 쓰기가 끼는" 틈이 없다.
- `record_order_result`·게이트웨이 거울(`settle_in`): 닫힌 결과를 읽고 `Settlement::of`로 Same/Replace/Conflict를 가른 뒤 쓴다. 판정 함수는 저장소와 무관한 공용 코드(`order_intents.rs`)라 그대로 쓴다. `409 result_conflict`도 같다.
- 감사 사슬(`audit_seq`, `audit_head`): 같은 쓰기 잠금 안에서 머리를 읽고 잇는다.
- SQLite 고유 함정 하나: 읽고 나서 쓰는 지연 트랜잭션(`BEGIN`)은 `SQLITE_BUSY_SNAPSHOT`으로 실패할 수 있다. 그래서 쓰기 연결은 쓰기 작업자만 쥐고 읽기 풀은 읽기 전용으로 연다(A-1). 규칙을 문서가 아니라 타입이 지킨다.
- 묶음 확정 아래에서도 같다. 한 묶음 안의 작업은 같은 연결에서 **들어온 순서대로 하나씩** 돌고 뒤 작업은 앞 작업이 쓴 것을 본다. 하나씩 확정할 때와 직렬화 순서가 같고, 달라지는 것은 fsync 횟수뿐이다.
- 개선 하나(선택): 의도·결과 응답의 장부 스냅샷을 커밋 전 같은 트랜잭션에서 읽으면 ADR 0083의 "받아들인 위험 1"(트랜잭션 뒤 따로 읽기)이 사라지고 읽기 풀 왕복도 하나 준다.

**쓰기 직렬화가 지연 예산을 지키는가(추정 계산).**

- 주문 의도 한 건의 저장소 시간 = 문장 9~11개 × 약 20~50µs(sqlx-sqlite 작업 스레드 왕복) + 커밋. 커밋은 `synchronous=FULL`이면 fsync 1번(실측 2.6ms), `NORMAL`이면 fsync 없음.
  - FULL: 약 **3.0ms**, NORMAL: 약 **0.3ms**.
  - 지금 PG: 같은 fsync 2.6ms(`synchronous_commit` 기본값 가정) + 도커 포트를 거치는 왕복 11번(추정 1~2ms) ≈ 4ms. 같은 내구성에서 SQLite가 같거나 빠르다.
- **내구성 등급을 둘로 나눈다(Q2).** 쓰기 연결의 `synchronous`를 트랜잭션 시작 전에 맞춘다.
  - `Synced`(FULL): 주문 의도·결과, 감사, AI 예약·정산, 금고 blob, 문서, 가입·탈퇴, 키 주인 claim. 응답을 받았으면 정전에도 남는다.
  - `Relaxed`(NORMAL): 키 주인 박동, 세션 touch, 거절 감사 표시. 잃어도 다음 박동이 고친다. FULL 커밋 한 번이 앞선 Relaxed 커밋까지 디스크에 내린다.
- 동시 접속 1,000명 가정의 쓰기 부하(추정): 박동 67건/초(키 2개·30초) × 0.1ms = 0.7%, 문서 17건/초 × 3ms = 5%, 장 시작 몰림 주문 50건/초 × 3.1ms = 15.5%. 쓰기 연결 점유율 약 21%. 고정 서비스 시간 대기열로 평균 대기 약 0.4ms, **주문 의도 저장소 시간 p50 약 3.1ms, p99 약 9ms**(추정). 의도 예산(4초)과 e2e 통과선(모의 api라 무관)에 여유가 크다.
- 하나씩 확정하면 Synced 쓰기는 초당 약 300건(1 ÷ 3.0ms)에서 포화한다. 이 한계를 묶음 확정으로 없앤다(아래). 그 너머 지렛대는 NVMe·정전 보호 디스크다.

**묶음 확정(group commit) — 기본 설계.**

- **모으는 방법: 앞 묶음의 fsync 동안 쌓인 것을 다음 묶음으로.** 작업자는 대기열 맨 앞 작업을 꺼내고, 그 순간 이미 서 있는 작업을 모두(상한까지) 같이 꺼내 한 트랜잭션으로 돌린 뒤 한 번 확정한다. 확정(2.6ms)하는 동안 들어온 쓰기가 다음 묶음이 된다. 한가할 때는 묶음 크기가 1이라 지연이 늘지 않고, 몰릴수록 묶음이 저절로 커진다. 일부러 기다리는 창(`TIKK_API_DB_GROUP_WAIT_MS`)은 기본 0이고 측정에서 0·1·2ms를 견줘 정한다.
- **묶음 하나의 실행**: `BEGIN IMMEDIATE` → 작업마다 `SAVEPOINT` → 작업 실행 → 성공이면 `RELEASE`, 오류면 `ROLLBACK TO`(그 작업만 되돌리고 나머지는 계속) → `COMMIT` 한 번. 묶음에 Synced 작업이 하나라도 있으면 그 확정은 FULL이다(같이 탄 Relaxed 작업도 덤으로 디스크에 내려간다). Relaxed만 있으면 NORMAL이다.
- **응답은 확정이 끝난 뒤에만 보낸다.** 확정이 실패하면 묶음의 모든 작업이 오류를 받고 아무것도 남지 않는다. "응답을 받았으면 디스크에 있다"는 Synced의 뜻이 그대로다. 문서 변경 알림도 확정 뒤 작업 순서대로 보낸다.
- **상한**: 묶음당 작업 64개 또는 실행 시간 20ms 중 먼저 닿는 쪽. 쓰기 잠금을 쥐는 시간과 한 작업이 기다리는 최악을 묶는다. 계정 삭제 같은 긴 작업은 혼자 한 묶음으로 돈다.
- **작업의 모양**: 쓰기 연결을 받아 결과를 내는 비동기 함수 하나. 지금 PG 구현의 "확정 없이 일찍 돌아가기"(되돌림에 기대는 경로)는 SAVEPOINT 되돌림으로 같은 뜻이 된다. 요청이 중간에 끊겨도 대기열에 선 작업은 끝까지 돌아 확정된다(지금은 끊긴 시점에 따라 갈렸다).
- **켬/끔**: `TIKK_API_DB_GROUP_COMMIT=on|off`. 끔은 같은 코드에서 묶음 상한을 1로 둔 것이라 구현이 두 벌이 되지 않는다. 측정 비교와 문제 때 물러설 길로 쓴다.
- **처리량·지연(추정, 작업당 0.3ms·fsync 2.6ms)**: 묶음 크기 n의 한 바퀴는 0.3n + 2.6ms다.

| 들어오는 Synced 쓰기 | 평형 묶음 크기 | 한 바퀴 | 주문 의도 p99(두 바퀴로 봄) |
|---|---|---|---|
| 초당 300건 | 약 1.1 | 약 2.9ms | 약 6ms |
| 초당 1,000건 | 약 3.7 | 약 3.7ms | 약 8ms |
| 초당 1,500건 | 약 7 | 약 4.7ms | 약 9.5ms |
| 초당 2,000건 | 약 13 | 약 6.5ms | 약 13ms |
| 상한(n=64) | 64 | 약 22ms | 초당 약 2,900건에서 포화 |

  p99 10ms 예산은 초당 약 1,500건까지 지킨다(추정). 끔일 때 한계 300건의 약 5배다. 그 위는 작업당 0.3ms(CPU)가 지배하므로 fsync가 아니라 문장 수를 줄이는 쪽이 다음 지렛대다.
- 쓰기 잠금을 오래 쥘 수 있는 것: 계정 삭제 연쇄(문서 5,000개·감사 줄), `purge_expired`, AI 사건 보관 청소. 측정 항목에 넣고, 50ms를 넘으면 그 작업만 조각내는 설계를 덧붙인다.

**AI 사용량 원장(ADR 0077).** "계정 하루 줄 → 전역 예산 줄 → 예약 삽입" 잠금 순서는 교착 방지용이었고, 전역 쓰기 잠금 아래에서는 교착이 없다. 조건부 UPSERT 한 문장 비교, `DELETE … RETURNING` 이중 정산 방지, 주입 시계의 KST 날짜는 그대로다. 동시 처리 4건이라 쓰기율은 무시할 수준이다.
**금고 blob.** 버전 조건 `UPDATE`/`INSERT … ON CONFLICT DO NOTHING` 한 문장이라 그대로다. "첫 업로드 동시 경합은 하나만 쓰고 나머지는 승자를 본다" 시험이 판정한다.
**문서 동기화.** 계정 `document_seq` 증가·용량 계산·오래된 삭제 표시 정리가 한 쓰기 트랜잭션이다. 알림은 커밋 뒤 broadcast. 재연결 때의 `Resync` 신호 경로는 채널이 넘칠 때만 남는다.

**측정 계획.** 부하는 단일 프로세스·정해진 건수로만 건다(무한 루프·동시 다중 실행 없음, 컴파일은 `docs/development-builds.md` 잠금 아래).

| 측정 | 방법 | 통과선(제안) |
|---|---|---|
| M1 저장소 단독 | `cargo run --release -p api --example store_measure`: 계정 200개에 의도→결과 2만 건, 동시 호출 1·16·64·256, 박동 67건/초 섞음. PG(지우기 전)와 SQLite를 같은 PC에서. **SQLite는 묶음 확정 켬/끔 두 번**, 동시 호출 수마다 처리량(건/초)·p50·p99·평균 묶음 크기·fsync 횟수를 적는다. 모으는 창 0·1·2ms도 견준다 | 같은 내구성에서 SQLite p50·p99 ≤ PG. 동시 1(한가함)에서 켬의 p50이 끔보다 0.2ms 넘게 느리지 않다. 켬의 최대 처리량 ≥ 끔의 3배 |
| M2 서버 PC 절대값 | 전환 전 장 마감 뒤, 운영 DB가 아닌 임시 파일로 M1(SQLite 켬/끔) 한 번 | Synced 의도 p50 ≤ 4ms, p99 ≤ 10ms(주문 50건/초 + 박동 67건/초). **켬에서 Synced 초당 1,000건을 받으면서 의도 p99 ≤ 10ms**(끔 한계 300건 극복 확인) |
| M3 최악 쓰기 잠금 | 문서 5,000개·감사 10만 줄 계정 삭제, 정리 작업 | 한 트랜잭션 ≤ 50ms |
| M4 상시 | 쓰기 대기·묶음 크기·확정 시간 히스토그램과 점유율을 `/internal/v1/health`에 | 점유율 50% 5분 지속 시 알림(B-5) |
| M5 e2e | `direct-measure` 재실행 | 기존 통과선 그대로(변화 없음을 확인) |

### A-3. 스키마와 운영 자료 이전

**마이그레이션.** 22개를 옮겨 적지 않고 **SQLite용 새 `0001_baseline.sql` 하나**로 최종 스키마를 쓴다. 22개 중 상당수가 PG 전용 조작(CHECK 갈아 끼우기 5개, 트리거 함수 교체 3개, 색인 만들었다 지우기 2개, 백필 1개)이라 SQLite에서 재현할 가치가 없다. 공존 기간에는 `crates/api/migrations-sqlite/`에 두고 PG를 지울 때 `migrations/`로 옮긴다. 기준 스키마에 B에서 쓸 것을 미리 넣는다: `service_settings`(가입 스위치·상한), `accounts.terms_version`·`terms_accepted_at`, `document_kinds`.

**공존 기간 규칙.** 1단계 머지부터 PG 삭제(S4)까지 스키마를 바꾸는 다른 작업은 받지 않는다. 운영자 서버 은퇴의 userdata 트랙(문서 종류 추가)은 **store S4 뒤**에 한다(Q10 결정). 그때는 `document_kinds`에 한 줄 넣는 마이그레이션이면 된다.

**이전 도구.** `tikk-api-migrate`(별도 bin, PG 삭제 때 같이 지움): `--from <PG URL> --to <새 파일>`.

1. 대상 파일이 이미 있으면 거절한다(덮어쓰지 않음).
2. FK 순서로 표를 읽어 SQLite 한 트랜잭션에 넣는다. JSONB 3열은 Rust 타입으로 다시 직렬화, `DATE`는 날짜 번호, `audit_log.entry`·`order_intents.command`(TEXT)는 바이트 그대로.
3. 세션도 옮긴다(로그인 유지). `pending_logins`(10분)는 버리고, `ai_reservations`(120초)는 그대로 옮겨 만료 청소에 맡긴다.
4. **검증**(하나라도 다르면 실패하고 파일을 지움): 표별 줄 수, 계정별 계수기(`document_seq/bytes/count`, `audit_seq`, `order_version`), **모든 계정의 감사 해시 사슬을 처음부터 다시 계산해 `audit_head`와 대조**, 열린 주문 행 집합, 문서 본문의 JSON 동등, `PRAGMA foreign_key_check`·`integrity_check`.

**전환 절차와 정지 시간.** 실행 전 사용자 확인(메모리 규칙). 장 마감 뒤(20:00 이후) 또는 주말.

1. `tikk-api` 정지 → `pg_dump`로 PG 사본 → 이전 도구 실행(검증 포함) → env를 `TIKK_API_DB_PATH`로 바꿔 시작 → 로그인·문서·감사·장부 읽기 확인.
2. 자료가 계정 10개 규모라 도구 실행은 초 단위다. **정지 5분 이내**를 목표로 한다. 그동안 직결 주문은 "주문을 보내지 않았습니다" 경로로 막힌다(장외라 영향 없음).
3. **되돌리기**: 공존 바이너리라 env를 PG로 돌려 재시작하면 끝이다. PG 컨테이너와 자료는 건드리지 않는다. 단 전환 뒤 SQLite에 쌓인 쓰기는 되돌리면 사라지므로 **되돌리기 시한은 다음 장 시작 전**이다. 그 뒤는 앞으로만 간다. PG 컨테이너는 멈춘 채 30일 두었다가 지운다.

### A-4. 백업·복구·파일 위치

- **위치**: 서버 PC `~/vally-data/tikk-api/api.db`(+ `-wal`, `-shm`), 폴더 700·파일 600. `deploy/multiuser/tikk-api.service`(DynamicUser) 쪽은 `StateDirectory=tikk-api`.
- **크기**: 계정당 문서 상한 32MB·5,000개. 보통 사용자는 수백 KB로 본다(추정) → 1만 계정에 수 GB. **최악은 가짜 계정이 상한까지 채우는 경우로 3,000계정 × 32MB = 96GB = 지금 여유 전부**다. 같은 디스크에 호가 자료(57GB + 보관 97GB)도 자란다. 그래서 디스크 여유 15% 아래 알림과 10% 아래 가입 자동 중지를 둔다(B-2, B-5).
- **로컬 스냅샷**: 기존 `deploy/backup`(SQLite 온라인 백업 API + `integrity_check` + 보관 개수)을 api.db도 받게 넓힌다. 1시간마다, 48개 + 일별 30개.
- **연속 복제(Q4 결정)**: Litestream으로 WAL을 Cloudflare R2로 보낸다. 디스크 한 개·정전 보호 없음이라 로컬 스냅샷만으로는 디스크가 죽으면 끝이다. 동기 간격은 10초로 두어 요청 수를 무료 구간에 맞춘다. 체크포인트 주체와 `wal_autocheckpoint` 값은 Litestream 문서대로 맞추고 "복제본 복원 → 사슬 검증"으로 확인한다.
- **업로드 전 암호화(필수)**: R2에는 암호문만 올린다. age 공개키 방식으로 서버 PC에는 **암호화용 공개키(recipient)만** 둔다. 복호화 개인키(identity)는 R2에도 서버 PC에도 두지 않고 오프라인 매체와 개발 PC 비밀 저장소 두 곳에 둔다. 서버 PC나 R2 한쪽이 털려도 백업을 열 수 없다. 구현은 Litestream 복제 설정의 age 암호화를 쓰고(쓰는 버전이 지원하는지 O1에서 확인), 지원하지 않으면 시간별 스냅샷을 age로 감싸 올리는 방식으로 바꾼다(복구 시점 간격이 10초에서 1시간으로 늘어남을 그때 보고). 개인키 없이 복구가 안 되므로 복구 연습은 개인키를 꺼내 오는 단계까지 포함한다. 처리방침에는 "암호화된 백업을 Cloudflare R2에 보관"으로 적는다.
- **복구 절차의 필수 단계(새로 드러난 위험, PG 백업에도 있던 것)**: 백업으로 되살리면 `order_version`이 뒤로 간다. 탭·워커는 "받은 version ≥ 쥔 version"일 때만 스냅샷을 갈아 끼우므로(ADR 0083) **되살린 서버의 스냅샷을 전부 버린다.** 복구 도구가 모든 계정의 `order_version`을 크게 올리고(예: +2^32), 문서는 `purged_through_seq`를 올려 전원 다시 받기로 만들며, 세션은 유지한다. 복구 뒤 "잃은 구간의 열린 주문은 장부에 없다"를 운영 문서의 확인 항목으로 둔다(증권사 쪽 조회는 사용자 PC가 한다).
- **복구 연습**: 개시 전 한 번, 그 뒤 분기마다. 복제본 복원 → `integrity_check` → 전 계정 사슬 검증 → 임시 포트로 띄워 로그인.

### A-5. 다중 프로세스

- api 프로세스 하나가 DB를 쥔다. 0-4대로 다른 프로세스의 접근은 없다. 문서 변경 알림을 프로세스 안으로 옮기는 근거이자 조건이다.
- 파일을 여는 다른 프로세스는 읽기만 하는 둘이다: 백업 스크립트, Litestream. 둘 다 WAL에서 안전하고 쓰기 잠금을 오래 쥐지 않는다.
- 사람 손(`ai_limits` 직접 넣기)은 `sqlite3`로 가능은 하지만 두 번째 쓰기 프로세스가 된다. 내부 경로(`POST /internal/v1/ai/limits`, 내부 토큰)로 바꾼다(가드 트랙).
- 받아들이는 제약: api는 **한 호스트의 한 프로세스**다. 수평 확장은 못 하고 수직(16코어)만 된다. A-2 계산으로 묶음 확정 아래 Synced 쓰기 초당 약 1,500건까지 예산을 지키므로 동시 접속 수천 명까지 DB가 병목이 아니다. 그 너머는 저장소 재검토다.

---

## B. 누구나 가입 준비

### B-1. OAuth 실제 운영, 고지, 탈퇴

콘솔 요건은 내 지식 기준이라 **신청 전에 각 콘솔 화면에서 다시 확인**한다.

| | 지금 | 공개에 필요한 것 |
|---|---|---|
| Google | 범위 `openid profile email`(`idp/google.rs`) | 동의 화면을 "테스트"에서 "프로덕션"으로(테스트는 100명·토큰 7일 제한). 민감 범위가 아니라 보안 심사는 없고 브랜드 확인만: `tikk.trading` 소유 확인, 로그인 없이 열리는 홈페이지, 같은 도메인의 개인정보처리방침 URL, 앱 이름·로고 |
| 네이버 | 고유 번호·별명·이메일 | "개발 중"에서는 등록한 아이디만 로그인된다. **검수 요청** 필요: 제공 항목마다 쓰는 화면 캡처, 로그인 버튼 지침 준수, 서비스 URL 접속, 개인정보처리방침. 운영 앱은 하나만 유지(고유 번호가 앱마다 다름) |

**페이지 두 개**(로그인 없이 열리고 검색 로봇이 읽을 수 있는 정적 HTML, 랜딩·로그인 창·계정 메뉴에서 연결):

- **개인정보처리방침** 필수 항목
  - 처리 목적·항목: 로그인 공급자 고유 번호, 별명, 이메일, 세션(토큰 해시), 기기 공개키, 계정 문서(관심종목·화면·그림·설정·전략 등), 암호화된 금고 blob(서버는 열 수 없음), 주문 감사 기록(종목·수량·가격·**계좌번호**·시각), 키 지문, AI 보조 사용량(말·코드·응답 본문은 저장 안 함), 접속 IP.
  - 받지 않는 것: 증권사 키·비밀번호(브라우저 금고와 앱에만).
  - 보유 기간과 파기: 탈퇴 즉시 삭제. 예외는 AI 사용량 줄(공급자·고유 번호의 해시로 지난달 1일까지, 재가입 한도 우회 방지)과 전역 예산 줄 13개월, 사건 90일.
  - 처리 위탁·국외 이전: Cloudflare(입구·백업 저장소를 고르면 그것도), Anthropic(AI 보조에 보낸 말과 코드). 이전받는 자·국가·항목·목적·보유 기간.
  - 권리 행사(열람·정정·삭제·처리 정지)와 방법, 안전 조치, 쿠키(세션 쿠키만), 만 14세 미만 가입 제한, 보호책임자 연락처, 변경 고지.
  - **운영 주체·보호책임자·연락 이메일은 자리표시로 둔다(Q9 보류).** 값은 한 파일(`web/public/legal-operator.json`)에서 읽고, 비어 있으면 페이지가 "준비 중"으로 보인다. guard G1의 가입 상한 내부 경로는 이 값이 비어 있는 빌드 표시(`TIKK_API_LEGAL_READY`가 `1`이 아님)에서 **상한을 100 이상으로 올리는 요청을 거절**한다. `TODO.md`의 "공개 전 필수"에 적는다.
- **이용약관**: 서비스 내용, 계정과 탈퇴, 금지 행위와 이용 제한, 서비스 중단·변경, AI 보조 한도, 투자 판단과 주문의 책임은 이용자에게 있음, 면책, 약관 변경. 이 서비스 자체의 고지만 쓴다.
- **동의 기록(Q8)**: 로그인 창에 "로그인하면 이용약관과 개인정보처리방침에 동의합니다"와 두 링크. 계정을 만들 때 `terms_version`과 시각을 남긴다. 약관이 바뀌면 다음 로그인에 다시 묻는 화면은 이번 범위 밖(열만 준비).
- **탈퇴**: `DELETE /v1/account`가 이미 계정 행을 지우고 세션·문서·금고·감사·키 주인·주문 행이 연쇄로 지워진다(카탈로그 게시자는 NULL). 할 일은 (1) 처리방침에서 "계정 메뉴 → 탈퇴"로 연결, (2) SQLite에서 연쇄·트리거 예외가 같은지 시험, (3) 네이버 "연동 해제"는 서버가 공급자 토큰을 보관하지 않아 호출할 수 없으니 안내 문장으로 대신(검수 때 확인).

### B-2. 남용·부하 방어

지금 있는 것: 전역 가입 상한(`TIKK_API_MAX_ACCOUNTS`=10), 로그인 대기 상한 1만, 계정별 읽기 한도(초당 5·버스트 20, 종류별), 시세 연결 계정당 5, AI 한도·예산 차단기, 엣지 규칙(로그인 시작 IP당 분당 10회).

| 빈 곳 | 더할 것 |
|---|---|
| 서버 안 IP 한도 없음 | `TIKK_API_CLIENT_IP_HEADER=CF-Connecting-IP`(루프백 + cloudflared 뒤에서만 신뢰). 로그인 시작·callback IP당 분당 10·시간당 60, 전체 요청 IP당 초당 50 |
| 계정별 쓰기 한도 없음 | 종류별 토큰 버킷(메모리): 문서 초당 5·버스트 30, 금고 분당 6, 키 주인 claim 분당 12, 주문 의도·결과 초당 10·버스트 50(엔진 전송 한도 1,050ms당 5건보다 넉넉), 탈퇴 시간당 3. 넘으면 429와 중립 문구 |
| 가입 중지 스위치 없음 | `service_settings`의 `signup = open | paused`과 가입 상한을 **재시작 없이** 바꾸는 내부 경로(`POST /internal/v1/signup`, 내부 토큰, 루프백). 재시작은 주문 장부를 잠깐 끊으므로 장중 스위치는 재시작이 없어야 한다. 디스크 여유 10% 아래면 자동으로 `paused` |
| 가입 상한 | 10 → **100 → 1,000 → 10,000** 단계로 올리고 단계마다 M4와 아래 값을 잰다(Q6). 상한 자체는 없애지 않는다 |

화면 문구(증권사 이름·점검 표현 없음): 가입 중지 "지금은 새 가입을 잠시 받지 않습니다. 이미 가입한 계정은 그대로 로그인할 수 있습니다." / 상한 "가입 인원이 가득 찼습니다. 자리가 나면 다시 열립니다." / 429 "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요."

**용량 추정(서버 PC 16코어·30GB, 추정은 단계마다 측정).**

- api: DB는 A-2대로 동시 1,000명에서 쓰기 점유 약 21%. 세션 확인은 읽기 풀 한 문장이라 병목이 아니다. 무거운 것은 공용 읽기(백테스트·패턴 검색)이고 이미 계정별 한도가 있다.
- 키 없는 사용자 중계(ADR 0082): 허브는 수집기가 받은 것만 나누므로 증권사 쪽 한도는 사용자 수와 무관하다. 계정당 100종목·0.1초 묶음·통합 10호가. 허브 측정값은 연결당 약 10.1KB(연결 5,000개·종목 2,000개, `docs/feed-hub.md`) → 동시 1,000명 × 5연결 = 약 50MB.
- **모르는 값은 올라가는 대역폭이다.** 사용자당 장중 수십 KB/초로 잡으면 1,000명에 수백 Mbps가 될 수 있고, 집 회선과 Cloudflare 터널 경유 WebSocket 처리량을 재지 않았다. 이것이 동시 접속 상한을 정한다. 100명 단계에서 사용자당 실제 송신량을 재서 "회선 60%"를 동시 접속 상한으로 삼고, 넘으면 허브가 새 연결을 중립 문구로 거절한다.
- 동시 접속 상한의 첫 값: **300**(가입 1,000 단계까지). 대역폭 측정 뒤 고친다.

### B-3. 호스팅

주문 장부가 진실 하나라서 api가 멈추면 직결 주문은 새 주문·정정·**취소**까지 못 보낸다(ADR 0083, 의도를 기록 못 하면 보내지 않음). 사용자는 증권사 자체 앱으로만 손쓸 수 있다. 그래서 api 가용성이 곧 주문 가용성이다.

| 안 | 가용성 | 성능 | 비용 | 일 |
|---|---|---|---|---|
| **A. 서버 PC + Cloudflare Tunnel 유지 + 보강(권장)** | 집 전기·회선·디스크 한 개에 묶임. UPS·오프사이트 복제·외부 감시로 줄임 | 16코어·22GB 여유. 터널 경유 홉 하나 | UPS 1회 10~15만 원, R2 무료 구간, 감시 무료 | 적음 |
| B. 서울 클라우드 VM에 api의 계정·장부만 | 높음(전원·회선 이중화) | 2vCPU·4GB로 충분, 터널 홉 없음 | 월 1.5~3만 원대 | **큼**: api가 공용 읽기를 서버 PC의 로컬 파일(`TIKK_API_SHARED_DIR`, 재무·스크리너 DB, 호가 폴더)로 하고 그 읽기가 세션을 저장소에서 확인한다. 둘로 가르려면 읽기 쪽 세션 확인을 입장권 방식으로 바꿔야 한다 |
| C. 전부 클라우드 | 높음 | 호가 자료 150GB+와 수집기까지 옮겨야 함 | 월 10만 원 이상 | 매우 큼. 수집 IP 등록도 다시 |

**권장: 지금은 A, B로 가는 문을 열어 둔다.** 근거:

- 공개 초기(가입 1,000·동시 300)에는 서버 PC 용량이 남고, 클라우드에서 같은 용량은 훨씬 비싸다.
- SQLite 전환으로 B가 싸진다. 장부가 파일 하나라 "Litestream 복제본을 VM에서 되살려 띄우기"가 곧 이전이자 재해 복구 연습이다.
- B의 전제(api 둘로 가르기)는 별도 설계가 필요한 크기라 이 계획에 넣지 않는다.
- **B로 넘어가는 조건(미리 정함)**: 장중 api 정지가 월 1회 이상이거나 한 번에 10분 이상, 또는 직결 주문을 쓰는 활성 계정 200 이상. 조건이 차면 그때 별도 계획을 연다.
- A의 보강: UPS(정전 5~10분 버팀 + 안전 종료), Litestream 오프사이트, 외부 감시, `Restart=on-failure`의 `RestartSec=10`을 2로 줄임(재시작해도 세션·장부는 파일에 남음), 배포 재시작은 장외에만(이미 규칙).

### B-4. AI 보조 비용

지금: 운영 env에 키가 없어 꺼져 있다. 설계 기본값은 계정당 하루 30회·월 300회·하루 30만·월 300만 토큰, 전역 하루 10달러 차단기, 동시 4건.

- 돈의 상한은 전역 차단기다. 사용자가 몇 명이든 **하루 10달러, 한 달 최대 약 300달러**를 넘지 못한다.
- 공개 때 달라지는 위험은 돈이 아니라 **몇 명(또는 가짜 계정)이 전역 예산을 다 써서 모두의 AI가 닫히는 것**이다.
- 권장 정책(Q7): 공개 때 켠다. 무료 한도를 하루 10회·월 100회로 낮춘다. 가입 뒤 24시간이 지난 계정만 쓴다(가짜 계정 대량 생성의 값을 올림). 전역 10달러는 유지하고 80% 경고(이미 있음)를 텔레그램으로 보낸다. 한도 덮어쓰기는 내부 경로로(A-5). 실제 시도당 비용은 켠 뒤 `ai_events`로 잰다.
- 사용자 본인 키(BYOK)는 ADR 0077의 다음 단계 그대로 둔다.

### B-5. 감시·알림·운영 문서

지금: `/internal/v1/health` 세 개, 수집기 유닛 실패 텔레그램. tikk-* 유닛 알림과 용량 80% 알림은 "아직 없다"(`multiuser-ops-checklist.md`).

- **`tikk-watch`**(systemd 타이머 1분, 기존 텔레그램 알림 스크립트 재사용): tikk-api·feed·gw·cloudflared 유닛 상태, api health 실패, 쓰기 점유율·대기 p99, DB·WAL 크기, 디스크 여유(15% 경고·10% 가입 중지), 마지막 스냅샷 나이(2시간 초과), 복제 지연, 가입 수가 상한의 80%, 동시 접속이 상한의 80%, AI 예산 80%. 같은 알림은 한 시간에 한 번.
- tikk-* 유닛에 `OnFailure=` 알림.
- **외부 감시**: 집 밖에서 `https://tikk.trading/api/server-mode`를 1분마다. 서버 PC가 통째로 죽으면 안에서 보내는 알림은 오지 않는다. 무료 가동 감시 서비스 하나(URL만 넘김) 또는 개발 PC 타이머.
- 사용자에게 보이는 상태: api에 닿지 못하면 지금의 중립 문구("주문을 보내지 않았습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.")를 그대로 쓴다. 별도 상태 페이지는 이번 범위 밖.
- **문서**: 새 `docs/api-store.md`(파일 위치·PRAGMA·내구성 등급·측정값·백업·복구·이전 절차). `multiuser-deploy.md`·`multiuser-ops-checklist.md`에서 Postgres 항목을 SQLite로 바꾸고 공개 단계표(100→1,000→10,000에서 잴 값)를 넣는다. ADR 새로 하나: "api 저장소는 프로세스 하나가 쥔 SQLite 파일이고 쓰기는 전역 직렬화다"(ADR 0006·0060·0077의 Postgres 서술을 고침).

---

## C. 구현 단계

### 트랙 표

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
|---|---|---|---|---|
| store | S1 SqliteStore(쓰기 작업자·묶음 확정 포함) + 기준 스키마 + 시험 전부 SQLite로 → S2 측정 예제(M1~M3)·health 저장소 통계·`docs/api-store.md` → S3 이전 도구·검증기·복구 도구 → S4 PgStore·MemoryStore·PG 마이그레이션 삭제 | S1: #1532 머지. S4: 운영 전환 + 5거래일, guard G2 | `crates/api/Cargo.toml`, `Cargo.lock`, `crates/api/src/store/**`, `crates/api/migrations/**`, `crates/api/migrations-sqlite/**`, `crates/api/src/bin/**`, `crates/api/examples/**`, `crates/api/src/main.rs`, `crates/api/src/settings.rs`, `crates/api/src/app.rs`(health 한 함수), `crates/api/tests/**`, `docs/api-store.md`, `docs/adr/**`, `docs/development-builds.md`, `scripts/test-dev.py` | 순차 |
| guard | G1 IP·계정별 쓰기 한도 + 가입 스위치·상한 내부 경로 + 약관 버전 기록 → G2 AI 공개 정책(한도·가입 24시간)·한도 내부 경로 | G1: store S1 | `crates/api/src/admission/**`(새 모듈), `crates/api/src/app.rs`, `crates/api/src/config.rs`, `crates/api/src/settings.rs`, `crates/api/src/error.rs`, `crates/api/src/script_assist/**`, `deploy/multiuser/api.env.example` | 순차, store와 병렬(겹침 2파일은 순서로 풂) |
| ops | O1 api.db 스냅샷·Litestream 설정(age 암호화)·유닛(StateDirectory, RestartSec) → O2 `tikk-watch` 타이머·알림·운영 문서 | O1: store S1. O2: store S2 | `deploy/backup`, `deploy/multiuser/tikk-api.service`, `deploy/multiuser/litestream.yml`, `deploy/systemd/tikk-watch*`, `deploy/multiuser-install`, `docs/multiuser-deploy.md`, `docs/multiuser-ops-checklist.md` | 순차, 다른 트랙과 병렬 |
| web | W1 개인정보처리방침·이용약관 정적 페이지, 랜딩·로그인 창·계정 메뉴 연결, 가입 중지·상한·429 문구, e2e | 없음(문구는 guard G1의 오류 코드와 맞춤) | `web/public/privacy.html`, `web/public/terms.html`, `web/public/legal-operator.json`, `TODO.md`, `web/src/features/landing/**`, `web/src/features/account/**`, `web/src/public-mode/**`, `web/e2e/legal.spec.ts`, `docs/ux-copy.md` | 병렬 |

- 트랙 사이 겹침은 store와 guard의 `crates/api/src/app.rs`·`crates/api/src/settings.rs` 두 파일뿐이다. store는 health 함수와 저장소 설정 줄만, guard는 한도·스위치 등록만 고친다. `--track-after`로 순서를 고정하고 겹침을 수용으로 선언한다. policy.toml `[hot]` 파일(`layout.ts`, `OrderWindow.tsx`, `tokens.css`, `crates/server/src/api.rs`·`http.rs` 등)은 어느 트랙도 건드리지 않는다.
- S1이 기준 스키마에 `service_settings`·약관 열과 그 저장소 메서드를 미리 넣어 guard가 `store/**`를 건드리지 않게 한다(이음매).

**승인 뒤 오케스트레이터가 실행할 선언**

```
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task public-open-sqlite \
  --land-after direct-feed-policy-opus \
  --track store:4 --track guard:2 --track ops:2 --track web:1 \
  --track-touch store=crates/api/Cargo.toml --track-touch store=Cargo.lock \
  --track-touch 'store=crates/api/src/store/**' --track-touch 'store=crates/api/migrations/**' \
  --track-touch 'store=crates/api/migrations-sqlite/**' --track-touch 'store=crates/api/src/bin/**' \
  --track-touch 'store=crates/api/examples/**' --track-touch store=crates/api/src/main.rs \
  --track-touch store=crates/api/src/settings.rs --track-touch store=crates/api/src/app.rs \
  --track-touch 'store=crates/api/tests/**' --track-touch store=docs/api-store.md \
  --track-touch 'store=docs/adr/**' --track-touch store=docs/development-builds.md --track-touch store=scripts/test-dev.py \
  --track-touch 'guard=crates/api/src/admission/**' --track-touch guard=crates/api/src/app.rs \
  --track-touch guard=crates/api/src/config.rs --track-touch guard=crates/api/src/settings.rs \
  --track-touch guard=crates/api/src/error.rs --track-touch 'guard=crates/api/src/script_assist/**' \
  --track-touch guard=deploy/multiuser/api.env.example \
  --track-touch ops=deploy/backup --track-touch ops=deploy/multiuser/tikk-api.service \
  --track-touch ops=deploy/multiuser/litestream.yml --track-touch 'ops=deploy/systemd/tikk-watch*' \
  --track-touch ops=deploy/multiuser-install --track-touch ops=docs/multiuser-deploy.md \
  --track-touch ops=docs/multiuser-ops-checklist.md \
  --track-touch web=web/public/privacy.html --track-touch web=web/public/terms.html \
  --track-touch web=web/public/legal-operator.json --track-touch web=TODO.md \
  --track-touch 'web=web/src/features/landing/**' --track-touch 'web=web/src/features/account/**' \
  --track-touch 'web=web/src/public-mode/**' --track-touch web=web/e2e/legal.spec.ts --track-touch web=docs/ux-copy.md \
  --track-after guard:1=store:1 --track-after store:4=guard:2 \
  --track-after ops:1=store:1 --track-after ops:2=store:2 \
  --accept-track-overlap 'store+guard=app.rs·settings.rs 두 파일의 등록 줄만 겹치고 track-after로 순서 고정'
```

`--land-after`의 작업 ID는 #1532의 원장 이름으로 맞춘다(여기서는 `direct-feed-policy-opus`로 적었다).

### 코드가 아닌 운영 작업(사용자 승인·수행)

| 순서 | 일 | 누가 | 앞 조건 |
|---|---|---|---|
| P1 | M2 서버 PC 측정(장 마감 뒤, 임시 파일) | 오케스트레이터, 승인 뒤 | S2 |
| P2 | **PG → SQLite 전환**(A-3 절차, 정지 5분 이내, 되돌리기 시한 다음 장 시작 전) | 오케스트레이터, **실행 전 사용자 확인** | S3, P1 통과, O1 |
| P3 | R2 버킷과 age 키 쌍 만들기(개인키는 오프라인 매체·개발 PC 비밀 저장소), 복구 연습 1회 | 사용자(버킷·키)·오케스트레이터 | P2 |
| P4 | UPS 설치 | 사용자 | Q5 |
| P5 | 운영 주체·보호책임자·연락 이메일 채우기(Q9) → Google 프로덕션 전환·브랜드 확인, 네이버 검수 요청 | 사용자 | W1 배포 |
| P6 | 가입 상한 100 → 1,000 → 10,000, 단계마다 측정. **Q9 값이 비어 있으면 100 이상으로 못 올린다** | 사용자 승인 | G1, O2, P5 |
| P8 | 운영자 서버 은퇴 userdata 트랙 시작 | 오케스트레이터 | S4 |
| P7 | 5거래일 무사고 확인 → S4 착수, PG 컨테이너 30일 뒤 삭제 | 오케스트레이터 | P2 |

### 남은 결정

Q1~Q8·Q10은 맨 위 결정 기록대로 닫혔다. 열린 것은 Q9(운영 주체·보호책임자·연락 이메일) 하나이고 공개 차단 조건이다.

참고(비차단): Google 범위가 ADR 0059 본문(`openid`만)과 코드(`openid profile email`)가 다르다. 처리방침은 코드 기준으로 썼다. 이메일을 실제로 쓰는 화면이 없다면 받지 않는 쪽이 네이버 검수와 고지가 가벼워진다.
