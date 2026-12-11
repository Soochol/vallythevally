# 키움 정기 단절 시간

키움이 공지한 정기 단절 시간이다. 이 시간에는 REST API를 쓸 수 없고 WebSocket 연결이 끊긴다. 2026-12-05에 사용자가 키움 안내문을 그대로 전해 기록했다.

| 요일 | 시간(KST) |
|---|---|
| 월요일 ~ 토요일 | 07:50 ~ 07:55 |
| 일요일 | 05:00 ~ 05:15 |

키움 안내 원문: "위 시간에 REST API사용불가 및 웹소켓 접속 단절이 발생합니다. 따라서 웹소켓의 경우 접속 단절 시간에 발생하는 연결 끊김은 정상 종료이며, close이벤트를 통한 재연결 로직 구현을 권장 드립니다."

## 이 저장소가 다루는 방식

- 이 시간의 WebSocket 끊김은 정상 종료다. 끊긴 뒤 다시 연결한다.
- 수집기는 07:55에 자식을 띄우고 실시간을 등록한다([ADR 0025](adr/0025-collector-stores-closed-days-for-the-app.md), [ADR 0026](adr/0026-collector-supervisor-collects-common-and-preferred-stocks.md)).
- 끊겼던 구간은 다시 연결한 뒤 조회해서 덮어쓴다([ADR 0003](adr/0003-market-data-is-a-cache.md)).
- 이 시간 동안 REST가 실패하거나 점검 페이지를 주면 상류 장애 관문이 관측으로 닫고 스스로 다시 연다([ADR 0078](adr/0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)). 시간표로 미리 닫지 않는다. 키움 점검 시간은 바뀔 수 있기 때문이다.
- 시간표는 관측한 실패에 이름표를 붙이는 데만 쓴다. 앞뒤 60초 여유를 둔 창 안에서 `Down`이 될 실패는 `Paused`(원인 `Scheduled`)이고 알림·배너를 띄우지 않는다. 창이 끝나는 시각(앞뒤 여유 포함)에 확인 대기를 첫 칸으로 되돌려 바로 확인하고, 창 끝 + 2분 뒤에도 실패하면 `Down`이다. 시간표가 틀려도 알림이 2분 늦을 뿐이다([ADR 0089](adr/0089-broker-health-is-judged-per-capability-from-evidence-in-one-place.md)).
- 이 시간표를 근거로 새 동작을 만들 때는 공지가 바뀌었는지 먼저 확인한다. 시간표 밖의 임시 점검(예: 2026-12-05 토요일 아침의 HTML 점검 페이지)도 있다.
