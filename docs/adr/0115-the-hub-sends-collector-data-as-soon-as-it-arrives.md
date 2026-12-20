# 허브는 수집기에서 받은 시세를 받는 즉시 구독자에게 보낸다

허브(`feed-hub`)는 수집기에서 받은 시세를 100ms 주기로 묶어 보냈다. 묶음을 기다리느라 평균 50ms, 최대 100ms가 더해져, 키 없는 사용자처럼 허브로 실시간을 받는 화면이 직결보다 늦었다. 키 사용자의 직결 엔진은 키움 프레임마다 바로 화면에 넘기므로(`crates/engine-wasm/src/market_wire.rs`), 화면은 이미 그 빈도를 받는다.

## 정한 것

- **받는 즉시 보낸다.** 허브 작업(`spawn_hub`, `crates/feed-hub/src/server.rs`)은 수집기 이벤트를 받으면 이미 와 있는 이벤트를 모두 합쳐 `INGEST_DRAIN`개까지 꺼낸 뒤 `Hub::flush_ready`(`crates/feed-hub/src/hub.rs`)로 바뀐 스트림만 봉인해 그 스트림의 구독자에게 넣는다. 새 구독의 스냅샷도 구독을 받은 자리에서 바로 넣는다.
- **몰릴 때만 묶인다.** 한 번에 꺼낸 체결은 프레임 하나가 되고, 호가·현재가처럼 최신 값만 쓰는 채널은 마지막 값만 간다. 연결마다 보내는 작업은 쌓인 프레임을 `WRITES_PER_FLUSH`개까지 소켓 버퍼에 담고 한 번에 내보낸다.
- **100ms 정기 flush(`UPKEEP_INTERVAL`)는 관리용으로 남긴다.** 보낼 함이 상한(`outbox_bytes`)을 넘은 연결은 즉시 경로가 건너뛰고 정기 flush가 따라잡게 한다. 느린 연결 끊기(`slow_flushes`), 안 쓰는 스트림 정리(`idle_flushes`), 수요 보고는 정기 flush 횟수로 센다.

## 받아들인 위험

- 보내는 프레임 수가 늘어 서버 PC의 CPU와 올려 보내는 대역폭이 는다. 장중 부하는 `GET /v1/ops/status`의 `hub` 칸과 서버 PC 지표로 본다.
- 즉시 경로는 바뀐 스트림마다 모든 연결을 훑는다. 연결 상한(`DEFAULT_MAX_CONNECTIONS`) 안에서는 감당하고, 넘치면 스트림별 구독자 색인을 둔다.

## 고려한 대안

- **주기만 20~30ms로 줄이기.** 고정 지연이 남고, 바뀐 것이 없어도 모든 연결과 구독을 자주 훑는다.
- **정기 flush를 없애고 즉시 경로만 두기.** 밀린 연결은 그 스트림이 다시 바뀌어야 따라잡으므로, 호가처럼 뜸해진 스트림의 마지막 값을 놓친다.

## 이 ADR이 고치는 것

- [ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md) "키 없는 사용자"의 0.1초 묶음은 받는 즉시 보내는 것으로 바뀐다.
