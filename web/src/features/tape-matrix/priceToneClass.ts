export function priceToneClass(price: number, prevClose: number | null): string {
  if (prevClose === null || prevClose <= 0) return "";
  if (price > prevClose) return "tm-up";
  if (price < prevClose) return "tm-down";
  return "";
}
