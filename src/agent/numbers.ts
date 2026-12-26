const small: Record<string, number> = {
  a: 1,
  one: 1,
  ek: 1,
  dedh: 1.5,
  two: 2,
  do: 2,
  dhai: 2.5,
  three: 3,
  teen: 3,
  four: 4,
  char: 4,
  chaar: 4,
  five: 5,
  panch: 5,
  paanch: 5,
  six: 6,
  chhe: 6,
  seven: 7,
  saat: 7,
  eight: 8,
  aath: 8,
  nine: 9,
  nau: 9,
  twelve: 12,
  fifteen: 15,
};
const big: Record<string, number> = { dozen: 12, hundred: 100, sau: 100, thousand: 1000, hazar: 1000, hazaar: 1000 };
const amounts = new RegExp(`\\b(\\d{1,2}|${Object.keys(small).join('|')})\\s+(${Object.keys(big).join('|')})\\b`, 'g');

/** "₹1,200", "1.2k", "five hundred", "teen sau" and "३००" become plain digits. Expects lower case text. */
export const plainNumbers = (text: string) =>
  text
    .replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/(\d),(?=\d{2,3}(?!\d))/g, '$1') // 1,200 and, the Indian way, 1,00,000
    .replace(/\b(\d+(?:\.\d+)?)\s?k\b/g, (_all, n: string) => String(Math.round(Number(n) * 1000)))
    .replace(/\bhalf (?:a )?dozen\b/g, '6')
    .replace(amounts, (_all, n: string, unit: string) => String((small[n] ?? Number(n)) * big[unit]!))
    .replace(/\b(\d{1,2})000\s+(?:and\s+)?(\d)00\b/g, '$1$200'); // one thousand two hundred

const currency = '(?:rs\\.?|₹|inr|rupees)?';
const between = `\\s*(?:about|around)?\\s*${currency}\\s*`;
const amount = '(\\d{2,6})(?!\\d|\\s*(?:min|km|percent|gram|kg|ml))';
const refusal = '(?:not|no|never|dont|doesnt|shouldnt|cant|cannot|wont)';
/** The ways people put a ceiling on what they spend. The first group is the amount. */
const ceilings = [
  `\\b(?:under|below|within|less than|cheaper than|max|maximum|upto|up to|at most|budget(?: is| of)?|limit(?: is| of)?)${between}${amount}`,
  `\\b${refusal} (?:\\w+ ){0,3}(?:over|above|beyond|past|cross|crossing|exceed|exceeding|more than)${between}${amount}`,
  `<=?${between}${amount}`,
  `\\bfor\\s*(?:₹|rs\\.?)\\s*${amount}`,
  `\\b(?:i |we )?(?:only |just )?(?:have|got|ive got)(?: only| just)?\\s*${currency}\\s*${amount}\\s*(?:rs|rupees|bucks)\\b`,
  `(?:₹|\\brs\\.?)\\s*${amount}\\s*(?:or less|max|maximum|budget|limit|tops)\\b`,
  `\\b${amount}\\s*(?:rs|rupees|bucks|inr)?\\s*(?:or less|max|maximum|budget|limit|tops)\\b`,
].map((pattern) => new RegExp(pattern));

/** The most they want to spend, with the words that said so. */
export function readLimit(text: string): { amount: number; said: string } | null {
  for (const ceiling of ceilings) {
    const found = ceiling.exec(text);
    if (found) return { amount: Number(found[1]), said: found[0] };
  }
  return null;
}
