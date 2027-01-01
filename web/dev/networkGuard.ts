import { Socket } from "node:net";

const defer = setImmediate;

globalThis.fetch = async (input, init) => {
  const request = input instanceof Request ? input : null;
  const method = init?.method ?? request?.method ?? "GET";
  throw new TypeError(`시험에서 실제 요청을 막았다: ${method} ${request?.url ?? String(input)}. 가짜 fetch로 응답을 준다.`);
};

Socket.prototype.connect = function blockConnection(this: Socket) {
  defer(() => this.destroy(new Error("시험에서 실제 연결을 막았다")));
  return Object.assign(this, { connecting: true });
};
