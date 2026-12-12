import { type QueryClient, QueryClientContext } from "@tanstack/react-query";
import { useContext } from "react";
import { connectKiwoom, connectKiwoomKey, loadKiwoomLink, restartRealtime, storeKiwoomKeys } from "../../session/system";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useCommand } from "../system-settings/useCommand";

async function connectMarketSource(queryClient: QueryClient | undefined): Promise<void> {
  const source = useKiwoomLinkStore.getState().source;
  if (source?.broker === "kis" && source.keyId !== null) {
    const list = await connectKiwoomKey(source.keyId, { acknowledged: false });
    if (queryClient) await storeKiwoomKeys(queryClient, list);
    await loadKiwoomLink();
    return;
  }
  await connectKiwoom(queryClient, { acknowledged: false });
}

export function useConnectKiwoom() {
  const queryClient = useContext(QueryClientContext);
  const command = useCommand();
  return {
    busy: command.busy,
    error: command.error,
    connect: () => void command.run(() => connectMarketSource(queryClient)),
    restart: () => void command.run(restartRealtime),
  };
}
