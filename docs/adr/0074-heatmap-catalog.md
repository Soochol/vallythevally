# 히트맵 추천 테마는 `tikk-api`의 버전 붙은 싱글톤 카탈로그로 두고 개인 문서로 복사해 쓴다

공개 모드(`tikk.trading`)의 새 사용자는 히트맵을 열면 비어 있는 화면을 만난다. 운영자가 매일 정리하는 테마 묶음(51개 테마, 469종목, 약 8.4 KB)을 로그인한 사용자에게 **추천 테마**로 내주되, 운영자의 편집 중간 상태가 노출되거나 카탈로그 갱신이 사용자 개인 테마를 덮어쓰지 않아야 한다.

## 정한 것

- **`tikk-api` 저장소([ADR 0084](0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md))에 싱글톤 `heatmap_catalog`과 덧붙이기 전용 `heatmap_catalog_versions`를 둔다.** `crates/api/migrations-sqlite/0001_baseline.sql`이 두 표와 `heatmap_catalog_versions`의 수정·삭제 차단 트리거를 만든다. `crates/api/migrations-sqlite/0012_heatmap_catalog_reasons.sql`은 `heatmap_catalog_versions`에 종목별 사유 JSON(`reasons`, 사유 문장과 선택적인 `https://` 기사 출처) 컬럼을 추가하며 수정·삭제 차단 트리거를 그대로 유지한다. 이전에 게시된 버전은 빈 사유 목록으로 둔다. 게시는 쓰기 직렬화 안에서 `base_version`을 검증한 뒤 싱글톤 upsert, 이력 insert, 세션 경로 시 `audit_log`(`AuditEvent::HeatmapCatalogPublished`) 기록을 한 번에 확정한다. 운영자 계정이 삭제돼도 `ON DELETE SET NULL`로 카탈로그와 이력은 남는다.
- **정본은 운영자 작업 공간과 게시된 카탈로그로 나눈다.** 운영자의 큐레이션 작업 공간은 운영자 계정의 `heatmap_themes/main` 문서이고(`/internal/v1/heatmap/workspace`, 계정은 `TIKK_API_CATALOG_WORKSPACE`), `scripts/themes.py`가 이를 읽고 쓴다. 사용자가 보는 정본은 명시적으로 게시한 스냅샷이다. 서버가 카탈로그 게시 시점에 사용자 개인 문서를 직접 바꾸는 자동 동기화는 두지 않는다.
- **사용자는 카탈로그를 복사해 자기 `heatmap_themes/main` 문서에 저장한다.** 복사한 테마에는 새 id를 부여하며, 기본 상태에서는 그 뒤로 카탈로그와 개인 문서가 끊긴다. 카탈로그 게시는 어떤 계정의 `documents` 행이나 `document_seq`도 직접 바꾸지 않는다. 다만 로그인한 사용자가 클라이언트 측 **자동 업데이트**를 켜면(기본 꺼짐, 켜짐 여부와 마지막 적용 버전은 UI 상태 문서에 저장) 브라우저가 화면을 열 때와 5분마다 `/v1/heatmap/catalog/changes`를 조회해 서버에서 바뀐 차이만 자기 `heatmap_themes/main`에 합친다. 합칠 때 사용자가 뺀 항목은 되살리지 않고 사용자가 정한 순서는 유지한다.
- **로그인하지 않은 시장 화면은 판으로만 읽는다.** `/api/heatmap/board?source=recommended`는 게시된 최신 카탈로그로 판을 만들어 로그인 없이 내준다. 카탈로그 문서, 종목별 사유, 버전 사이 변경분은 열지 않는다.
- **카탈로그 문서 읽기는 로그인 세션 필수(`401`), `ETag: "c<version>"`과 `If-None-Match` `304`를 지원한다.** 아직 게시 전이면 `version: 0`, `updatedAtMs: 0`, `themes: []`를 돌려준다. `GET /v1/heatmap/catalog`는 PK 한 행 조회이므로 별도 메모리 캐시를 두지 않는다.
- **버전 사이 변경분은 `GET /v1/heatmap/catalog/changes?since=<version>`으로 내준다.** 로그인 세션이 필수(`401`)이며, `since` 버전과 최신 버전 사이에서 순수하게 추가·삭제·변경된 테마와 그 구간에 쌓인 종목별 사유를 돌려준다.
- **쓰기는 두 경로로 분리한다.**
  - 웹 운영자: `PUT /v1/heatmap/catalog`. 출처·JSON 검사 → 로그인 세션 → `TIKK_API_CATALOG_EDITORS`(base64url `AccountId` 허용 목록, 미포함 시 `403 catalog_forbidden`) → 160 KiB 한도 → `server::shared_reads::check_heatmap_themes` → `base_version` 낙관적 잠금(`409 version_conflict` + `CatalogConflict`). `SessionView.catalog_editor`는 UI 표시용이며 서버는 쓰기마다 권한을 다시 확인한다.
  - CLI: `GET`/`PUT /internal/v1/heatmap/catalog`. `Authorization: Bearer <TIKK_API_CATALOG_TOKEN>`(미설정 시 `404`, 불일치 시 `401`). `TIKK_API_INTERNAL_TOKEN`과 같은 값이면 기동을 거절해 게이트웨이 감사·모으기 실행 권한과 키를 분리한다. `/internal/*`은 원본 Caddy에서 공개 호스트 404다. 이력에는 `via='cli'`, `published_by=NULL`로 남긴다.
- **개인 `heatmap_themes` 문서 쓰기에도 같은 모양 검증을 건다.** `tikk-api`의 `documents::mutate`는 `DocumentKind::HeatmapThemes` PUT 시 `server::shared_reads::check_heatmap_themes`를 통과하지 못한 본문을 `400 invalid_request`로 거절한다. 잘못된 본문이 저장돼 `/api/heatmap/board`가 계속 실패하는 막다른 상태를 막는다.
- **카탈로그는 `tikk-api` 공용 정문만 제공한다.**

## 따져 본 다른 길

| 길 | 버린 까닭 |
|---|---|
| 공용 자료 폴더(`shared_data`)에 파일로 게시한다 | [ADR 0043](0043-collector-makes-shared-data-and-the-server-only-reads-it.md)은 공용 자료를 수집 데몬만 쓰고 서버는 읽기만 하도록 정한다. 웹 게시·권한·충돌·감사 경로를 따로 만들어야 한다 |
| 운영자 작업 공간을 사용자에게 그대로 읽힌다 | 운영자의 편집 중간 상태가 사용자에게 그대로 보인다 |
| `TIKK_API_INTERNAL_TOKEN`을 CLI 게시 토큰으로 재사용한다 | 내부 토큰은 게이트웨이 감사와 모으기 실행 경로까지 열므로, 테마 게시용 셸 환경에 꺼내 두면 권한 범위가 과도하게 넓어진다 |
| `provider:subject`로 웹 편집자를 지정한다 | `tikk-api` 세션 레코드에는 `subject`가 없어 요청마다 추가 DB 조회가 든다. `AccountId`(base64url) 집합이면 세션에서 바로 O(1) 조회한다 |
| 카탈로그 갱신 시 서버가 사용자 개인 문서를 자동 동기화한다 | 사용자가 직접 고친 테마와 충돌하며 모든 계정 문서를 순회하는 팬아웃 비용이 생긴다. 대신 **자동 업데이트**를 켠 브라우저만 변경분을 가져와 자기 문서에 합친다 |
