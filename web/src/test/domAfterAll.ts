import { cleanup } from "@testing-library/react";
import { clearOrderDragSwallows } from "../features/order/useOrderDrag";
import { expectedHistoryStore, marketSocket, quoteBook, viBook, whaleBook } from "../stores/realtime";
import { symbolLogos } from "../stores/symbolLogos";
import { registerDomTeardown } from "./sharedReset";

registerDomTeardown(() => {
  cleanup();
  marketSocket.stop();
  quoteBook.clear();
  viBook.clear();
  expectedHistoryStore.clear();
  whaleBook.clear();
  symbolLogos.clear();
  clearOrderDragSwallows();
});
