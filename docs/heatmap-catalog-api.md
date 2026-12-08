# 히트맵 추천 테마(서버 공용 카탈로그) API

운영자가 큐레이션한 테마 묶음을 `tikk-api`에 버전 붙은 게시 스냅샷으로 두고, 로그인한 사용자가 자기 개인 `heatmap_themes/main` 문서로 복사해 가져오는 계약이다. 카탈로그를 갱신해도 사용자의 개인 문서는 바뀌지 않는다.

타입 원천은 `crates/contract/src/heatmap_catalog.rs`와 생성 TypeScript 파일(`web/src/api/generated/contract/`)이다.

## 데이터 모양

### `HeatmapCatalog`

```json
{
  "version": 1,
  "updatedAtMs": 1796305741275,
  "themes": [
    { "id": "t-0123456789abcdef", "name": "반도체", "symbols": ["005930", "000660"] }
  ]
}
```

- 아직 한 번도 게시되지 않았으면 `version`은 `0`, `updatedAtMs`는 `0`, `themes`는 `[]`다.
- `themes[].id`는 운영자 문서의 id를 그대로 보존한다. 웹이 사용자 문서로 복사할 때는 새 id를 만든다.

### `HeatmapCatalogPublish`

```json
{
  "baseVersion": 1,
  "themes": [
    { "id": "t-0123456789abcdef", "name": "반도체", "symbols": ["005930", "000660"] }
  ],
  "note": "12월 정리"
}
```

- 모르는 필드는 거절한다(`deny_unknown_fields`).
- 본문 크기 한도는 `DocumentKind::HeatmapThemes`와 같은 160 KiB(`163,840`바이트)다.
- `themes`는 `server::shared_reads::check_heatmap_themes` 규칙(테마 100개, 테마당 종목 60개, 이름 앞뒤 공백 없이 1~40자, id·이름·테마 내 종목 중복 불가, 지수 불가)을 따른다.
- `note`는 선택이며, 앞뒤 공백을 뺀 값이 비면 저장하지 않는다. 길이는 40자까지다.

### `CatalogConflict`

```json
{
  "code": "version_conflict",
  "latest": {
    "version": 2,
    "updatedAtMs": 1796305800000,
    "themes": []
  }
}
```

## 공개 경로

### `GET /v1/heatmap/catalog`

- 인증: 로그인 세션 쿠키 필요. 비로그인은 `401 unauthorized`.
- 응답: `200 OK` + `HeatmapCatalog`, `ETag: "c<version>"`, `Cache-Control: no-store`.
- 조건부 요청: 요청의 `If-None-Match`가 현재 `ETag`(`"c<version>"`, 약한 태그 `W/"c<version>"` 또는 쉼표 목록 포함)와 일치하면 본문 없이 `304 Not Modified`와 `ETag`를 돌려준다.

### `PUT /v1/heatmap/catalog`

웹 운영자가 자기 세션으로 카탈로그를 게시한다.

1. 출처·형식 검사: `Origin`이 `TIKK_API_PUBLIC_ORIGIN`과 다르면 `403 forbidden`, `Content-Type`이 `application/json`이 아니면 `415 unsupported_media_type`.
2. 세션 검사: 비로그인은 `401 unauthorized`.
3. 권한 검사: 계정이 `TIKK_API_CATALOG_EDITORS`에 없으면 `403 catalog_forbidden`("추천 테마를 게시할 권한이 없습니다").
4. 본문 파싱·검증: 160 KiB 초과 시 `413 payload_too_large`, JSON·`note`·`check_heatmap_themes` 실패 시 `400 invalid_request`.
5. 낙관적 잠금: 저장된 `version`과 `baseVersion`이 다르면 `409 Conflict` + `CatalogConflict`.
6. 성공: `200 OK` + 새 `HeatmapCatalog`, `ETag: "c<version>"`. 이력 표(`via='session'`, `published_by=계정 ID`)와 해당 계정의 `audit_log`(`HeatmapCatalogPublished`)를 한 트랜잭션으로 기록한다.

## 내부 경로 (CLI)

`/internal/*`는 공개 호스트에서 404로 차단되며 원본 서버 루프백에서만 접근한다.

### `GET /internal/v1/heatmap/catalog`

- 인증: `Authorization: Bearer <TIKK_API_CATALOG_TOKEN>`.
- `TIKK_API_CATALOG_TOKEN`이 설정되지 않았으면 `404 not_found`, 토큰이 맞지 않으면 `401 unauthorized`.
- 응답: `200 OK` + `HeatmapCatalog`, `ETag: "c<version>"` (`If-None-Match` 일치 시 `304 Not Modified`).

### `PUT /internal/v1/heatmap/catalog`

- 인증: `GET /internal/v1/heatmap/catalog`와 같다.
- 요청 본문·검증·409 응답: `PUT /v1/heatmap/catalog`와 같다.
- 성공: `200 OK` + 새 `HeatmapCatalog`, `ETag: "c<version>"`. 이력 표에 `via='cli'`, `published_by=NULL`로 기록하며 계정 감사 체인에는 남기지 않는다.

### `GET`·`PUT /internal/v1/heatmap/workspace`

CLI의 작업 공간이다. `TIKK_API_CATALOG_WORKSPACE` 계정의 `heatmap_themes/main` 문서를 읽고 쓴다.

- 인증: 카탈로그 내부 경로와 같다. `TIKK_API_CATALOG_WORKSPACE`가 없으면 `404 not_found`.
- `GET`: `200` + 문서(`StoredDocument`). 아직 없으면 `404 document_not_found`.
- `PUT`: 본문 `{readVersion, body}`(`DocumentWrite`). 계정 문서 경로 `PUT /v1/documents/heatmap_themes/main`과 같은 테마 검사, 버전 충돌(`409 version_conflict`·`document_gone`), 문서 순번과 변경 알림을 탄다.

### `GET /internal/v1/symbols?q=`·`GET /internal/v1/symbols/{code}`

공용 읽기의 `GET /api/symbols`·`GET /api/symbols/{code}`와 같은 답이다. 오류 본문만 다른 내부 경로처럼 평탄한 `{"code", "message"}`다. 인증은 카탈로그 내부 경로와 같고, 공용 읽기가 꺼져 있으면 `404 not_prepared`다.

## 세션 응답과 설정

- `GET /v1/session`(및 `POST /v1/device-key`)의 `SessionView`는 `catalogEditor: boolean`을 포함한다. 서버는 `PUT /v1/heatmap/catalog`에서 권한을 매번 다시 검사하며 이 값은 UI 표시용이다.
- `TIKK_API_CATALOG_EDITORS`: 쉼표로 구분한 base64url `AccountId` 목록. 형식이 틀린 항목이 있으면 기동을 거절한다. 비우면 웹 게시를 막는다.
- `TIKK_API_CATALOG_TOKEN`: 공백 없는 32자 이상 전용 토큰. `TIKK_API_INTERNAL_TOKEN`과 같으면 기동을 거절한다. 비우면 위 내부 경로가 모두 `404`를 돌려준다.
- `TIKK_API_CATALOG_WORKSPACE`: 작업 공간 계정의 base64url `AccountId` 하나. `TIKK_API_OPERATORS`나 `TIKK_API_CATALOG_EDITORS`에 없는 계정이면 기동을 거절한다.
