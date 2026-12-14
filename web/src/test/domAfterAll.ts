import { cleanup } from "@testing-library/react";
import { afterAll } from "vitest";
import { expectedHistoryStore, marketSocket, quoteBook, viBook, whaleBook } from "../stores/realtime";

afterAll(() => {
  cleanup();
  marketSocket.stop();
  quoteBook.clear();
  viBook.clear();
  expectedHistoryStore.clear();
  whaleBook.clear();
});
