export type FlowScope = "themes" | "domestic" | "all";

const LEVERAGED: readonly (readonly [theme: string, names: RegExp])[] = [
  ["인버스", /인버스/],
  ["레버리지", /레버리지|2X/],
];

const DOMESTIC: readonly (readonly [theme: string, names: RegExp])[] = [
  ["반도체", /반도체|HBM/],
  ["2차전지", /2차전지|이차전지|배터리/],
  ["조선과 방산", /조선|방산|우주|항공|해운/],
  ["전력과 원전", /원자력|원전|전력|에너지|수소|SMR|ESS/],
  ["바이오", /바이오|헬스|제약|의료/],
  ["자동차", /자동차|모빌리티|현대차|자율주행/],
  ["로봇과 AI", /로봇|AI|인공지능|소프트웨어|인터넷|플랫폼/],
  ["배당과 커버드콜", /배당|커버드콜|주주환원|주주가치/],
  ["금융", /은행|금융|증권|보험/],
  ["시장 지수", /200(?! ?(중공업|IT|건설|철강|산업|경기|생활|커뮤))|코스닥|코스피|밸류업|MSCI|코리아TOP|KRX/],
  ["그룹주", /그룹/],
  ["소비와 콘텐츠", /화장품|뷰티|푸드|음식료|콘텐츠|미디어|엔터|게임|여행|레저|소비|K컬처|KPOP/],
];

const OTHER_ASSETS: readonly (readonly [theme: string, names: RegExp])[] = [
  ["단기 자금", /머니마켓|단기|CD금리|KOFR|SOFR|파킹|현금/],
  ["채권", /채권|국채|국고채|회사채|은행채|금융채|통안|크레딧/],
  ["금과 원자재", /골드|금현물|금선물|국제금|금액티브|은선물|구리|원유|원자재|농산물|팔라듐/],
  ["해외 주식", /미국|나스닥|S&P|차이나|중국|일본|인도|글로벌|유로|베트남|독일|테슬라|엔비디아|대만|항셍|아시아|구글|팔란티어|선진국|신흥국/],
];

const REST_DOMESTIC = "그 밖의 국내 주식";
const REST_ASSETS = "그 밖의 자산";
const NOT_A_THEME: ReadonlySet<string> = new Set(["시장 지수", ...LEVERAGED.map(([theme]) => theme)]);

export const isRestTheme = (theme: string): boolean => theme === REST_DOMESTIC || theme === REST_ASSETS;

export function themeOfFund(name: string, domestic: boolean): string {
  const found = [...LEVERAGED, ...(domestic ? DOMESTIC : OTHER_ASSETS)].find(([, names]) => names.test(name));
  return found?.[0] ?? (domestic ? REST_DOMESTIC : REST_ASSETS);
}

export function fundInScope(theme: string, domestic: boolean, scope: FlowScope): boolean {
  if (scope === "all") return true;
  return domestic && (scope === "domestic" || !NOT_A_THEME.has(theme));
}
