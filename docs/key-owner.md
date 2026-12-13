# 키 주인 표

한 증권사 키를 지금 어느 자리(웹 엔진 워커, 앱 개인 엔진, 게이트웨이)가 쓰는지 `api`가 하나로 정한다. 키움 토큰은 키당 하나만 살아 있어(`TokenPolicy.single_live`) 두 기기가 같은 키로 발급하면 서로의 토큰을 무효로 만든다. 이 표가 그것을 막는다. 이 문서의 범위는 표와 경로이고, 엔진·게이트웨이가 부르는 일은 뒤 단계가 한다.

## 규칙

- 키는 지문으로만 다룬다. 앱키·시크릿·토큰은 `api`로 오지 않는다. 지문은 클라이언트가 만든 64자 소문자 hex(SHA-256)이고 `api`는 모양만 검사한다. 계약에는 지문을 만드는 함수가 없다.
- 표의 기본 키는 (증권사, 키 지문)이다. 계정이 아니다. 같은 키를 두 계정에서 써도 주인은 하나다.
- 다른 계정이 쥔 키에는 그 계정·기기·자리를 드러내지 않고 `key_in_use`만 답한다. 같은 계정이면 `place`와 `sinceMs`를 함께 준다.
- 자리 `place`는 `web | app | gateway`, `holder`는 claim마다 클라이언트가 만드는 128비트 난수의 32자 소문자 hex다.
- beat는 30초마다 보낸다(`KEY_OWNER_BEAT_EVERY_MS`). 마지막 beat가 90초를 넘으면(`KEY_OWNER_STALE_AFTER_MS`) 낡은 것으로 보고 누구나 claim할 수 있다. 90초 정확히는 아직 낡지 않았다.
- 같은 계정·같은 holder의 claim은 멱등이다. 시각만 갱신하고 `sinceMs`와 감사는 그대로다.
- `takeover: true` claim은 살아 있는 주인을 바꾼다. 같은 계정일 때만 된다. 다른 계정이 쥔 키는 가져올 수 없다. 낡은 주인은 계정에 상관없이 바뀐다.
- 밀려난 holder의 beat는 `409 taken_over`다. 그 자리는 그 키를 즉시 쓰지 않는다. 8005 자동 재발급 금지와 같은 정신이며 클라이언트 동작은 뒤 단계가 한다.
- 주인 행이 없거나 다른 계정이 쥔 키의 beat는 `409 not_owner`다. 아무도 바꾸지 않았다면 낡은 주인의 늦은 beat도 시각을 갱신한다.
- 시각은 서버 시계(`state.clock`)만 쓴다. claim은 한 문장 안에서 원자적이라 동시 claim 가운데 하나만 이긴다.

## 경로

JSON 칸 이름은 저장소 계약 규칙에 따라 camelCase다.

| 경로 | 인증 | 본문 → 응답 |
|---|---|---|
| `POST /v1/key-owners/claim` | 세션 + 같은 출처 JSON + 기기 서명 | `{broker, keyFingerprint, place: web\|app, holder, takeover, signedAtMs, signature}` → `200 {state:"owned", beatEveryMs, staleAfterMs}` / `409 {code:"key_in_use", place?, sinceMs?}` |
| `POST /v1/key-owners/beat` | 세션 | `{broker, keyFingerprint, holder}` → `204` / `409 {code:"taken_over"\|"not_owner"}` |
| `POST /v1/key-owners/release` | 세션 | 같은 본문 → `204`. 주인이 아니면 아무 일 없이 `204` |
| `GET /v1/key-owners` | 세션 | 이 계정이 쥔 키 `[{broker, keyFingerprint, place, sinceMs, beatAtMs}]` |
| `POST /internal/v1/key-owners/claim` | 내부 토큰 | `{account, broker, keyFingerprint, place: gateway, holder, takeover}`. 기기 서명은 없다. `place`가 `gateway`가 아니면 400, 없는 계정이면 404 |
| `POST /internal/v1/key-owners/beat`·`release` | 내부 토큰 | `{account, broker, keyFingerprint, holder}` |

기기 서명 입력은 `KeyOwnerClaim::signing_input`이다. 확인은 `check_signed_at`(30초)과 세션의 기기 키로 한다. 기기 키가 없으면 `device_key_required`, 서명이 틀리면 `bad_signature`, 시각이 범위 밖이면 `stale_signature`다. 웹·앱 claim이 `place: gateway`를 보내면 400이다.

## 저장

`key_owners` 표(SQLite 마이그레이션 `0001_baseline.sql`)의 기본 키는 `(broker, key_fingerprint)`이고 계정 삭제는 `ON DELETE CASCADE`다. 메모리 저장소도 계정 삭제에서 같은 행을 지운다.

## 감사 사건

`AuditEvent::KeyOwner { broker, keyFingerprintPrefix, place, change }`다. 지문 전체는 넣지 않고 앞 8자만 남긴다.

| `change` | 남기는 때 | 기록되는 계정 |
|---|---|---|
| `claimed` | 빈 키를 얻거나 낡은 주인을 대신할 때 | 새 주인 |
| `took_over` | 같은 계정이 살아 있는 주인을 가져올 때 | 가져온 계정 |
| `released` | 주인이 release할 때 | 놓은 계정 |
| `stale` | 낡은 주인이 다른 holder로 바뀔 때 | 밀려난 옛 주인 |

## I2 해결: 세션 교환

로그인한 데스크톱 앱은 계정 서버 토큰을 `POST /v1/session/connector`로 `api` 세션으로 바꿔 부른다([주문 감사](order-audit.md)의 「앱 세션 교환」). 앱의 계정 서버 토큰을 `api`가 직접 받지는 않는다.
