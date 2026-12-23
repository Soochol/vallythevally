export const PASSWORD_MIN_CHARS = 10;
export const PASSWORD_MIN_BITS = 50;
const SUGGESTED_PAIRS = 5;

const COMMON_PASSWORDS = new Set([
  "1234567890", "12345678910", "0123456789", "1q2w3e4r5t", "1q2w3e4r5t6y", "qwertyuiop", "qwerty12345", "asdfghjkl;", "password12", "password123",
  "password1!", "iloveyou12", "abcdefghij", "abcd123456", "a123456789", "aa12345678", "qwer123456", "zxcvbnm123", "1111111111", "0000000000",
  "q1w2e3r4t5", "passw0rd12", "admin12345", "letmein123", "welcome123", "sarang1234", "saranghae1", "dlrudals12", "gkstjdwls1", "tlsehd1234",
]);

const MODIFIERS = [
  "푸른", "붉은", "하얀", "까만", "노란", "파란", "빨간", "검은",
  "둥근", "네모난", "뾰족한", "길쭉한", "납작한", "넓은", "좁은", "깊은",
  "얕은", "높은", "낮은", "기다란", "짧은", "굵은", "가느다란", "두꺼운",
  "얇은", "무거운", "가벼운", "단단한", "말랑한", "거친", "매끈한", "부드러운",
  "따뜻한", "차가운", "뜨거운", "시원한", "포근한", "서늘한", "촉촉한", "메마른",
  "젖은", "마른", "맑은", "흐린", "밝은", "어두운", "빛나는", "반짝이는",
  "조용한", "시끄러운", "고요한", "잔잔한", "느린", "빠른", "급한", "느긋한",
  "커다란", "작은", "거대한", "조그만", "아담한", "통통한", "홀쭉한", "묵직한",
  "달콤한", "매콤한", "짭짤한", "새콤한", "고소한", "쌉쌀한", "싱거운", "향긋한",
  "즐거운", "기쁜", "슬픈", "외로운", "수줍은", "용감한", "씩씩한", "다정한",
  "졸린", "배고픈", "심심한", "궁금한", "엉뚱한", "똑똑한", "게으른", "부지런한",
  "춤추는", "노래하는", "달리는", "잠자는", "웃는", "우는", "걷는", "날아가는",
  "숨은", "떠도는", "구르는", "흔들리는", "떨어진", "피어난", "얼어붙은", "녹아내린",
  "오래된", "새로운", "낡은", "젊은", "늙은", "어린", "신기한", "이상한",
  "화려한", "소박한", "튼튼한", "연약한", "날렵한", "우아한", "엄청난", "평범한",
  "가득한", "텅빈", "남쪽", "북쪽", "동쪽", "서쪽", "투명한", "알록달록한",
] as const;

const NOUNS = [
  "하늘", "바다", "구름", "바람", "나무", "숲길", "강물", "들판", "새벽", "노을", "별빛", "달빛", "햇살", "소나기", "눈송이", "안개",
  "사과", "포도", "수박", "감귤", "자두", "앵두", "호두", "밤톨", "보리", "옥수수", "감자", "당근", "고추", "마늘", "생강", "대추",
  "고래", "참새", "까치", "제비", "여우", "다람쥐", "거북", "토끼", "사슴", "부엉이", "펭귄", "수달", "고양이", "강아지", "코끼리", "기린",
  "연필", "공책", "가방", "우산", "시계", "안경", "모자", "장갑", "양말", "열쇠", "등불", "촛불", "거울", "액자", "화분", "의자",
  "기차", "버스", "자전거", "배낭", "지도", "나침반", "등대", "다리", "골목", "광장", "시장", "정원", "공원", "언덕", "계곡", "호수",
  "봄날", "여름", "가을", "겨울", "아침", "점심", "저녁", "한밤", "주말", "휴일", "생일", "축제", "소풍", "산책", "여행", "편지",
  "노래", "피아노", "기타", "북소리", "춤사위", "그림", "사진", "영화", "연극", "동화", "시집", "일기", "수첩", "달력", "엽서", "선물",
  "파랑", "초록", "노랑", "보라", "분홍", "주황", "하양", "검정", "은빛", "금빛", "구리", "진주", "호박", "비취", "수정", "산호",
] as const;

const NOUN_SET: ReadonlySet<string> = new Set(NOUNS);
const KEYBOARD_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];

function isFormerSuggestion(password: string): boolean {
  const words = password.split("-");
  return words.length > 1 && words.every((word) => NOUN_SET.has(word));
}

function isKeyboardStep(previous: string, next: string): boolean {
  return KEYBOARD_ROWS.some((row) => row.includes(previous) && row.includes(next) && Math.abs(row.indexOf(previous) - row.indexOf(next)) === 1);
}

function characterBits(char: string): number {
  if (/[0-9]/.test(char)) return 3;
  if (/[a-z]/.test(char)) return 3.5;
  if (/[가-힣]/.test(char)) return 5;
  return 4.5;
}

export function passwordBits(password: string): number {
  const chars = [...password];
  const seenPairs = new Set<string>();
  let bits = 0;
  chars.forEach((char, index) => {
    const previous = chars[index - 1];
    if (previous === undefined) {
      bits += characterBits(char);
      return;
    }
    const pair = `${previous}${char}`.toLowerCase();
    const step = Math.abs(char.codePointAt(0)! - previous.codePointAt(0)!);
    const predictable = seenPairs.has(pair) || step <= 1 || isKeyboardStep(pair[0]!, pair[1]!);
    seenPairs.add(pair);
    bits += predictable ? 1 : characterBits(char);
  });
  return bits;
}

export function passwordProblem(password: string, account: string): string | null {
  if ([...password].length < PASSWORD_MIN_CHARS) return `비밀번호는 ${PASSWORD_MIN_CHARS}자 이상이어야 합니다.`;
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return "흔한 비밀번호라 쓸 수 없습니다.";
  if (password === account) return "계정 이름은 비밀번호로 쓸 수 없습니다.";
  if (isFormerSuggestion(password)) return "예전 추천 비밀번호는 약해서 쓸 수 없습니다. 추천 비밀번호를 새로 받으세요.";
  if (passwordBits(password) < PASSWORD_MIN_BITS) return "추측하기 쉬운 비밀번호입니다. 더 길게 만들거나 추천 비밀번호를 쓰세요.";
  return null;
}

export function suggestPassphrase(random: (count: number) => Uint8Array = (count) => crypto.getRandomValues(new Uint8Array(count))): string {
  const bytes = random(SUGGESTED_PAIRS * 2);
  return Array.from({ length: SUGGESTED_PAIRS }, (_, pair) => `${MODIFIERS[bytes[pair * 2]! % MODIFIERS.length]}${NOUNS[bytes[pair * 2 + 1]! % NOUNS.length]}`).join("-");
}
