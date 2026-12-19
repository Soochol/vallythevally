# 주식 모으기 기능을 없앤다

주식 모으기는 데스크톱 앱에서만 열리는 페이지였고, 앱이 켜져 있는 동안 엔진 워커가 서명된 규칙 문서로 실행했다([ADR 0052](0052-stock-accumulation-runs-in-the-server-scheduler.md)). 브라우저에는 이 페이지가 없었다. 이 기능을 페이지, 엔진, 서버 경로, 저장 자료까지 모두 없앤다. 데스크톱 앱과 브라우저는 같은 페이지 목록을 보인다.

## 정한 것

- **코드.** `accumulate-core`·`accumulate-wasm` crate, `/v1/accumulate/*` 경로, 모으기 페이지와 휴대폰 "내 것" 탭의 모으기 구획, 엔진 워커의 모으기 모듈, 로그아웃 확인의 모으기 중단 안내를 없앤다. `DocumentKind`에 `accumulate_rules`가 없다.
- **서버 자료.** `crates/api/migrations-sqlite/0008_drop_accumulate.sql`이 `accumulate_rules` 문서를 지우고, 계정의 문서 수·바이트·`purged_through_seq`를 맞추고, `accumulate_leases`·`accumulate_claims`·`accumulate_runs` 표를 지운다.
- **감사 기록은 남긴다.** 감사 기록은 해시 사슬이라 지울 수 없다. `accumulate_lease`·`accumulate_run` 사건은 `AuditEvent`에서 빠지고, 사슬 검증(`crates/contract/src/audit.rs`의 `verify_chain`)은 사건 본문을 해석하지 않고 `seq`만 읽는다. 내부 주문 조회는 해석하지 못하는 기록을 건너뛴다.
- **브라우저 자료.** 금고 IndexedDB의 옛 `accumulateState` 레코드는 주문 데스크가 열릴 때 지운다(`web/src/vault/engine/orderDesk.ts`).
- **셋업 묶음.** 옛 묶음의 `accumulate_rules` 항목은 지원하지 않는 문서 종류로 보존만 하고 쓰지 않는다.

## 받아들인 위험

- 저장해 둔 모으기 규칙과 실행 이력은 되살릴 수 없다.
