import { normalizeAllergens } from '../domain/allergens.ts';
import type { Guests } from '../domain/party.ts';

const numbers: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
  'a couple': 2,
  'a couple of': 2,
  both: 2,
};
const N = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|a couple(?: of)?)';
const count = (word: string) => numbers[word] ?? Number(word);

const people = '(?:people|persons?|pax|guests?|friends?|adults?|folks|members|mates|colleagues|log|logon)';
/** Each of these gives the number of people at the table. */
const heads = [
  `\\b(?:party|group|family|team|table|gang|bunch|crowd) (?:of|for) ${N}\\b`,
  `\\b(?:feed|feeds|feeding|serve|serves|serving) (?:the |all |us )?${N}\\b`,
  `\\b${N} of us\\b`,
  `\\b(?:we are|we re|were|there are|we ?ll be|we will be|there ?ll be|there will be)(?: now)? ${N}\\b`,
  `\\bmake (?:it|that|this) for ${N}\\b`,
  `\\bfor ${N} ${people}\\b`,
  `\\b${N} ${people}\\b(?! (?:is|are|who|has|have|cant|cannot))`,
  `\\bfor (?:the |all )?${N}\\b(?! ?(?:rs|rupees|min|mins|minutes|hours?|plates?|portions?|days?|am|pm|oclock)\\b)`,
].map((pattern) => new RegExp(pattern));

const relative =
  '(?:my |the |our )?(?:wife|husband|mom|mum|mother|dad|father|sister|brother|son|daughter|friend|girlfriend|boyfriend|partner|boss|colleague|roommate|flatmate|grandmother|grandfather|grandma|grandpa|aunt|uncle|cousin|kid|child|baby)';
const subject = new RegExp(
  `(?:^|\\b)(?:${N}\\b|(${relative})\\b|(?:some|any|an?)(?:one| other)\\b|another\\b|the other\\b|s?hes?\\b)`,
);

const allergenWords =
  'peanuts?|groundnuts?|nuts?|tree nuts?|cashews?|almonds?|dairy|milk|lactose|gluten|wheat|soya?|eggs?|shellfish|prawns?|shrimps?|crabs?';
const listOfAllergens = `((?:(?:any|and|or|,)\\s*|(?:${allergenWords})\\b\\s*)+)`;
const avoids = new RegExp(
  `(?:allergic to|allergy to|intolerant to|cant (?:have|eat|take|do)|cannot (?:have|eat|take)|doesnt (?:eat|have|take)|dont (?:eat|have|take)|avoids?|no|without)\\s+${listOfAllergens}`,
);
const adjective = new RegExp(
  `\\b(${allergenWords})[- ](?:free|allergy|allergic|intolerant)\\b|\\bceliac\\b|\\bcoeliac\\b`,
);

interface Needs {
  diet?: string;
  allergens: string[];
  max_spice?: number;
}
function needsIn(clause: string): Needs {
  const needs: Needs = { allergens: [] };
  if (/\bjains?\b/.test(clause)) needs.diet = 'jain';
  else if (/\bvegans?\b/.test(clause)) Object.assign(needs, { diet: 'veg', allergens: ['dairy', 'egg'] });
  else if (/\beggetarians?\b/.test(clause)) needs.diet = 'eggetarian';
  else if (/\bnon[- ]?veg(?:etarian)?s?\b|\bmeat[- ]eaters?\b/.test(clause)) needs.diet = 'nonveg';
  else if (/\bveg(?:etarian|gie)?s?\b/.test(clause)) needs.diet = 'veg';
  const refused = avoids.exec(clause)?.[1]?.match(new RegExp(`\\b(?:${allergenWords})\\b`, 'g')) ?? [];
  const word = adjective.exec(clause);
  const single = word ? [word[1] ?? 'gluten'] : [];
  needs.allergens = normalizeAllergens([...needs.allergens, ...refused, ...single]);
  if (/\b(?:mild|not spicy|no spice|cant handle spice|not too spicy)\b/.test(clause)) needs.max_spice = 1;
  return needs;
}
const special = (n: Needs) => n.diet !== undefined || n.allergens.length > 0 || n.max_spice !== undefined;

export interface Party {
  guests: Guests[];
  people: number;
  /** Someone at the table has needs of their own. */
  mixed: boolean;
  /** The message without the parts about single people, so that their needs are not taken for everyone's. */
  rest: string;
}

/**
 * Reads who is eating from a message: "dinner for four, one is Jain and two can't have dairy".
 * Returns null when it is about one person. Expects lower case text without apostrophes.
 */
export function readParty(text: string): Party | null {
  let total = 0;
  let headline = '';
  for (const pattern of heads) {
    const found = pattern.exec(text);
    if (!found || count(found[1]!) < 2) continue; // "one of us is Jain" is about one guest, not the head count
    total = count(found[1]!);
    headline = found[0];
    break;
  }
  // "me and two friends", "movie night with five friends"
  const alsoMe =
    /\b(?:me|i|myself) and\b|\band (?:me|i|myself)\b|\bplus me\b|\bwith (?:my )?\w+ (?:friends|colleagues|mates|guests|others)\b/.test(
      text,
    );
  // Cut the message into statements. "nuts and dairy" stays together, "one is jain and one is vegan" does not.
  const marked = headline ? text.replace(headline, ' # ') : text;
  const cut = marked.split(
    new RegExp(
      `[.;:!?]+|,(?!\\s*(?:and |or )?(?:${allergenWords})\\b)|\\b(?:and|but|while|plus|with)\\b(?!\\s*(?:${allergenWords})\\b)`,
    ),
  );
  const guests: Guests[] = [];
  const rest: string[] = [];
  let previous: Guests | null = null;
  for (const clause of cut.map((c) => c.trim()).filter(Boolean)) {
    const needs = needsIn(clause);
    const who = subject.exec(clause.replace(/#/g, ' '));
    if (special(needs) && who) {
      const { diet, allergens, max_spice } = needs;
      previous = {
        count: who[1] ? count(who[1]) : 1,
        ...(diet ? { diet } : {}),
        ...(allergens.length ? { allergens } : {}),
        ...(max_spice === undefined ? {} : { max_spice }),
      };
      guests.push(previous);
    } else if (
      previous &&
      special(needs) &&
      /^(?:is |are |also |who |has |have )*(?:allergic|cant|cannot|doesnt|dont|avoids?|jain|vegan|veg)/.test(clause)
    ) {
      // "one is jain and allergic to nuts" goes on about the same person.
      if (needs.diet) previous.diet = needs.diet;
      previous.allergens = [...new Set([...(previous.allergens ?? []), ...needs.allergens])];
    } else {
      rest.push(clause);
      previous = null;
    }
  }
  // "me and two friends" are three.
  if (alsoMe && /friends|colleagues|mates|guests|others/.test(headline)) total++;
  const named = guests.reduce((sum, g) => sum + g.count!, 0);
  if (!total) total = named + (alsoMe || named === 1 ? 1 : 0);
  if (!headline && !named) return null;
  total = Math.max(total, named);
  if (total < 2 || total > 30) return null;
  // A single guest without a head count is just "my friend is Jain": then the whole order should suit them.
  if (!headline && !alsoMe && guests.length < 2 && named < 2) return null;
  if (total > named) guests.unshift({ count: total - named });
  return { guests, people: total, mixed: named > 0, rest: rest.join(', ').replace(/#/g, headline) };
}
