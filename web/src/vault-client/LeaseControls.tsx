import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type DeviceSigner, fetchTicket } from "../feed/ticket";
import { endLease, fetchLease, grantLease, LEASE_DAY_CHOICES, leaseExpiry } from "../public-mode/accumulate";
import type { VaultClient } from "./client";

export const LEASE_QUERY_KEY = ["accumulate", "lease"] as const;

const dateText = (ms: number) => new Date(ms).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });

export function LeaseControls({ client, signer, ready }: { client: VaultClient; signer: DeviceSigner; ready: boolean }) {
  const queryClient = useQueryClient();
  const lease = useQuery({ queryKey: LEASE_QUERY_KEY, queryFn: () => fetchLease(), retry: false });
  const [days, setDays] = useState<number>(LEASE_DAY_CHOICES[1]);
  const [orderAllowed, setOrderAllowed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const grant = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const ticket = await fetchTicket(signer, "gw");
      const reply = await client.request({ type: "lease", ticket: ticket.ticket, expiresAt: leaseExpiry(Date.now(), days), orderAllowed });
      if (reply.type !== "leased") {
        setProblem("금고가 임대 봉투를 만들지 못했습니다.");
        return;
      }
      await grantLease(reply.envelope, reply.expiresAt * 1000);
      await queryClient.invalidateQueries({ queryKey: LEASE_QUERY_KEY });
    } catch {
      setProblem("모으기 임대를 켜지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const end = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await endLease();
      await queryClient.invalidateQueries({ queryKey: LEASE_QUERY_KEY });
    } catch {
      setProblem("모으기 임대를 끄지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const current = lease.data ?? null;
  return (
    <section className="sys-card rounded-m border border-line" data-testid="accumulate-lease" aria-label="모으기 임대">
      <h3 className="text-m font-semibold">모으기 임대</h3>
      <p className="text-s text-text-3">앱을 열지 않아도 서명한 모으기 규칙이 만료일까지 주문합니다. 키는 주문 서버만 열 수 있는 봉투로 보관합니다.</p>
      {current ? (
        <div className="flex items-center gap-3">
          <span role="status" data-testid="accumulate-lease-status">
            {dateText(current.expiresAtMs)}까지 켜짐
          </span>
          <button type="button" className="btn" disabled={busy} onClick={() => void end()}>
            임대 끄기
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-s">
            기간
            <select aria-label="임대 기간" className="ui-field min-w-[var(--size-72)]" value={days} onChange={(event) => setDays(Number(event.target.value))}>
              {LEASE_DAY_CHOICES.map((choice) => (
                <option key={choice} value={choice}>
                  {choice}일
                </option>
              ))}
            </select>
          </label>
          <label className="sys-confirm-row flex items-center gap-2 text-s">
            <input type="checkbox" className="size-4 accent-accent" checked={orderAllowed} onChange={(event) => setOrderAllowed(event.target.checked)} />
            주문 허용
          </label>
          <button type="button" className="btn-primary" disabled={busy || !ready} onClick={() => void grant()}>
            임대 켜기
          </button>
          <span role="status" data-testid="accumulate-lease-status">
            꺼짐
          </span>
        </div>
      )}
      {problem ? (
        <p role="alert" className="text-s text-danger">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
