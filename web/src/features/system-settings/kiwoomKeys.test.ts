import { describe, expect, it } from "vitest";
import type { KiwoomKey } from "../../api/generated/KiwoomKey";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { MarketSourceStatus } from "../../api/generated/MarketSourceStatus";
import { accountRequest, addedKey, addInput, addSteps, brokersShown, canAdd, defaultAlias, editRequest, emptyEntry, feedLine, fieldOfError, menuDotTone, nextMarketKey, keyReason, disableText, reasonTone, reconnectNotice, removeText, shortReason, systemButtonSentence } from "./kiwoomKeys";
import { panelView } from "./kiwoomPanel";

const link = (patch: Partial<KiwoomLinkStatus> = {}): KiwoomLinkStatus => ({
  environment: "real", keySource: "file", appKeyTail: "1234", credentialId: null, state: "connected", problem: null, message: "", retryAt: null, needsAcknowledgement: false,
  step: null, tokenExpiresAt: null, realtimeRegistered: null, symbolCount: null, registeredIp: null, atStart: null, ...patch,
});
const key = (keyId: string, alias: string, patch: Partial<KiwoomKey> = {}): KiwoomKey => ({ keyId, alias, broker: "kiwoom", source: "file", appKeyTail: "1234", market: false, disabled: false, blocked: null, reconnectAt: null, link: link(), kisAccount: null, ...patch });
const blocked = link({ state: "failed", problem: "authBlocked8050" });

describe("키 목록 화면의 판단", () => {
  it("메뉴 점은 시세 키 상태를 따르고 다른 키에 오류가 있으면 노랑이다", () => {
    const keys = [key("k1", "주계좌", { market: true }), key("k2", "보조", { link: blocked })];
    expect(menuDotTone(link(), keys)).toBe("amber");
    expect(menuDotTone(link(), [keys[0]!])).toBe("mint");
    expect(menuDotTone(blocked, keys)).toBe("red");
    expect(menuDotTone(link(), undefined)).toBe("mint");
  });
  it("지우기 문구는 시세 키일 때 다음 시세 키를 말한다", () => {
    const keys = [key("k1", "주계좌", { market: true }), key("k2", "보조")];
    expect(removeText(keys, keys[0]!)).toEqual({ title: "‘주계좌’ 키를 지웁니다", detail: ["시세 키입니다. 지우면 시세를 ‘보조’에서 받습니다"] });
    expect(removeText(keys, keys[1]!)).toEqual({ title: "‘보조’ 키를 지웁니다", detail: [] });
    expect(removeText([keys[0]!], keys[0]!).detail).toEqual(["시세 키입니다. 지우면 키가 없어 시세를 받지 못합니다"]);
  });
  it("주문 사용 중인 키를 지우면 호가주문창이 시세 공급원 계좌로 돌아간다고 더한다", () => {
    const keys = [key("k1", "주계좌", { market: true }), key("k2", "보조")];
    expect(removeText(keys, keys[1]!, true)).toEqual({ title: "‘보조’ 키를 지웁니다", detail: ["주문 사용이 꺼지고, 이 계좌를 고른 호가주문창은 시세 공급원 계좌로 돌아갑니다"] });
    expect(removeText(keys, keys[1]!).detail.join("")).not.toContain("호가주문창");
    expect(removeText(keys, keys[0]!, true).detail).toEqual(["시세 키입니다. 지우면 시세를 ‘보조’에서 받습니다", "주문 사용이 꺼지고, 이 계좌를 고른 호가주문창은 시세 공급원 계좌로 돌아갑니다"]);
  });
  it("다음 시세 키는 쓸 수 있는 첫 키움 키, 없으면 첫 한투 키다", () => {
    const keys = [key("k1", "주계좌", { market: true }), key("k2", "쓰지 않음", { disabled: true }), key("k3", "막힘", { blocked: "tokenRejected" }), key("kis1", "한투", { broker: "kis" }), key("k4", "넷째")];
    expect(nextMarketKey(keys, keys[0]!)?.keyId).toBe("k4");
    expect(nextMarketKey(keys.slice(0, 4), keys[0]!)?.keyId).toBe("kis1");
    expect(nextMarketKey(keys.slice(0, 3), keys[0]!)).toBeUndefined();
  });
  it("쓰지 않거나 막힌 키는 줄 사유가 따로 있다", () => {
    expect(keyReason(key("k1", "a", { disabled: true }), 0)).toBe("이 PC에서 쓰지 않음");
    expect(keyReason(key("k1", "a", { blocked: "tokenRejected", link: link({ state: "failed", problem: "authUncertain" }) }), 0)).toBe("다시 연결 필요");
    expect(keyReason(key("k1", "a", { blocked: "ipNotRegistered", link: blocked }), 0)).toBe("이 PC의 IP 등록 필요");
    expect(keyReason(key("k1", "a"), 0)).toBeNull();
  });
  it("쓰지 않기 확인 문구는 시세 키일 때 시세가 옮겨 간다고 말하고 동기화에서 빠진다고 알린다", () => {
    expect(disableText(key("k1", "주계좌", { market: true })).detail).toEqual(["이 키로는 시세·주문·쌓기를 하지 않고 연결을 닫습니다", "시세 키입니다. 쓸 수 있는 다음 키로 시세를 옮깁니다", "이 PC에만 적용되고 설정 동기화에는 들어가지 않습니다"]);
    expect(disableText(key("k2", "보조")).detail).toHaveLength(2);
  });
  it("증권사가 하나면 증권사 단계를 건너뛴다", () => {
    expect(addSteps(["kiwoom"])).toEqual(["input", "confirm"]);
    expect(addSteps(["kiwoom", "kiwoom"])).toEqual(["broker", "input", "confirm"]);
  });
  it("기본 별칭은 그 증권사 키 수 + 1이다", () => {
    expect(defaultAlias([], "kiwoom")).toBe("키움 1");
    expect(defaultAlias([key("k1", "a"), key("k2", "b")], "kiwoom")).toBe("키움 3");
  });
  it("더한 키는 이전 목록에 없던 키다", () => {
    const before = [key("k1", "a")];
    expect(addedKey(before, [...before, key("k2", "b")])?.keyId).toBe("k2");
  });
  it("바꾸기 요청: 별칭만, 키만, 둘 다, 불완전", () => {
    const current = key("k1", "주계좌");
    expect(editRequest({ ...emptyEntry("새 이름"), }, current)).toEqual({ alias: "새 이름", credentials: null });
    expect(editRequest({ ...emptyEntry("주계좌"), appKey: " A ", appSecret: "S" }, current)).toEqual({ alias: null, credentials: { appKey: "A", appSecret: "S" } });
    expect(editRequest({ ...emptyEntry("새 이름"), appKey: "A", appSecret: "S" }, current)).toEqual({ alias: "새 이름", credentials: { appKey: "A", appSecret: "S" } });
    expect(editRequest({ ...emptyEntry("주계좌"), appKey: "A" }, current)).toBeNull();
    expect(editRequest(emptyEntry("주계좌"), current)).toBeNull();
    expect(editRequest(emptyEntry(" "), current)).toBeNull();
  });
  it("줄의 짧은 사유는 오류와 대기만 있다", () => {
    expect(shortReason(link(), 0)).toBeNull();
    expect(shortReason(blocked, 0)).toBe("8050 인증 차단");
    expect(shortReason(link({ state: "failed", problem: "issueIntervalWait", retryAt: 100 }), 40)).toBe("발급 간격 대기 1:00");
  });
});

describe("8005로 멈춘 키의 안내", () => {
  const rejected = (reconnectAt: number | null) => key("k1", "a", { blocked: "tokenRejected", reconnectAt, link: link({ state: "failed", problem: "authUncertain" }) });

  it("증권사 이름·코드 없이 다시 연결을 안내하고 10분에 한 번임을 알린다", () => {
    expect(reconnectNotice(rejected(null), 1000)).toBe("이 키를 다시 연결해 주세요. 다시 연결은 10분에 한 번 할 수 있어요.");
  });

  it("남은 시간이 있으면 함께 보이고 지나면 사라진다", () => {
    expect(reconnectNotice(rejected(1125), 1000)).toBe("이 키를 다시 연결해 주세요. 다시 연결은 10분에 한 번 할 수 있어요. 2:05 뒤에 다시 연결할 수 있어요.");
    expect(reconnectNotice(rejected(1125), 1200)).toBe("이 키를 다시 연결해 주세요. 다시 연결은 10분에 한 번 할 수 있어요.");
  });

  it("8005가 아닌 키에는 안내가 없다", () => {
    expect(reconnectNotice(key("k1", "a"), 0)).toBeNull();
    expect(reconnectNotice(key("k1", "a", { blocked: "ipNotRegistered" }), 0)).toBeNull();
  });
});

describe("한투", () => {
  const kis = (keyId: string, patch: Partial<KiwoomKey> = {}) => key(keyId, "한투 1", { broker: "kis", ...patch });
  const inUse = link({ state: "failed", problem: "network", message: "한투 실시간 접속을 다른 곳에서 쓰고 있어 끊었습니다(OPSP8996). 다른 프로그램의 한투 실시간 연결을 끈 뒤 다시 연결하세요" });
  const source = (feed: "kiwoom" | "kis" | null): MarketSourceStatus => ({ broker: "kis", keyId: "kis1", alias: "한투 1", state: "connected", problem: null, step: null, retryAt: null, features: [], feedBroker: feed && { broker: feed, rankingKinds: [], rankingChoices: [], overviewFeatures: [] } });

  it("OPSP8996은 한투 키일 때만 다른 프로그램 사용 중이고 단추는 다시 연결이다", () => {
    expect(shortReason(inUse, 0, "kis")).toBe("다른 프로그램이 사용 중");
    expect(shortReason(inUse, 0, "kiwoom")).toBe("증권사에 닿지 못함");
    expect(panelView(inUse, 0, undefined, "kis")).toMatchObject({ stage: "inUseElsewhere", connect: { label: "다시 연결", enabled: true } });
    expect(panelView(inUse, 0, undefined, "kiwoom").stage).toBe("network");
  });
  it("계좌 목록은 키움 묶음을 늘 보이고 한투 묶음은 키가 있을 때만 보인다", () => {
    expect(brokersShown({ limit: 5, keys: [key("k1", "주계좌")], ipHalt: null, keyFileProblem: null })).toEqual(["kiwoom"]);
    expect(brokersShown({ limit: 5, keys: [key("k1", "주계좌"), kis("kis1")], ipHalt: null, keyFileProblem: null })).toEqual(["kiwoom", "kis"]);
    expect(brokersShown({ limit: 5, keys: [], ipHalt: null, keyFileProblem: null })).toEqual(["kiwoom"]);
  });
  it("받는 증권사 줄은 서버가 말한 증권사와 그 증권사의 연결된 첫 키를 보인다", () => {
    const keys = [key("k1", "주계좌"), kis("kis1", { market: true })];
    expect(feedLine(source("kiwoom"), keys)).toBe("순위·시장 개요·투자자: 증권사 1 · ‘주계좌’");
    expect(feedLine(source("kis"), keys)).toBe("순위·시장 개요·투자자: 증권사 2 · ‘한투 1’");
    expect(feedLine(source(null), keys)).toBe("순위·시장 개요·투자자: 받을 연결이 없습니다");
    expect(feedLine(null, keys)).toBeNull();
  });
  it("시세 키를 지울 때 다음 시세 키가 다른 증권사면 제약을 붙인다", () => {
    const keys = [key("k1", "주계좌", { market: true }), kis("kis1")];
    expect(removeText(keys, keys[0]!).detail).toContain("이 키의 시세는 분봉을 1분봉에서 만들고, 실시간은 40건까지입니다");
  });
});

describe("한투 계좌 입력", () => {
  const filled = { ...emptyEntry("한투 1"), appKey: " A ", appSecret: " S " };
  it("한투는 계좌번호가 비면 더할 수 없고 키움은 계좌번호 없이 더한다", () => {
    expect(canAdd(filled, "kis")).toBe(false);
    expect(canAdd({ ...filled, accountNo: "  " }, "kis")).toBe(false);
    expect(canAdd({ ...filled, accountNo: "12345678-01" }, "kis")).toBe(true);
    expect(canAdd(filled, "kiwoom")).toBe(true);
    expect(canAdd({ ...filled, appSecret: "" }, "kiwoom")).toBe(false);
  });
  it("한투 더하기 본문은 계좌번호를 싣고 HTS ID는 있을 때만 싣는다", () => {
    expect(addInput({ ...filled, accountNo: " 12345678-01 " }, "kis")).toEqual({ alias: "한투 1", appKey: "A", appSecret: "S", broker: "kis", accountNo: "12345678-01" });
    expect(addInput({ ...filled, accountNo: "12345678-01", htsId: " myid " }, "kis")).toMatchObject({ accountNo: "12345678-01", htsId: "myid" });
  });
  it("키움 더하기 본문에는 증권사·계좌번호·HTS ID가 없다", () => {
    expect(addInput({ ...filled, accountNo: "12345678-01", htsId: "id" }, "kiwoom")).toEqual({ alias: "한투 1", appKey: "A", appSecret: "S" });
  });
  it("계좌 바꾸기는 계좌번호가 있어야 하고 HTS ID가 비면 싣지 않는다", () => {
    expect(accountRequest(emptyEntry(""))).toBeNull();
    expect(accountRequest({ ...emptyEntry(""), htsId: "id" })).toBeNull();
    expect(accountRequest({ ...emptyEntry(""), accountNo: "12345678-01" })).toEqual({ accountNo: "12345678-01" });
    expect(accountRequest({ ...emptyEntry(""), accountNo: "12345678-01", htsId: "id" })).toEqual({ accountNo: "12345678-01", htsId: "id" });
  });
});

describe("서버 문구가 가리키는 입력 칸", () => {
  it("문구에 든 낱말로 칸을 고른다", () => {
    expect(fieldOfError("이미 등록한 앱키입니다")).toBe("appKey");
    expect(fieldOfError("별칭이 비어 있습니다")).toBe("alias");
    expect(fieldOfError("같은 계좌번호의 한투 키가 이미 있습니다")).toBe("accountNo");
    expect(fieldOfError("한투 키는 계좌번호를 넣어야 더할 수 있습니다")).toBe("accountNo");
  });
  it("어느 칸도 가리키지 않는 문구는 칸에 붙이지 않는다", () => {
    expect(fieldOfError("계좌번호와 HTS ID는 한투 키에만 넣습니다")).toBeNull();
    expect(fieldOfError("키는 5개까지 등록할 수 있습니다")).toBeNull();
  });
});

describe("시스템 버튼 풍선말", () => {
  it("상태를 한 문장으로 말한다", () => {
    expect(systemButtonSentence(null)).toBe("시세 연결 상태를 불러오는 중입니다");
    expect(systemButtonSentence(link())).toBe("시세 연결 연결됨");
    expect(systemButtonSentence(blocked)).toBe("시세 연결 오류");
  });
});

describe("시세 공급원 줄", () => {
  it("줄 사유의 색은 연결 점과 같다", () => {
    expect(reasonTone(blocked)).toBe("danger");
    expect(reasonTone(link({ state: "failed", problem: "issueIntervalWait" }))).toBe("warning");
  });
});
