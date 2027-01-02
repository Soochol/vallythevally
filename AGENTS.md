# 저장소 규칙

- 도메인 용어는 [`GLOSSARY.md`](GLOSSARY.md), 관련 설계 결정은 [`docs/adr/`](docs/adr/)를 따른다.
- Rust는 주변 코드의 서식을 유지한다. `cargo fmt`는 실행하지 않는다.
- 새 코드는 이름과 타입으로 뜻을 드러내고, 주석 줄은 쓰지 않는다.
- 비밀값은 커밋하거나 이슈·PR·댓글에 기록하지 않는다.
- 키움 시험은 주입한 합성 transport·세션을 사용한다. 실제 키움은 호출하지 않는다.
- 합성 자료로 확인할 수 없는 키움 동작은 모의투자(`mockapi.kiwoom.com`)로 손으로 확인해도 된다. 모의 키는 프리뷰 서버가 쓰므로 그 서버를 거치고, 같은 키로 토큰을 따로 받지 않는다. 결과에는 "모의에서 확인"이라고 적는다. 절차는 [`docs/kiwoom-mock-trading.md`](docs/kiwoom-mock-trading.md)를 따른다.
- 부하·타이밍 재현은 지연 주입·가짜 시계 같은 결정적 방법이나 그 실행에만 거는 제한으로 한다. 무한 루프, `stress` 도구, 같은 시험을 여러 벌 동시에 돌리는 식으로 PC 전체에 부하를 걸지 않는다. 수단은 [`docs/e2e-tests.md`](docs/e2e-tests.md)와 [`docs/development-builds.md`](docs/development-builds.md)를 따른다.
- 큰 빌드 출력과 임시 파일은 작업 폴더 안에 둔다.
- 메인 폴더(`git worktree list`의 첫 줄)는 항상 `main`에 두고 읽기만 한다. 조사 전에는 `git pull --ff-only`로 맞추고, 다른 브랜치는 전환하지 않고 `git show`·`git diff`로 읽는다.
- 메인 폴더에서 시작한 세션은 파일을 고치기 전에 `.claude/worktrees/<이름>`에 worktree를 만들어 옮긴다. `cargo clean`이 지우는 `target` 안에는 새로 만들지 않는다.
- PR은 `queue` 라벨을 붙여 머지 큐로 머지한다. 큐는 최신 main과 합쳐 CI(`ci-ok`)를 다시 돌린 뒤 머지하고, 합친 파일이 PR CI가 통과한 것과 같으면 바로 머지한다. main에 직접 push하지 않는다.
- 저장소 문서에는 지금 코드와 운영이 그런 것만 적는다. 누가 언제 승인했는지 같은 경위와 PR·리뷰 번호는 적지 않는다. 결정의 이유는 ADR에 적는다.
- 코드에서 읽어 낼 수 있는 경로·형식·구조 설명 문서는 만들지 않는다. `docs/`에는 작업 규칙, 운영 절차, 외부 사실, 코드가 읽는 문서만 둔다. 문서에서 동작을 가리킬 때는 코드 위치를 적는다.
- 설계·계획·리뷰·작업 상태 문서와 UI·UX 제안은 저장소에 두지 않는다.
- UI·UX 제안은 외부 자원 없이 혼자 열리는 HTML 한 파일(`proposal.html`)로 만들고, 보고와 답변에는 그 파일을 `file://` 절대 경로 링크로 준다.

## 개발 문서

- Rust 빌드·시험·배포 작업 전 [`docs/development-builds.md`](docs/development-builds.md)를 읽는다.
- 데스크톱 앱(`desktop/`) 작업 전 [`docs/desktop-builds.md`](docs/desktop-builds.md)를 읽는다.
- 웹 검사·E2E·브라우저 진단 작업 전 [`docs/web-checks.md`](docs/web-checks.md)를 읽는다.
- e2e 시험을 쓰거나 고치기 전 [`docs/e2e-tests.md`](docs/e2e-tests.md)를 읽는다.
- `web/`의 모양(색·간격·글자·반경·부품)을 바꾸기 전 [`docs/design/ui-scale.md`](docs/design/ui-scale.md)를 읽는다.
- 화면에 보이는 문구를 쓰거나 고치기 전 [`docs/ux-copy.md`](docs/ux-copy.md)를 읽는다.
- 히트맵 테마를 넣고 빼거나 고치기 전 [`docs/heatmap-themes-cli.md`](docs/heatmap-themes-cli.md)를 읽는다. 테마는 그 CLI로만 바꾼다.
- `web/`를 고치는 작업은 관련 e2e spec을 돌려 통과를 확인한다. 개발 중과 PR 전에는 `python3 scripts/web.py e2e --changed`를 쓴다. 전체 e2e는 배포 전 수동으로 돌린다. 고르는 기준은 [`docs/web-checks.md`](docs/web-checks.md)를 따른다.
