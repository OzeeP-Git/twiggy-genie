import { normalizeAllergens } from '../domain/allergens.ts';
import { tokens } from '../domain/text.ts';
import { askedAllergens, findAllergens, withoutAllergens } from './allergies.ts';
import { plainNumbers, readLimit } from './numbers.ts';
import { readParty, type Party } from './people.ts';
import {
  avoidable,
  cuisines,
  devanagari,
  filler,
  foods,
  hindiMarkers,
  hinglish,
  isCuisine,
  isFood,
  noCore,
  num,
  thumb,
  toNumber,
  yesCore,
  yesWords,
} from './words.ts';

export type Intent =
  | 'greet'
  | 'thanks'
  | 'help'
  | 'yes'
  | 'no'
  | 'cancel_order'
  | 'track'
  | 'show_cart'
  | 'clear'
  /** What this person orders most. */
  | 'usual'
  /** Their last order once more. */
  | 'again'
  | 'history'
  /** What else the restaurant of the cart has. */
  | 'menu'
  /** A question about what is in the cart: "is the paneer spicy?" */
  | 'about'
  | 'swap'
  | 'remove'
  | 'quantity'
  | 'more'
  | 'refine'
  | 'choose'
  | 'group'
  | 'order';
export interface Understanding {
  /** What the user typed. text is the same with Hinglish turned into English, for the parser only. */
  raw: string;
  text: string;
  hindi: boolean;
  intent: Intent;
  /** Who is eating, when that is more than one person and they did not simply name one dish for all. */
  party: Party | null;
  /** Every word is an agreement. Only this can place an order without a model in the loop. */
  plainYes: boolean;
  /** Agreement in looser words, with no edits, doubts or questions. Needed before a model may place an order. */
  looksAffirmative: boolean;
  /** Dish words we know. unknown holds what is left over and may name a dish Twiggy does not have. */
  quantity: number | null;
  food: string[];
  unknown: string[];
  /** Filled when one message names several dishes. */
  dishes: { food: string[]; quantity: number }[];
  cuisine: string | null;
  restaurant: string | null;
  max_total: number | null;
  max_price: number | null;
  max_eta: number | null;
  min_spice: number | null;
  max_spice: number | null;
  exclude_allergens: string[];
  /** "Does it have nuts?": what a question is about, if it is about allergens only. */
  asks_allergens: string[];
  veg_only: boolean;
  jain: boolean;
  vegan: boolean;
  light: boolean;
  cheap: boolean;
  meal: string | null;
  openEnded: boolean;
  /** Words this parser has no meaning for. A language model may still understand them. */
  unclear: string[];
  compare: 'less_spicy' | 'more_spicy' | 'cheaper' | 'faster' | 'different' | null;
  target: string[];
  /** "the first one": which cart line is meant, counted from 1. -1 is the last. */
  position: number | null;
  replacement: string | null;
  choice: number | null;
}

/** What should be different about the next dish. The first pattern that fits wins. */
const comparisons: [RegExp, NonNullable<Understanding['compare']>][] = [
  [/\b(?:less spicy|not (?:so|too|that) spicy|milder|less hot)\b/, 'less_spicy'],
  [/\b(?:more spicy|spicier|hotter)\b/, 'more_spicy'],
  [/\b(?:cheaper|less expensive|lower price|costs? less|(?:too|so|bit) (?:pricey|expensive|costly))\b/, 'cheaper'],
  [/\b(?:faster|quicker|sooner)\b/, 'faster'],
  [/\b(?:something|anything|some other|a) (?:else|different|thing else|different one)\b/, 'different'],
  [
    /\b(?:another|different|some other|other) (?:places?|restaurants?|kitchens?|options?)\b|\bsomewhere else\b/,
    'different',
  ],
  // "make it vegetarian": another dish. The diet itself is read separately.
  [
    /\b(?:make|turn) (?:it|that|this|them) (?:into )?(?:something |a )?(?:(?:pure|fully) )?(?:veg|vegetarian|jain|vegan)\b/,
    'different',
  ],
  [/\b(?:veg|vegetarian|jain|vegan) (?:version|one|instead)\b/, 'different'],
];
const asksAbout =
  /^(?:is|are|does|do|has|have|how (?:many|much|spicy)|whats in|what is in)\b.*\b(?:spicy|hot|(?:pea)?nuts?|dairy|milk|gluten|soy|eggs?|shellfish|allergens?|contains?|veg|vegetarian|vegan|jain|calories?|ingredients?|healthy|rated|rating|cost)\b/;
const ordinals: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, last: -1 };

/**
 * Turns a message (English, Hinglish or common Devanagari) into facts the code can act on.
 * Genie uses it in both engines: limits and allergies are taken from the user's own words here and then
 * enforced on every tool call, so they do not depend on a language model remembering them.
 */
export function understand(raw: string): Understanding {
  const lower = plainNumbers(
    raw
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[’']/g, '')
      .replace(/[\u0900-\u0965\u0970-\u097F]+/g, (w) => devanagari[w] ?? w),
  );
  // "do masala dosa" and nothing else: "do" is the Hindi two.
  const twoOf = /^do ([a-z ]+?)(?: please| pls)?$/.exec(lower)?.[1];
  const hindi = hindiMarkers.test(raw.toLowerCase()) || (twoOf != null && tokens(twoOf).every(isFood));
  let text = lower;
  if (hindi) for (const [pattern, replacement] of hinglish) text = text.replace(pattern, replacement);
  text = text.replace(/\s+/g, ' ').trim();

  const words = lower
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  // In Hinglish "do" is both "two" and "please do", so "do kar do" is an edit, not a yes.
  const setsQuantity = /\bmake it \d/.test(text);
  const plainYes =
    thumb.test(raw.trim()) ||
    (!setsQuantity &&
      words.length > 0 &&
      words.length <= 8 &&
      !raw.includes('?') &&
      words.every((w) => yesWords.has(w)) &&
      yesCore.test(words.join(' ')));
  const looksAffirmative =
    plainYes ||
    (!setsQuantity &&
      yesCore.test(words.join(' ')) &&
      !noCore.test(words.join(' ')) &&
      !raw.includes('?') &&
      words.length <= 14);

  const money = readLimit(text);
  const limit = money?.amount ?? null;
  const perDish = limit != null && /\b(each|per (?:dish|plate|person|head)|apiece)\b/.test(text);
  const eta =
    /\b(?:in|within|under|less than|by)\s*(?:about\s*)?(\d{1,3})\s*(?:min|mins|minutes?)\b/.exec(text) ??
    /\b(\d{1,3})\s*(?:min|mins|minutes?)\s*(?:max|or less|delivery)\b/.exec(text);
  const max_eta = eta
    ? Number(eta[1])
    : /\b(?:in|within) half an hour\b/.test(text)
      ? 30
      : /\b(?:in|within) an hour\b/.test(text)
        ? 60
        : null;

  const compare = comparisons.find(([pattern]) => pattern.test(text))?.[1] ?? null;
  const party = readParty(text);
  // What one guest cannot eat is that guest's business. The rest of the message is about everyone.
  const forAll = party?.mixed ? party.rest : text;
  const asks_allergens = askedAllergens(raw, text);
  const exclude_allergens = findAllergens(forAll);
  const vegan = /\bvegan\b/.test(forAll);
  const jain = /\bjain\b|\bno onions?\b[\w ,]*\bgarlic\b/.test(forAll);

  const from =
    /\bfrom\s+(?!the same|there|here|my|that|this|a |any|another|other|some|elsewhere|different)([a-z0-9][a-z0-9 &]*?)(?=\s*(?:,|\.|!|\?|$)|\s+(?:whatever|please|under|below|without|with|no|and|for|in \d|anything|get|order|give|send|bring|i|we|instead)\b)/.exec(
      text,
    );
  const cuisine = cuisines.find(([p]) => p.test(text))?.[1] ?? null;

  // Quantity: "make it two", "10 paneer biryanis", "for two", "2x", but never prices, minutes or restaurant numbers.
  const cleaned = text
    .replace(money?.said ?? '\u0000', ' ')
    .replace(eta?.[0] ?? '\u0000', ' ')
    .replace(from?.[0] ?? '\u0000', ' ');
  const qty =
    new RegExp(`\\bmake (?:it|that|them|this|the \\w+(?: \\w+)?|\\w+)(?: to)? ${num}\\b`).exec(cleaned) ??
    new RegExp(
      `\\b${num}\\s*(?:x|plates?|portions?|servings?|more|of (?:those|them|these|it|that)(?! (?:is|are|has|have|cant|cannot|doesnt|dont)))\\b`,
    ).exec(cleaned) ??
    new RegExp(`\\bfor (?:the )?${num}\\b(?!\\s*(?:rs|rupees|min))`).exec(cleaned) ??
    /\bx\s*(\d{1,2})\b/.exec(cleaned) ??
    new RegExp(`(?:^|\\b(?:order|want|need|get|get me|add|have|send|and|me)\\s+)${num}\\s+(?=[a-z])`).exec(cleaned);
  let quantity = qty ? toNumber(qty[1]!) : null;
  if (quantity == null) {
    // A bare number right in front of a dish: "ordr 2 panner biriyani".
    const list = cleaned.split(/[^\p{L}\p{N}]+/u);
    const i = list.findIndex(
      (w, n) =>
        new RegExp(`^${num}$`).test(w) && [list[n + 1], list[n + 2]].some((next) => next && tokens(next).some(isFood)),
    );
    if (i >= 0) quantity = toNumber(list[i]!);
  }
  if (/\bdouble (it|that)\b/.test(text)) quantity = 2;
  if (/\b(one more|another one|another)\b/.test(text) && quantity == null) quantity = 1;

  // An allergen named as something to avoid is not something they want to eat.
  const wantedText = withoutAllergens(cleaned)
    .replace(/\b(?:no|without|avoid|skip|except|nothing with)\s+(?:any\s+)?\w+/g, ' ')
    .replace(/\b(?:cant|cannot|doesnt|dont|shouldnt|never) (?:have|eat|take|want|like) [\w ]+/g, ' ');
  // Background in an earlier sentence ("prawns put me in hospital") is not part of the order.
  const sentence = wantedText.split(/[.!?;]+/).findLast((part) => tokens(part).some(isFood)) ?? wantedText;
  const unwanted = (food: string) => normalizeAllergens([food]).some((a) => exclude_allergens.includes(a));
  const known = tokens(sentence).filter((w) => isFood(w) && !(avoidable.has(w) && unwanted(w)));
  // "one masala dosa and two medu vadas"
  const segments = sentence
    .split(/\band\b|,|\bplus\b|\bwith\b|&|\+/)
    .map((part) => ({ food: tokens(part).filter(isFood), n: new RegExp(`\\b${num}\\b`).exec(part) }))
    .filter((part) => part.food.length);
  const dishes =
    segments.length > 1
      ? segments.map((part) => ({ food: part.food, quantity: part.n ? toNumber(part.n[1]!) : 1 }))
      : [];
  // "dinner", "something" or a cuisine already says what they want, so stray words are just chat.
  const generic =
    cuisine != null || /\b(food|meal|dinner|lunch|breakfast|brunch|snack|something|anything|surprise me)\b/.test(text);
  const leftover = generic
    ? []
    : tokens(wantedText).filter((w) => !filler.has(w) && !foods.has(w) && !/^\d+$/.test(w) && w.length > 2);

  let intent: Intent = 'order',
    target: string[] = [],
    replacement: string | null = null,
    choice: number | null = null;
  const instead = /^(.+?) instead of (?:the )?(.+)$/.exec(text);
  const swap =
    /\b(?:swap|replace|switch|exchange|change)\s+(?:out\s+)?(?:the\s+|my\s+)?(.+?)\s+(?:for|with|to|by)\s+(.+)$/.exec(
      text,
    );
  const remove =
    /\b(?:remove|delete|take out|drop|take off|get rid of|leave out|dont want)\s+(?:the\s+|my\s+)?(.+)$/.exec(text);
  const pick =
    /^(?:i(?:ll| will)? (?:take|have|want|go with)\s+)?(?:the\s+)?(?:option|number|no\.?)?\s*#?\s*(first|second|third|fourth|fifth|1|2|3|4|5)(?:st|nd|rd|th)?(?:\s+(?:one|option))?(?:\s+please)?[.!]*$/.exec(
      text,
    );
  const only = (list: string) => words.length > 0 && words.every((w) => list.split(' ').includes(w));

  if (plainYes) intent = 'yes';
  else if (only('hi hello hey hii namaste genie there good morning evening afternoon')) intent = 'greet';
  else if (only('thanks thank you so much great cool awesome nice shukriya dhanyavaad genie bye')) intent = 'thanks';
  else if (/\b(what can you do|how does this work|help me understand)\b/.test(text) || only('help')) intent = 'help';
  else if (/\bcancel\b.*\b(order|it)\b/.test(text)) intent = 'cancel_order';
  else if (/\b(where(?:s| is) (?:my|the) (?:order|food)|track|status|how long (?:will|until|till))\b/.test(text))
    intent = 'track';
  else if (/\b(show|view|see|whats in|check|open)\b.*\bcart\b/.test(text) || text === 'cart') intent = 'show_cart';
  else if (/\b(clear|empty|start over|reset)\b/.test(text) && !swap) intent = 'clear';
  else if (/\busual\b/.test(text)) intent = 'usual';
  else if (
    /\b(?:same as last time|(?:last order|same) again|repeat (?:my|the)|order (?:\w+ )?again|reorder)\b/.test(text)
  )
    intent = 'again';
  else if (!known.length && /\b(?:last time|last order|previous orders?|order history|past orders?)\b/.test(text))
    intent = 'history';
  else if (
    !known.length &&
    /\bwhat else\b|\bwhat (?:do|does) (?:they|it) (?:have|serve)\b|\b(?:the|their|full) menu\b/.test(text)
  )
    intent = 'menu';
  else if (
    asks_allergens.length ||
    (asksAbout.test(text) && !/\b(?:you|get|order|add|find|something|anything|want|there)\b/.test(text))
  )
    intent = 'about';
  else if (pick) {
    intent = 'choose';
    choice = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 }[pick[1]!] ?? Number(pick[1]);
  } else if (instead) {
    intent = 'swap';
    target = tokens(instead[2]!);
    replacement = instead[1]!;
  } else if (swap) {
    intent = 'swap';
    target = tokens(swap[1]!);
    replacement = swap[2]!;
  } else if (remove) {
    intent = 'remove';
    target = tokens(remove[1]!);
  } else if (
    new RegExp(
      `\\b(make (?:it|that|them|this|the|\\w+)\\b.*\\b${num}\\b|double (?:it|that)|${num} of (?:them|those|these|it|that)(?! (?:is|are|has|have|cant|cannot|doesnt|dont)))`,
    ).test(text) &&
    quantity != null
  ) {
    intent = 'quantity';
    target = known;
  } else if (/\b(one more|another one|\d+ more|two more|three more)\b/.test(text)) {
    intent = 'more';
    target = known;
  } else if (new RegExp(`\\b${num} (?:less|fewer)\\b`).test(text)) {
    intent = 'more';
    target = known;
    quantity = -toNumber(new RegExp(`\\b${num} (?:less|fewer)\\b`).exec(text)![1]!);
  } else if (compare && !known.length && !cuisine) intent = 'refine';
  else if (
    /^(no|nope|nah|not now|nahi|mat karo|rehne do|dont|do not|stop|wait|hold on|cancel|leave it|not yet)\b/.test(
      lower,
    ) &&
    !known.length &&
    !cuisine &&
    !leftover.length &&
    !exclude_allergens.length &&
    !jain
  )
    intent = 'no';

  // "dinner for four" is a meal to plan. "biryani for four" is four biryanis, unless someone cannot have it.
  const group = intent === 'order' && party !== null && (party.mixed || (!known.length && !leftover.length && !from));
  if (group) intent = 'group';

  // "let's do four plates": a number and nothing to eat is about what is already in the cart.
  if (
    intent === 'order' &&
    quantity != null &&
    !known.length &&
    !leftover.length &&
    !generic &&
    !from &&
    !cuisine &&
    limit == null &&
    max_eta == null &&
    !/\b(spicy|light|jain|vegan|cheap)\b/.test(text)
  )
    intent = 'quantity';

  return {
    raw,
    text,
    hindi,
    intent,
    plainYes,
    looksAffirmative,
    quantity: group ? party.people : quantity,
    party: group ? party : null,
    food: known,
    dishes,
    unknown: known.length ? [] : leftover,
    cuisine,
    restaurant: from && !isCuisine(from[1]!) ? from[1]!.trim() : null,
    max_total: perDish ? (group ? limit * party.people : null) : limit,
    max_price: perDish && !group ? limit : null,
    max_eta,
    min_spice:
      !compare && /\b(spicy|fiery|hot and spicy)\b/.test(text) && !/\b(not|non|no|nothing) spicy\b/.test(text)
        ? 3
        : null,
    max_spice: /\b(mild|not spicy|non spicy|no spice|nothing spicy)\b/.test(forAll)
      ? 1
      : /\bnot (?:too|so|very|that) (?:spicy|hot)\b/.test(forAll)
        ? 2
        : null,
    exclude_allergens: vegan ? [...new Set([...exclude_allergens, 'dairy', 'egg'])] : exclude_allergens,
    asks_allergens,
    veg_only: vegan || (/\b(veg|vegetarian|veggie)\b/.test(forAll) && !/\bnon[- ]?veg/.test(forAll)),
    jain,
    vegan,
    light: /\blight\b/.test(text),
    cheap: /\bcheap(est)?\b/.test(text),
    meal: /\b(breakfast|lunch|dinner|brunch|snack)\b/.exec(text)?.[1] ?? null,
    openEnded:
      /\b(anything|whatever|surprise me|you (?:choose|decide|pick)|your choice|up to you|dealers choice|whats good|(?:do|would|can) you (?:recommend|suggest)|(?:recommend|suggest) (?:me )?something|any (?:recommendations?|suggestions?|ideas?))\b/.test(
        text,
      ),
    unclear: tokens(wantedText).filter((w) => !filler.has(w) && !foods.has(w) && !/^\d+$/.test(w) && w.length > 2),
    compare,
    target,
    position: ordinals[/\b(first|second|third|fourth|last)\b(?: (?:one|dish|item))?/.exec(text)?.[1] ?? ''] ?? null,
    replacement,
    choice,
  };
}
