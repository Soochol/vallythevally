import { gatewayRuntime } from "../gateway/start";
import type { VaultFailure } from "../vault/protocol";

export const END_LEASE_ATTEMPTS = 3;

export async function endActorAndLease(
  after: () => Promise<void> = async () => {},
  pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  detach: () => Promise<unknown> | undefined = () => gatewayRuntime()?.client.call({ type: "detach" }),
): Promise<boolean> {
  void detach()?.catch(() => undefined);
  for (let attempt = 1; attempt <= END_LEASE_ATTEMPTS; attempt++) {
    try {
      await after();
      return true;
    } catch {
      if (attempt < END_LEASE_ATTEMPTS) await pause(attempt * 1000);
    }
  }
  return false;
}

export const FAILURE_TEXT: Record<VaultFailure | "ticket", string> = {
  cancelled: "금고에서 취소했습니다.",
  reset_requested: "서버 저장 초기화를 요청했습니다.",
  wrong_password: "동기화 비밀번호가 맞지 않습니다. 서버에는 아무것도 보내지 않았습니다.",
  weak_kdf: "보안 하한보다 약하게 암호화된 묶음이라 풀지 않았습니다.",
  bad_blob: "서버에 저장된 키를 읽지 못했습니다.",
  bad_lease: "임대 기간이 맞지 않습니다.",
  no_keys: "금고에 저장된 키가 없습니다. 먼저 키를 저장하세요.",
  bad_ticket: "입장권을 읽지 못했습니다. 다시 시도하세요.",
  not_signed_in: "금고가 로그인 상태를 확인하지 못해 키를 보내지 않았습니다.",
  account_mismatch: "로그인한 계정과 다른 계정으로 온 요청이라 금고가 키를 보내지 않았습니다.",
  gateway_key_untrusted: "연결 서버를 확인하지 못해 키를 보내지 않았습니다.",
  gateway_unreachable: "지금 연결할 수 없습니다. 잠시 뒤 다시 시도하세요.",
  key_in_use: "이 키는 다른 곳에서 쓰고 있습니다.",
  ip_not_registered: "증권사가 이 IP를 거절했습니다. 포털의 허용 IP에 출구 IP를 등록하세요.",
  key_rejected: "증권사가 앱키·시크릿을 받지 않았습니다. 키를 다시 확인하세요.",
  broker_unavailable: "증권사가 지금 응답하지 않습니다. 잠시 뒤 다시 시도하세요.",
  busy: "다른 탭에서 연결하고 있습니다. 잠시 뒤 다시 시도하세요.",
  cell_full: "지금 연결 자리가 없습니다. 잠시 뒤 다시 시도하세요.",
  rejected: "연결을 받지 못했습니다.",
  ip_check_failed: "공인 IP를 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.",
  unsupported: "이 금고에서는 지원하지 않는 동작입니다.",
  unknown_command: "금고가 모르는 명령입니다.",
  ticket: "로그인 상태를 확인하지 못했습니다.",
};
