/** Small text-matching helpers for food names: plurals, common spellings and one-letter typos. */
const spelling: Record<string, string> = {
  biriyani: 'biryani',
  briyani: 'biryani',
  biriani: 'biryani',
  biryanis: 'biryani',
  panner: 'paneer',
  dossa: 'dosa',
  noodle: 'noodles',
  chow: 'noodles',
  chowmein: 'noodles',
  idly: 'idli',
  vadas: 'vada',
  wada: 'vada',
  prawns: 'prawn',
  shrimp: 'prawn',
  chole: 'chole',
  chhole: 'chole',
  chana: 'chole',
  murgh: 'chicken',
  murg: 'chicken',
  anda: 'egg',
  khichdi: 'khichdi',
  khichri: 'khichdi',
  schezuan: 'schezwan',
  szechuan: 'schezwan',
  szechwan: 'schezwan',
  gulabjamun: 'gulab',
  golgappa: 'pani',
  gol: 'pani',
  veggie: 'veg',
  vegetable: 'veg',
  vegetarian: 'veg',
  lamb: 'mutton',
  gosht: 'mutton',
  machli: 'fish',
  machhi: 'fish',
  chawal: 'rice',
  roll: 'roll',
};

const stop = new Set([
  'a',
  'an',
  'the',
  'some',
  'of',
  'and',
  'or',
  'with',
  'for',
  'me',
  'my',
  'please',
  'dish',
  'dishes',
  'food',
  'plate',
  'plates',
  'order',
  'from',
  'in',
  'to',
  'something',
]);

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((w) => w && !stop.has(w))
    .map((w) => {
      const single = w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
      return spelling[w] ?? spelling[single] ?? single;
    });
}

function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const restA = a.slice(i),
    restB = b.slice(i);
  return (
    restA.slice(1) === restB.slice(1) ||
    restA === restB.slice(1) ||
    restA.slice(1) === restB ||
    (restA.length > 1 && restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
  );
}

const sameWord = (a: string, b: string) =>
  a === b || (a.length >= 5 && b.length >= 5 && !/\d/.test(a + b) && withinOneEdit(a, b));

export const matchesAll = (query: string[], target: string[]) =>
  query.length > 0 && query.every((q) => target.some((t) => sameWord(q, t)));

export const overlap = (query: string[], target: string[]) =>
  query.filter((q) => target.some((t) => sameWord(q, t))).length;
