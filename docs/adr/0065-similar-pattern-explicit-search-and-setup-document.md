# 유사 패턴은 명시적으로만 다시 찾고, 저장 패턴은 특징 열을 보관하는 셋업 문서다

2026-12-02 유사 패턴 창 UI/UX 최종 설계를 확정하면서 작업 영역 창 `similar`의 검색 경계와 내 패턴 라이브러리 저장 방식을 정한다. 셋업 문서와 동기화 규칙은 [ADR 0024](0024-setup-storage-and-sync.md), 전략 문서의 선례는 [ADR 0062](0062-strategy-is-python-subset-code-stored-as-a-setup-document.md), 경로 명세는 [`docs/pattern-api.md`](../pattern-api.md)를 따른다.

## 정한 것

### 명시적 검색만 기준을 바꾼다

- 유사 패턴 창은 연동된 차트의 종목이나 날짜가 바뀔 때 자동으로 다시 찾지 않는다.
- 검색 기준이 바뀌는 경로는 사용자가 명시적으로 실행한 차트 구간 끌기, 최근 5봉으로 찾기, 저장된 패턴 불러오기, 이전 검색 되돌리기뿐이다.
- 덕분에 사용자가 사례를 눌러 차트로 이동하고 다른 종목·주기·관심종목을 둘러본 뒤에도 검색 목록, 커서(`CaseKey`), 스크롤, 필터, 북마크를 그대로 복귀한다.

### 셋업 문서 `similar_pattern`

- 셋업([ADR 0024](0024-setup-storage-and-sync.md))에 여덟 번째 종류 `similar_pattern`을 더한다. 레이아웃·드로잉·전략처럼 id마다 문서 하나다.
- 본문은 `{ name, memo, tags, ref, filters, bookmarks, snapshot, savedLastDay }`다.
  - `ref`는 기준 날짜를 다시 읽지 않고 저장 시점의 ATR 정규화 특징 열(`features`, 3~15봉), 추세 프레임(`frame`), 미리보기 봉(`bars`)을 함께 보관한다. 수정주가 보정이나 상장폐지 뒤에도 같은 모양으로 다시 찾고 미리보기를 그린다.
  - `snapshot`은 불러오기 즉시 보여줄 저장 당시 상위 30건 요약과 축약 미니 봉(`miniBars`)을 담는다.
- 문서 본문 한도는 `JSON_LIMIT`(64KB), 계정당 개수 상한은 200개(`MAX_SIMILAR_PATTERNS`)다.
- 커넥터와 서버는 저장 시 봉 수(3~15), 특징 열 길이와 유한성, 닫힌 필터 열거값, 이름·메모·태그 길이와 개수를 검증한다. 계정 서버는 기존처럼 본문을 해석하지 않고 종류·id·크기·개수 상한만 검사한다.
- 로그인하지 않은 사용자는 브라우저 `localStorage`를 대체 저장소로 쓰고, 로그인하면 계정으로 한 번에 옮길 수 있다.
- `DocumentKind`는 닫혀 있고 이전 계정 서버는 모르는 종류를 거절한다. 계정 서버를 먼저 배포하고 커넥터·서버를 뒤에 배포한다. 종류 개수를 고정한 시험은 여덟으로 바뀐다.

## 멀티유저 연결(2026-12-05)

- 검색 `POST /api/patterns/similar`는 공용 읽기(`shared-reads`)에 스크리너 사본과 함께 마운트한다. 소유자는 계정(`ReadAccount`)이라 계정마다 취소 레인이 갈리고, 동시 4건(`CONCURRENT_RUNS`)·인덱스 직렬 생성·5초 한도는 그대로다.
- 전 종목 계산이라 `api`의 `read_limit.rs`에 읽기 묶음 `PatternSearch`를 따로 둔다. 계정마다 몰아 4건, 분당 8건씩 채우고 넘으면 `429 kiwoom_unavailable`(`rate_limited`, `Retry-After`, `retryAt`)이다. 공개 리스너는 `Bundle::PatternSimilar`와 `VALLY_PUBLIC_PATTERN_SIMILAR_ACCOUNT_PER_MINUTE`(기본 8)로 같은 한도를 건다.
- 저장 패턴은 계정 서버 `DocumentKind::SimilarPatterns`(`similar_patterns`)다. id는 레이아웃과 같은 규칙, 본문은 64KB, 살아 있는 문서는 계정당 200개(`MAX_SIMILAR_PATTERNS`)까지다. 지운 문서를 되살릴 때도 센다. 마이그레이션 `0010_similar_patterns.sql`이 `documents_kind_check`를 넓힌다. 웹 공개 모드는 `/api/setup/similar-patterns`를 `/v1/documents/similar_patterns` 어댑터로 잇는다.

## 버린 안

- **연동 차트를 따라 자동 재검색.** 사례를 보려고 차트를 옮기거나 다른 종목을 잠깐 확인하는 순간 검색 목록과 커서가 사라진다.
- **브라우저 `localStorage` 단독 저장.** 다른 PC와 데스크톱 앱에서 패턴 라이브러리를 이어 쓸 수 없다.
- **싱글턴 문서 하나에 패턴 배열 전체 저장.** 패턴 하나를 고칠 때 전체를 덮어쓰고 충돌 단위가 지나치게 커진다.
- **날짜 참조만 저장하고 매번 원봉을 다시 읽기.** 상장폐지·수정주가 보정 시 기준 모양이 바뀌거나 불러오기가 실패한다.
