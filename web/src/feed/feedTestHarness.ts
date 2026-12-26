import type { FeedClientMessage } from "../api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { FeedServerMessage } from "../api/generated/contract/FeedServerMessage";
import { HubFeed, type PageLife, type WorkerLink } from "./client";
import { encodeFeedFrame } from "./frame";
import { FeedHub, type HubSocketEvents, type TabPort } from "./hub";
import type { TicketHolder, TicketReply, WorkerMessage } from "./protocol";

export interface ConnectedFeedTab {
  readonly feed: HubFeed;
  readonly hide: () => void;
  readonly show: () => void;
  readonly leave: () => void;
}

export interface ConnectedFeedHarness {
  readonly hub: FeedHub;
  readonly feed: HubFeed;
  readonly sent: () => readonly FeedClientMessage[];
  readonly open: () => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly reply: (message: FeedServerMessage) => void;
  readonly push: (frame: FeedFrame) => void;
  readonly advance: (ms: number) => void;
  readonly flush: () => Promise<void>;
  readonly hide: () => void;
  readonly show: () => void;
  readonly leave: () => void;
  readonly addTab: (ticket?: () => Promise<TicketReply>) => ConnectedFeedTab;
}

export function createConnectedFeedHarness(options?: {
  readonly now?: number;
  readonly ticket?: () => Promise<TicketReply>;
  readonly holder?: TicketHolder;
}): ConnectedFeedHarness {
  let now = options?.now ?? 1_000_000;
  let ticketCalls = 0;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const sockets: { readonly sent: FeedClientMessage[]; readonly on: HubSocketEvents }[] = [];
  const pendingTickets = new Set<Promise<void>>();
  const hub = new FeedHub({
    random: () => 0,
    connect: (_url, on) => {
      const sent: FeedClientMessage[] = [];
      sockets.push({ sent, on });
      return {
        send: (text) => {
          sent.push(JSON.parse(text) as FeedClientMessage);
        },
        close: () => {},
      };
    },
    now: () => now,
    later: (run, ms) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });

  const defaultTicket = async (): Promise<TicketReply> => ({
    url: "wss://rt.example/v1/feed",
    ticket: `t-${++ticketCalls}`,
    holder: options?.holder ?? "account",
  });

  const addTab = (ticket: () => Promise<TicketReply> = defaultTicket): ConnectedFeedTab => {
    let toTab: (message: WorkerMessage) => void = () => {};
    const port: TabPort = { post: (message) => toTab(message) };
    const worker: WorkerLink = {
      post: (message) => hub.receive(port, message),
      listen: (handler) => {
        toTab = handler;
      },
    };
    let visible = true;
    const onChange: (() => void)[] = [];
    const onLeave: (() => void)[] = [];
    const page: PageLife = {
      visible: () => visible,
      onChange: (handler) => onChange.push(handler),
      onLeave: (handler) => onLeave.push(handler),
      every: () => {},
    };
    const trackedTicket = () => {
      const promise = ticket();
      const settled = promise.then(() => undefined, () => undefined);
      pendingTickets.add(settled);
      void settled.finally(() => pendingTickets.delete(settled));
      return promise;
    };
    const feed = new HubFeed(worker, trackedTicket, page);
    return {
      feed,
      hide: () => {
        visible = false;
        for (const handler of onChange) handler();
      },
      show: () => {
        visible = true;
        for (const handler of onChange) handler();
      },
      leave: () => {
        for (const handler of onLeave) handler();
      },
    };
  };

  const primary = addTab(options?.ticket ?? defaultTicket);

  return {
    hub,
    feed: primary.feed,
    sent: () => sockets.at(-1)?.sent ?? [],
    open: () => sockets.at(-1)!.on.open(),
    close: (code, reason) => sockets.at(-1)!.on.close(code, reason),
    reply: (message) => sockets.at(-1)!.on.text(JSON.stringify(message)),
    push: (frame) => {
      const bytes = encodeFeedFrame(frame);
      sockets.at(-1)!.on.binary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    },
    advance: (ms) => {
      now += ms;
      for (const timer of timers.filter((t) => t.live && t.at <= now)) {
        timer.live = false;
        timer.run();
      }
    },
    flush: async () => {
      while (pendingTickets.size > 0) {
        await Promise.all([...pendingTickets]);
        await new Promise<void>((resolve) => queueMicrotask(resolve));
      }
    },
    hide: primary.hide,
    show: primary.show,
    leave: primary.leave,
    addTab,
  };
}
