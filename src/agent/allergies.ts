import { ALLERGENS, normalizeAllergens } from '../domain/allergens.ts';
import { tokens } from '../domain/text.ts';
import { isFood } from './words.ts';

const word =
  '(?:peanuts?|groundnuts?|tree nuts?|nuts?|cashews?|almonds?|pistachios?|walnuts?|hazelnuts?|dairy|milk|lactose|gluten|wheat|soy sauce|soya?|eggs?|shellfish|prawns?|shrimps?|crabs?|lobsters?)';
const list = `(${word}(?:(?:\\s*,\\s*(?:and |or |no )?|\\s+(?:and|or|nor)\\s+(?:no |any )?|\\s+no\\s+)${word}\\b)*)`;
const refuses =
  '(?:cant|cannot|can not|doesnt|dont|does not|do not|shouldnt|should not|must not|wont|never) (?:have|eat|eats|take|tolerate|handle|do|want|like|touch)';

/** "no peanuts or dairy", "hold the nuts", "he cannot have eggs" */
const refused = new RegExp(
  `\\b(?:no|without|nothing with|avoid|avoids|avoiding|skip|except|minus|zero|hold|leave out|exclude|free of|free from|${refuses})\\s+(?:any |the |all )?${list}\\b`,
  'g',
);
/** "peanuts make me sick", "gluten gives my son trouble", "prawns put me in hospital" */
const harmful = new RegExp(
  `\\b(${word}) (?:\\w+ )?(?:makes?|gives?|gave|kills?|causes?|triggers?|upsets?|puts?|sends?|sent|lands?|landed|disagrees?|(?:do|does|did)nt (?:agree|suit)|(?:is|are) (?:bad|deadly|dangerous|poison))\\b`,
  'g',
);
/** "nut-free", "eggless", "peanut allergy", "lactose intolerant" */
const labelled = new RegExp(
  `\\b(${word})(?:[- ]?free|[- ]?less|[- ](?:allergy|allergies|allergic|intolerant|intolerance|sensitivity|sensitive))\\b`,
  'g',
);
const reactsTo =
  /\b(?:allergic|allergy|allergies|intolerant|intolerance|sensitive|reacts?|reaction)(?: badly)? to (.+)/;
/** Words that end a list of allergens: whatever follows is about something else. */
const elsewhere = new Set(
  `a an any but so please under below i im we he she they my then too also as now get order give send can could would want
   need love like with for in if because suggest find show something anything what which is are was hai let have add
   vegetarian veg veggie vegan jain nonveg non hungry craving looking the it its that this one two`.split(/\s+/),
);

const isKnown = (text: string) => {
  const names = normalizeAllergens([text]);
  return names.length > 0 && names.every((name) => (ALLERGENS as readonly string[]).includes(name));
};

/** What follows "allergic to": the first thing counts whatever it is, the rest only if it still belongs to the list. */
function namedAfter(text: string): string[] {
  const found: string[] = [];
  const [clause = ''] = text.split(/[.!?;:]/);
  const parts = clause.split(/\s*(,|\band\b|\bor\b|&)\s*/);
  for (let i = 0; i < parts.length; i += 2) {
    const all = parts[i]!.split(/\s+/).filter(Boolean);
    const cut = all.findIndex((w) => elsewhere.has(w));
    const words = cut < 0 ? all : all.slice(0, cut);
    const joined = i === 0 || parts[i - 1] !== ',';
    const name = [2, 1].map((n) => words.slice(0, n).join(' ')).find((n) => n && isKnown(n));
    if (name) found.push(name);
    else if (joined && words.length > 0 && words.length <= 2) found.push(words.join(' '));
    else if (words.length || i > 0) break;
    if (cut > 0) break;
  }
  return found;
}

/** Allergens this message says to avoid. Expects lower case text without apostrophes. */
export function findAllergens(text: string): string[] {
  const found: string[] = [];
  const each = new RegExp(word, 'g');
  for (const match of text.matchAll(refused)) found.push(...match[1]!.match(each)!);
  for (const match of text.matchAll(harmful)) found.push(match[1]!);
  for (const match of text.matchAll(labelled)) found.push(match[1]!);
  const after = reactsTo.exec(text);
  if (after) found.push(...namedAfter(after[1]!));
  const other = /\b(\w+) allergy\b/.exec(text)?.[1];
  if (other && !/^(?:an?|any|my|the|food|no|have|with|bad|serious|severe|se)$/.test(other)) found.push(other);
  if (/\bc(?:o)?eliac\b/.test(text)) found.push('gluten');
  return normalizeAllergens(found);
}

/** Besides allergens and dishes, a question about allergens is made of these words. */
const inQuestions = new Set(
  `and or but so ok okay wait hey does do is are has have any there it its that this these those them they both in of the
   a an my our order cart meal food dish dishes bill everything all contain contains with free from made
   kya isme ismein usme inme toh to nahi na koi`.split(/\s+/),
);
const opensQuestion =
  /^(?:(?:and|but|so|ok|okay|wait|hey) )*(?:does|is|are|has|any|contains?|kya|isme|ismein|usme|inme)\b/;

/**
 * "Does it have nuts?", "any dairy in the dosa?", "is it gluten free?": which allergens the question is about.
 * None if it holds any other word, because then it may be a wish or a story, and a label does not answer those.
 */
export function askedAllergens(raw: string, text: string): string[] {
  const plain = text
    .replace(/\beggless\b/g, 'egg free')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!/\?\s*$/.test(raw) && !opensQuestion.test(plain)) return [];
  const asked: string[] = [];
  const rest = plain.replace(new RegExp(`\\b${word}\\b`, 'g'), (name, at: number) => {
    const [next = ''] = plain.slice(at + name.length + 1).split(' ');
    if (tokens(next).some(isFood) && !isKnown(next)) return name; // "egg roll" is a dish
    asked.push(name);
    return ' ';
  });
  const understood = rest
    .split(' ')
    .filter(Boolean)
    .every((w) => inQuestions.has(w) || tokens(w).some(isFood));
  return understood ? normalizeAllergens(asked) : [];
}

/** Takes the parts about allergies out, so that "no peanuts" does not look like a wish for peanuts. */
export const withoutAllergens = (text: string) =>
  text
    .replace(refused, ' ')
    .replace(harmful, ' ')
    .replace(labelled, ' ')
    .replace(/\b(?:allergic|allergy|allergies|intolerant|sensitive|reacts?) to [\w ]+(?:(?:,| and| or) [\w]+)*/g, ' ')
    .replace(/\b\w+ allergy\b/g, ' ');
