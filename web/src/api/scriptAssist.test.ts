import { describe, expect, it } from "vitest";
import { parseFrames } from "./scriptAssist";

describe("assist event stream", () => {
  it("reads events and skips keepalive comments", () => {
    const { frames, rest } = parseFrames(': keepalive\n\nevent: progress\ndata: {"stage":"asking","attempt":1}\n\nevent: result\ndata: {"kind":"unavailable","reason":"x"}\n\n');
    expect(frames).toEqual([
      { event: "progress", data: '{"stage":"asking","attempt":1}' },
      { event: "result", data: '{"kind":"unavailable","reason":"x"}' },
    ]);
    expect(rest).toBe("");
  });

  it("keeps a chunk that was split in the middle of an event", () => {
    const first = parseFrames('event: progress\ndata: {"stage":"che');
    expect(first.frames).toEqual([]);
    const second = parseFrames(`${first.rest}cking","attempt":1}\n\n`);
    expect(second.frames).toEqual([{ event: "progress", data: '{"stage":"checking","attempt":1}' }]);
  });

  it("handles CRLF separators and drops a block without data", () => {
    expect(parseFrames("event: x\r\n\r\nevent: result\r\ndata: {}\r\n\r\n").frames).toEqual([{ event: "result", data: "{}" }]);
  });
});
