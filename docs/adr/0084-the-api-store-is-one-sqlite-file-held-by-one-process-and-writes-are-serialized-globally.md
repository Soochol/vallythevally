# api 저장소는 프로세스 하나가 쥔 SQLite 파일이고 쓰기는 전역 직렬화다

사용자가 2026-12-07 "누구나 가입, api DB는 SQLite로 단순화" 설계를 승인했다(설계: `handoffs/public-open-sqlite/design.md`). `api` DB를 읽고 쓰는 프로세스는 `tikk-api` 하나다. 게이트웨이와 테마 CLI는 HTTP로 들어오고, 수집기·`vally-server`·`account-server`는 각자 파일을 쓴다. 따로 띄우는 DB 서버가 사 주는 것이 없으므로 [ADR 0060](0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md)의 "저장은 Postgres"와 [ADR 0077](0077-ai-assist-runs-on-an-operator-key-with-an-atomic-usage-ledger.md)의 "원장(Postgres)"을 이 결정으로 바꾼다. 서버가 한 대일 때 SQLite를 쓴다는 [ADR 0006](0006-user-data-in-sqlite.md)의 근거를 계정 서비스에도 적용한다.

## 정한 것

### 파일 하나, 프로세스 하나

- `TIKK_API_DB_PATH`(절대 경로)가 저장 파일이다. 폴더는 `0700`, 파일은 `0600`으로 만든다. WAL 모드이고 스키마는 `crates/api/migrations-sqlite/`의 STRICT 표다.
- `api`를 여러 대로 늘리려면 저장소를 먼저 다시 정한다.

### 쓰기는 작업자 하나가 차례로 한다

- 쓰기 연결은 하나이고, 모든 쓰기는 그 연결을 쥔 작업자의 줄을 지난다. 읽기는 따로 둔 읽기 전용 연결 8개가 한다.
- 줄에 이미 쌓인 작업은 한 트랜잭션(`BEGIN IMMEDIATE`)으로 묶고 작업마다 `SAVEPOINT`를 둔다. 한 작업의 거절·오류·패닉은 그 작업만 되돌린다. 응답과 문서 변경 알림은 `COMMIT` 뒤에 나간다. 확정이 실패하면 묶음의 모든 작업이 실패한다.
- 묶음은 작업 64개나 20ms에서 끊는다. 계정 삭제처럼 긴 작업은 홀로 돈다. `TIKK_API_DB_GROUP_COMMIT=off`면 작업 하나가 트랜잭션 하나다.
- 계정 행 잠금과 AI 원장의 잠금 순서는 전역 직렬화가 대신한다. 조건 확인과 갱신은 같은 작업 안에서 한다.

### 내구성 등급은 둘이다

- 기본은 `synchronous=FULL`이다. 응답을 받은 주문 의도·결과·감사·문서는 전원이 나가도 남는다.
- 다시 만들 수 있는 것만 `NORMAL`이다: 키 사용자 박동, 세션의 마지막 사용 시각과 만료 세션 삭제, 거절 감사 표시, 만료 청소. 묶음에 `FULL` 작업이 하나라도 있으면 묶음 전체가 `FULL`이다.

### 체크포인트는 확정 길 밖에서 한다

- 쓰기 연결의 자동 체크포인트를 끄고, 다른 연결이 1초마다 `wal_checkpoint(PASSIVE)`를 돌린다.

## 받아들인 것

- 쓰기 처리량은 코어 수로 늘지 않는다. 묶음 확정으로 `fsync` 수를 줄인다.
- 사람이 DB를 직접 고칠 때(ADR 0077의 `ai_limits`)는 쓰기 잠금을 짧게 잡아야 한다. 5초 넘게 잡으면 서버의 쓰기가 오류가 된다.
- 옮겨 가는 동안에는 Postgres 저장소가 함께 있다. 운영 전환과 안정 확인이 끝나면 지운다.
