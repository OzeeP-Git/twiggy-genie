import { normalizeAllergens } from '../domain/allergens.ts';
import { tokens } from '../domain/text.ts';
import type { SortBy } from '../services/search.ts';
import { askedAllergens, findAllergens, withoutAllergens } from './allergies.ts';
import { plainNumbers, readLimit } from './numbers.ts';
import { readParty, type Party } from './people.ts';
import {
  avoidable,
  cuisines,
  devanagari,
  emoji,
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
  /** Told to: "cancel my order". */
  | 'cancel_order'
  /** Asked about it: "can I still cancel?" */
  | 'may_cancel'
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
  meal: string | null;
  openEnded: boolean;
  /** "The most expensive", "best rated place": what should come first. */
  rank: SortBy | null;
  /** "Do you have biryani?", "what is healthy?": wants an answer, and no change to the cart. */
  asksOnly: boolean;
  /** "Ok, get me one": takes up what was offered. */
  takesOffer: boolean;
  /** Words this parser has no meaning for. A language model may still understand them. */
  unclear: string[];
  /** More than one command: "make it two and add a naan". See commandsIn(). */
  several: boolean;
  /** One command, every word of it understood. Code can carry it out at once. */
  exact: boolean;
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

/** What code can carry out without a model, and the words that make up each command. */
const commands: Partial<Record<Intent, Set<string>>> = Object.fromEntries(
  Object.entries({
    greet: '',
    quantity: 'double',
    more: '',
    remove: 'remove delete take drop leave out off rid cancel',
    swap: 'swap replace switch exchange change out milder hotter',
    refine: 'switch change milder hotter expensive pricey costly price cost',
    show_cart: 'show view see check open cart',
    clear: 'clear empty start over reset cart remove delete drop take out everything all',
    usual: 'usual',
    again: 'repeat reorder',
    track: 'track status long until till confirmed placed ready coming late here done accepted delivered arrived yet',
    cancel_order: 'cancel',
    may_cancel: 'cancel still',
  } satisfies Partial<Record<Intent, string>>).map(([intent, words]) => [intent, new Set(tokens(words))]),
);
const verbs =
  'make|double|remove|delete|take out|take off|drop|leave out|get rid of|cancel|swap|replace|switch|exchange|change|clear|empty|reset|keep|add|put|get|order|give|bring|send';
/** Politeness and interjections around a command say nothing about it. */
const bare = (text: string) =>
  text
    .replace(
      /^(?:(?:hmm+|ok|okay|oh|no|nope|yes|yeah|actually|sorry|great|nice|cool|perfect|wait|hey|hi|well|good|genie|please|and|but|also|then|so|now|aur)\b[\s,.!]*)+/,
      '',
    )
    .replace(/(?:[\s,]+(?:please|pls|thanks|thank you|genie|now|too|as well))*[\s.!?]*$/, '');
const joint =
  /\s*(?:[,;&+]|[.!?]\s|\b(?:and then|and also|and|then|also|plus|but|phir)\b|(?<!\bek )\baur\b(?! (?:zyada |thoda )?(?:teekha|tikha|spicy|sasta)))\s*/;
const parts = (text: string) => bare(text).split(joint).filter(Boolean);
const ranks: [RegExp, SortBy][] = [
  [/\b(?:most (?:expensive|costly)|priciest|costliest)\b/, 'price_desc'],
  [/\b(?:cheap|cheapest|lowest price)\b/, 'price'],
  [/\b(?:spiciest|hottest|most spicy)\b/, 'spice'],
  [/\b(?:fastest|quickest|soonest)\b/, 'eta'],
  [
    /\b(?:place|restaurant|kitchen)s?\b.*\b(?:best|top|highest)\b|\b(?:best|top|highest)\b.*\b(?:place|restaurant|kitchen)s?\b/,
    'restaurant_rating',
  ],
  [/\b(?:best|top|highest)[- ]rat(?:ed|ing|ings)\b/, 'rating'],
];
const isQuestion =
  /^(?:what(?! about| if)s?|which|how (?!about)|who|where|when|why(?! not| dont)|is|are|does|do (?:you|they) (?:have|serve|sell|do)|(?:have you |you )?got any)\b/;
const isRequest =
  /\b(?:get|order|bring|send|give|add|buy|want|need|make|swap|replace|remove|put|cancel|ill|lets|let me|i will|(?:can|could|may) (?:i|we))\b/;
const takes =
  /^(?:sure |yes )?(?:(?:get|give|add|order|bring|send)(?: me| us)?|ill (?:take|have|go with)|i (?:want|will take|will have)|lets (?:have|take|get)) (?:one|it|that|that one|this|this one|those|them)$/;
/** "Don't cancel my order", "keep the vada": told to leave something as it is. "Why not swap it?" is a wish. */
const leavesAlone = new RegExp(
  `(?<!\\bwhy )\\b(?:dont|do not|not|never|no need to|shouldnt|should not) (?:\\w+ )?(?:${verbs})\\b|^(?:please )?keep (?:the|my|it|that|them|everything|all)\\b`,
);
const cancels =
  /^(?:(?:can|could|would|will) you |please |just |i (?:want|need) to |id like to |lets )*cancel(?: (?:it|that|this|(?:(?:my|the|that|this|our) )?(?:(?:last|latest|current|whole|entire) )?order))?$/;
const clears =
  /\b(?:clear|empty|reset) (?:it|everything|all|(?:(?:my|the|this) )?(?:whole )?(?:cart|basket|order))\b|\bstart (?:all )?over\b|^(?:clear|reset)$|\b(?:remove|delete|drop|take out) (?:everything|all(?: of (?:it|them|that|these|those))?)(?: from (?:my|the) cart)?$/;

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
      .replace(/(\p{Extended_Pictographic})\ufe0f?/gu, (_, e: string) => (emoji[e] ? ` ${emoji[e]} ` : ' '))
      .replace(/[\u0900-\u0965\u0970-\u097F]+/g, (w) => devanagari[w] ?? w),
  );
  // "do masala dosa" and nothing else: "do" is the Hindi two.
  const twoOf = /^do ([a-z ]+?)(?: please| pls)?$/.exec(lower)?.[1];
  const hindi = hindiMarkers.test(raw.toLowerCase()) || (twoOf != null && tokens(twoOf).every(isFood));
  let text = lower;
  if (hindi) for (const [pattern, replacement] of hinglish) text = text.replace(pattern, replacement);
  text = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^((?:and |oh |also |wait |ok |okay )*)(?:one (?:more|last)|another|last) thing\b[\s,:]*/, '$1');
  const core = bare(text);

  const words = lower
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  // "Yeah, why not" agrees. "Why not the dosa?" does not.
  const agreeing = words
    .join(' ')
    .replace(/\bwhy not$/, 'sure')
    .split(' ');
  // In Hinglish "do" is both "two" and "please do", so "do kar do" is an edit, not a yes.
  const setsQuantity = /\bmake it \d/.test(text);
  const plainYes =
    thumb.test(raw.trim()) ||
    (!setsQuantity &&
      words.length > 0 &&
      words.length <= 8 &&
      !raw.includes('?') &&
      agreeing.every((w) => yesWords.has(w)) &&
      yesCore.test(agreeing.join(' ')));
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
    /\b(?:remove|delete|take out|drop|take off|get rid of|leave out|cancel|dont want)\s+(?:the\s+|my\s+)?(.+)$/.exec(
      text,
    ) ??
    // "no vadas" is about a dish, "no nuts" about an allergen.
    (exclude_allergens.length ? null : /^(?:(?:and|but|ok|okay|hmm+)[\s,]+)*no (?:more )?([a-z ]+)$/.exec(text));
  const removes = remove && (tokens(remove[1]!).every(isFood) || !/^(?:\w+[\s,]+)*no /.test(text)) ? remove : null;
  const pick =
    /^(?:i(?:ll| will)? (?:take|have|want|go with)\s+)?(?:the\s+)?(?:option|number|no\.?)?\s*#?\s*(first|second|third|fourth|fifth|1|2|3|4|5)(?:st|nd|rd|th)?(?:\s+(?:one|option))?(?:\s+please)?[.!]*$/.exec(
      text,
    );
  const only = (list: string) => words.length > 0 && words.every((w) => list.split(' ').includes(w));

  if (plainYes) intent = 'yes';
  else if (only('hi hello hey hii namaste genie there good morning evening afternoon')) intent = 'greet';
  else if (only('thanks thank you so much great cool awesome nice shukriya dhanyavaad genie bye')) intent = 'thanks';
  else if (/\b(what can you do|how does this work|help me understand)\b/.test(text) || only('help')) intent = 'help';
  else if (leavesAlone.test(core)) intent = 'no';
  else if (cancels.test(core)) intent = 'cancel_order';
  else if (/\bcancel\w*\b/.test(text) && !known.length) intent = 'may_cancel';
  else if (
    /\b(where(?:s| is) (?:my|the) (?:order|food)|track|status|how long (?:will|until|till)|(?:is|has|was) my (?:order|food) (?:been |still |already )?(?:confirmed|placed|ready|coming|late|here|done|accepted|delivered|arrived))\b/.test(
      text,
    )
  )
    intent = 'track';
  else if (/\b(show|view|see|whats in|check|open)\b.*\bcart\b/.test(text) || text === 'cart') intent = 'show_cart';
  else if (clears.test(core) && !swap) intent = 'clear';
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
  } else if (removes) {
    intent = 'remove';
    target = tokens(removes[1]!);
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

  const position =
    ordinals[/\b(first|second|third|fourth|last)\b(?: (?:one|dish|item))?/.exec(text)?.[1] ?? ''] ?? null;
  const meant = commands[intent];
  const unclear = tokens(wantedText).filter(
    (w) =>
      !filler.has(w) &&
      !foods.has(w) &&
      !/^\d+$/.test(w) &&
      w.length > 2 &&
      !meant?.has(w) &&
      !(position !== null && w in ordinals),
  );
  const several = meant !== undefined && intent !== 'greet' && parts(lower).length > 1;
  const asksOnly =
    (intent === 'order' || intent === 'group') &&
    (isQuestion.test(core) || (/^any\b/.test(core) && /\?\s*$/.test(raw))) &&
    !isRequest.test(core);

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
    meal: /\b(breakfast|lunch|dinner|brunch|snack)\b/.exec(text)?.[1] ?? null,
    openEnded:
      /\b(anything|whatever|surprise me|you (?:choose|decide|pick)|your choice|up to you|dealers choice|whats good|(?:do|would|can) you (?:recommend|suggest)|(?:recommend|suggest) (?:me )?something|any (?:recommendations?|suggestions?|ideas?))\b/.test(
        text,
      ),
    rank: ranks.find(([pattern]) => pattern.test(text))?.[1] ?? null,
    asksOnly,
    takesOffer: takes.test(core),
    unclear,
    several,
    exact: meant !== undefined && !several && !unclear.length,
    compare,
    target,
    position,
    replacement,
    choice,
  };
}

/**
 * "Take out the vada and the idli, and add a naan" is three commands. A part without a verb goes on with the last one.
 * A model reads such messages as a whole. This is for the engine that has none.
 */
export function commandsIn(u: Understanding): Understanding[] {
  if (!u.several || u.intent === 'refine') return [u];
  const opening = new RegExp(`^(?:(?:can|could|would|will) you |please |just )*(${verbs})\\b`);
  let verb = '';
  return parts(u.raw.toLowerCase().replace(/[’']/g, '')).map((part) => {
    const own = opening.exec(part)?.[1];
    if (own) verb = own;
    const goesOn = !own && /^(?:make|remove|delete|take|drop|leave|get rid|cancel)/.test(verb);
    return understand(
      goesOn && !/^(?:no|one|another|\d+) /.test(part) && tokens(part).some(isFood) ? `${verb} ${part}` : part,
    );
  });
}
