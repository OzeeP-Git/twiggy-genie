import { normalizeAllergens } from '../domain/allergens.ts';
import { tokens } from '../domain/text.ts';

/**
 * Turns a message (English, Hinglish or common Devanagari) into facts the code can act on.
 * Genie uses it in both engines: limits and allergies are taken from the user's own words here and then
 * enforced on every tool call, so they do not depend on a language model remembering them.
 */
const devanagari: Record<string, string> = {
  'मुझे': 'mujhe', 'कुछ': 'kuch', 'तीखा': 'teekha', 'चाहिए': 'chahiye', 'हाँ': 'haan', 'हां': 'haan', 'नहीं': 'nahi', 'पनीर': 'paneer', 'बिरयानी': 'biryani',
  'चिकन': 'chicken', 'डोसा': 'dosa', 'इडली': 'idli', 'मीठा': 'meetha', 'खाना': 'khana', 'दो': 'do', 'एक': 'ek', 'तीन': 'teen', 'प्लेट': 'plate', 'मूंगफली': 'mungfali',
  'बिना': 'bina', 'के': 'ke', 'अंदर': 'andar', 'सस्ता': 'sasta', 'कम': 'kam', 'ऑर्डर': 'order', 'करो': 'karo', 'कर': 'kar', 'और': 'aur', 'चावल': 'rice', 'रुपये': 'rupees', 'मिनट': 'minutes', 'में': 'mein',
};
const hinglish: [RegExp, string][] = [
  [/\b(\d+)\s*(?:rs|rupaye|rupees|rupay)?\s*(?:ke|se)\s*(?:andar|neeche|niche|kam)(?:\s*(?:mein|me))?\b/g, 'under $1'],
  [/\b(\d+)\s*(?:min|minute|minutes)\s*(?:mein|me|ke andar)\b/g, 'in $1 minutes'],
  [/\b(?:kam|thoda kam|zyada nahi)\s+(?:teekha|tikha|teekhi|spicy)\b/g, 'less spicy'],
  [/\b(?:zyada|aur)\s+(?:teekha|tikha|spicy)\b/g, 'more spicy'],
  [/\b(?:teekha|tikha|teekhi|masaledar|chatpata|chatpati)\b/g, 'spicy'],
  [/\b(?:sasta wala|aur sasta|thoda sasta)\b/g, 'cheaper'], [/\b(?:sasta|saste|sasti)\b/g, 'cheap'],
  [/\b(?:meetha|mithai)\b/g, 'dessert'], [/\bhalka\b/g, 'light'],
  [/\b(?:mungfali|moongphali)\b/g, 'peanut'], [/\bdoodh\b/g, 'milk'], [/\b(?:anda|ande)\b/g, 'egg'], [/\b(?:murgh|murg|murga)\b/g, 'chicken'], [/\bkaju\b/g, 'cashew'],
  [/\bbina\s+(\w+)(?:\s+(?:ke|ka|wala))?\b/g, 'without $1'], [/\b(\w+)\s+(?:se\s+)allergy(?:\s+hai)?\b/g, 'allergic to $1'],
  [/\b(\w+)\s+(?:ki|ke)\s+jagah\s+(.+?)(?:\s+(?:kar|daal|dal|laga|de)\s*(?:do|dijiye|dena))?$/g, 'swap $1 for $2'], [/\b(\w+)\s+(?:hata|nikal)\s*(?:do|dijiye|dena)?\b/g, 'remove $1'],
  [/\bek aur\b/g, 'one more'], [/\b(?:hamesha wala|wahi wala|roz wala)\b/g, 'my usual'],
  [/\b(?:order|khana)\s+(?:kahan|kaha)\s+(?:hai|pahuncha)\b/g, 'where is my order'], [/\bkab (?:tak )?(?:aayega|ayega|milega)\b/g, 'where is my order'],
  [/\border cancel (?:kar|karo|kardo)\b(?: do)?/g, 'cancel my order'], [/\bcart (?:dikhao|dikha do)\b/g, 'show cart'],
  [/\bbhook lagi(?: hai)?\b/g, 'i am hungry'], [/\b(?:kuch bhi|jo bhi)\b/g, 'anything'],
  [/\bdo\s+(?=(?:plates?|biryani|dosa|paneer|idli|vada|roll|thali|chicken|egg|masala|kar(?!o)\b)\w*)/g, '2 '],
  [/\bek\s+(?=(?:plate|biryani|dosa|paneer|idli|thali|chicken|egg|masala))/g, '1 '], [/\bteen\s+(?=\w)/g, '3 '], [/\bchaar\s+(?=\w)/g, '4 '], [/\bpaanch\s+(?=\w)/g, '5 '],
  [/\b(?:2|do) kar (?:do|dijiye|dena)\b/g, 'make it 2'], [/\b(?:3|teen) kar (?:do|dijiye|dena)\b/g, 'make it 3'], [/\b(\d+) kar (?:do|dijiye|dena)\b/g, 'make it $1'],
  [/\b(?:mangwa do|manga do|mangwao|bhej do|bhejo|order kar do|order karo|khana hai|chahiye|dila do|de do|dedo)\b/g, 'order'],
  [/\b(?:mujhe|mereko|hume|humko|kuch|koi|yaar|bhai|zara|hai|hain|mein|ka|ki|ke|wala|wali|liye|aur)\b/g, ' '],
];
const hindiMarkers = /[\u0900-\u097F]|\b(mujhe|kuch|chahiye|haan|nahi|teekha|tikha|mangwa|manga do|bhej do|bhook|karo|kar do|bina|jagah|hata do|sasta|andar|yaar|bhai|hai|dikhao|meetha|theek|wala|acha|accha|rehne do|khana)\b/;

const yesWords = new Set('yes yeah yep yup ya yess y ok okay k sure confirm confirmed go ahead proceed place order it do please haan han ha ji haanji theek thik hai kar karo kardo pakka bilkul fine good perfect great sounds looks now that thats this the lets is a done absolutely definitely correct right cool book done'.split(' '));
const yesCore = /\b(yes|yeah|yep|yup|ya|yess|ok|okay|sure|confirm|confirmed|go ahead|proceed|place it|place order|place the order|order it|do it|haan|han|haanji|theek|thik|kar do|kardo|pakka|bilkul|perfect|absolutely|definitely|sounds good|looks good|thats fine|fine|book it)\b/;
const noCore = /\b(no|nope|nah|not|dont|do not|never|stop|wait|hold on|cancel|nahi|mat|rehne do|later|instead|but|without|change|remove|add|swap)\b/;

const numberWords: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, dozen: 12, couple: 2, single: 1, double: 2, both: 2 };
const num = '(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|a dozen|dozen|a couple of|a couple)';
const toNumber = (s: string) => (/^\d+$/.test(s) ? Number(s) : numberWords[s.replace(/^a | of$/g, '').trim()] ?? 1);

const foods = new Set(tokens('biryani paneer dosa idli sambar vada upma chicken mutton prawn crab fish egg rice noodles manchurian chilli schezwan hakka kung pao gobi thali paratha dal makhani naan butter masala kadai chole bhature jeera rogan josh curry fry roll kathi pav bhaji bhel puri pani dabeli khichdi millet quinoa sprouts tikka bowl grilled brownie chocolate gulab jamun rasmalai custard fruit chikki lemon mysore chettinad rava medu dum hyderabadi pizza burger sushi momos momo pasta sandwich shawarma kebab icecream cake coffee tea chai juice coke soup samosa halwa lassi kheer jalebi fries taco ramen korma vindaloo tandoori peanut aloo'));
const cuisines: [RegExp, string][] = [
  [/\bsouth indian\b/, 'South Indian'], [/\bnorth indian\b|\bpunjabi\b/, 'North Indian'], [/\b(indo )?chinese\b/, 'Chinese'], [/\bstreet food\b|\bchaat\b|\bsnacks?\b/, 'Street Food'],
  [/\bhealthy\b|\bsalads?\b/, 'Healthy'], [/\bdesserts?\b|\bsweets?\b|\bsweet dish\b|\bsomething sweet\b/, 'Desserts'], [/\bseafood\b/, 'Seafood'],
];
export const isFood = (word: string) => foods.has(word);
/** Words that carry no food meaning, so what is left over after removing them is a name to search for. */
const filler = new Set(tokens(`i im am want need would like get got give send bring have eat find show can could you we us our order ordering me my something some any anything food meal lunch dinner breakfast brunch snack tonight today now please pls hey hi hello genie
 under below within less than max maximum upto up budget rs rupees inr ₹ minutes minute mins min hour half arrive arrives arriving delivered delivery that which is are it its and or with without no not free allergic allergy to from for the of in on at by one two three four five six seven eight nine ten people person friends family office team party
 nice good best tasty yummy great cheap cheaper fast faster quick quickly soon spicy spicier spice hot mild light heavy less more too very really veg vegetarian non nonveg jain vegan pure also add another new different else other same this these those them there here surprise whatever they recommend recommended recommends their your choose decide pick
 actually dunno wait hmm okay ok yes no yeah sorry oh well so but if then than instead rather total fancy nothing nah maybe probably really kid son daughter wife husband mom dad boss colleague guest can cant cannot dont doesnt ill id lets re ve ask right pre approve approved without
 hungry starving craving mood love just only maybe thing things option make let lets do does be portion portions plate plates serving servings each per rupee dish cuisine style type kind indian south north chinese street healthy dessert sweet seafood
 peanut nut dairy milk gluten wheat soy egg shellfish lactose`));

export type Intent = 'greet' | 'thanks' | 'help' | 'yes' | 'no' | 'cancel_order' | 'track' | 'show_cart' | 'clear' | 'usual' | 'swap' | 'remove' | 'quantity' | 'more' | 'refine' | 'choose' | 'order';
export interface Understanding {
  /** What the user typed. text is the same with Hinglish turned into English, for the parser only. */
  raw: string; text: string; hindi: boolean; intent: Intent;
  /** Every word is an agreement. Only this can place an order without a model in the loop. */
  plainYes: boolean;
  /** Agreement in looser words, with no edits, doubts or questions. Needed before a model may place an order. */
  looksAffirmative: boolean;
  /** Dish words we know. unknown holds what is left over and may name a dish Twiggy does not have. */
  quantity: number | null; food: string[]; unknown: string[];
  /** Filled when one message names several dishes. */
  dishes: { food: string[]; quantity: number }[]; cuisine: string | null; restaurant: string | null;
  max_total: number | null; max_price: number | null; max_eta: number | null; min_spice: number | null; max_spice: number | null;
  exclude_allergens: string[]; veg_only: boolean; jain: boolean; vegan: boolean; light: boolean; cheap: boolean; meal: string | null; openEnded: boolean;
  /** Words this parser has no meaning for. A language model may still understand them. */
  unclear: string[];
  compare: 'less_spicy' | 'more_spicy' | 'cheaper' | 'faster' | 'different' | null;
  target: string[]; replacement: string | null; choice: number | null;
}

function findAllergens(text: string): string[] {
  const found: string[] = [];
  const strict = 'peanuts?|groundnuts?|nuts?|tree nuts?|cashews?|almonds?|dairy|milk|lactose|gluten|wheat|soya?|soy sauce|eggs?|shellfish|prawns?|shrimps?|crabs?';
  const refuses = '(?:cant|cannot|can not|doesnt|dont|does not|do not|shouldnt|should not|must not|wont|never) (?:have|eat|eats|take|tolerate|handle|do|want|like)(?: any)?';
  for (const m of text.matchAll(new RegExp(`\\b(?:no|without|nothing with|avoid|avoids|avoiding|skip|except|minus|zero|${refuses})\\s+((?:(?:any|the|and|or)\\s+|(?:${strict})(?:\\s*,\\s*|\\s+|$))+)`, 'g'))) {
    found.push(...(m[1]!.match(new RegExp(`\\b(?:${strict})\\b`, 'g')) ?? []));
  }
  for (const m of text.matchAll(new RegExp(`\\b(${strict})[- ]?free\\b`, 'g'))) found.push(m[1]!);
  for (const m of text.matchAll(/\b(\w+) allergy\b/g)) if (!/^(an|any|my|the|food|no|have|with)$/.test(m[1]!)) found.push(m[1]!);
  for (const m of text.matchAll(/\b(?:allergic|allergy|allergies|intolerant|sensitive|reacts?) to ([\w ,]+?)(?=$|[.!?;]| but | so | please| under | i | we | then )/g)) {
    found.push(...m[1]!.split(/,|\band\b|\bor\b/).map((s) => s.trim()).filter((s) => s && s.split(' ').length <= 2));
  }
  return normalizeAllergens(found);
}

export function understand(raw: string): Understanding {
  const lower = raw.normalize('NFKC').toLowerCase().replace(/[’']/g, '').replace(/[\u0900-\u097F]+/g, (w) => devanagari[w] ?? w);
  const hindi = hindiMarkers.test(raw.toLowerCase());
  let text = lower;
  if (hindi) for (const [pattern, replacement] of hinglish) text = text.replace(pattern, replacement);
  text = text.replace(/\s+/g, ' ').trim();

  const words = lower.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  // In Hinglish "do" is both "two" and "please do", so "do kar do" is an edit, not a yes.
  const setsQuantity = /\bmake it \d/.test(text);
  const plainYes = !setsQuantity && words.length > 0 && words.length <= 8 && !raw.includes('?') && words.every((w) => yesWords.has(w)) && yesCore.test(words.join(' '));
  const looksAffirmative = plainYes || (!setsQuantity && yesCore.test(words.join(' ')) && !noCore.test(words.join(' ')) && !raw.includes('?') && words.length <= 14);

  const between = '\\s*(?:about|around)?\\s*(?:rs\\.?|₹|inr|rupees)?\\s*';
  const money = new RegExp(`\\b(?:under|below|within|less than|max|maximum|upto|up to|(?:not|no) more than|not (?:\\w+ ){0,3}over|at most|budget(?: is| of)?|limit(?: is| of)?)${between}(\\d{2,5})(?!\\d|\\s*(?:min|km|percent))`).exec(text)
    ?? /(?:₹|rs\.?\s*)(\d{2,5})\s*(?:or less|max|budget|limit)/.exec(text);
  const limit = money ? Number(money[1]) : null;
  const perDish = limit != null && /\b(each|per (?:dish|plate|person|head)|apiece)\b/.test(text);
  const eta = /\b(?:in|within|under|less than|by)\s*(?:about\s*)?(\d{1,3})\s*(?:min|mins|minutes?)\b/.exec(text) ?? /\b(\d{1,3})\s*(?:min|mins|minutes?)\s*(?:max|or less|delivery)\b/.exec(text);
  const max_eta = eta ? Number(eta[1]) : /\b(?:in|within) half an hour\b/.test(text) ? 30 : /\b(?:in|within) an hour\b/.test(text) ? 60 : null;

  const compare = /\b(less spicy|not (?:so|too|that) spicy|milder|less hot)\b/.test(text) ? 'less_spicy' as const
    : /\b(more spicy|spicier|hotter)\b/.test(text) ? 'more_spicy' as const
      : /\b(cheaper|less expensive|lower price|costs? less|(?:too|so|bit) (?:pricey|expensive|costly))\b/.test(text) ? 'cheaper' as const
        : /\b(faster|quicker|sooner)\b/.test(text) ? 'faster' as const
          : /\b(something|anything|some other|a) (else|different|thing else|different one)\b/.test(text) ? 'different' as const : null;
  const exclude_allergens = findAllergens(text);
  const vegan = /\bvegan\b/.test(text);

  const from = /\bfrom\s+(?!the same|there|here|my|that|this|a |any)([a-z0-9][a-z0-9 &]*?)(?=\s*(?:,|\.|!|\?|$)|\s+(?:whatever|please|under|below|without|with|no|and|for|in \d|anything)\b)/.exec(text);
  const cuisine = cuisines.find(([p]) => p.test(text))?.[1] ?? null;

  // Quantity: "make it two", "10 paneer biryanis", "for two", "2x", but never prices, minutes or restaurant numbers.
  const cleaned = text.replace(money?.[0] ?? '\u0000', ' ').replace(eta?.[0] ?? '\u0000', ' ').replace(from?.[0] ?? '\u0000', ' ');
  const qty = new RegExp(`\\bmake (?:it|that|them|this|the \\w+(?: \\w+)?|\\w+)(?: to)? ${num}\\b`).exec(cleaned)
    ?? new RegExp(`\\b${num}\\s*(?:x|plates?|portions?|servings?|more|of (?:those|them|these|it|that))\\b`).exec(cleaned)
    ?? new RegExp(`\\bfor (?:the )?${num}\\b(?!\\s*(?:rs|rupees|min))`).exec(cleaned)
    ?? /\bx\s*(\d{1,2})\b/.exec(cleaned)
    ?? new RegExp(`(?:^|\\b(?:order|want|need|get|get me|add|have|send|and|me)\\s+)${num}\\s+(?=[a-z])`).exec(cleaned);
  let quantity = qty ? toNumber(qty[1]!) : null;
  if (quantity == null) {
    // A bare number right in front of a dish: "ordr 2 panner biriyani".
    const list = cleaned.split(/[^\p{L}\p{N}]+/u);
    const i = list.findIndex((w, n) => new RegExp(`^${num}$`).test(w) && [list[n + 1], list[n + 2]].some((next) => next && tokens(next).some(isFood)));
    if (i >= 0) quantity = toNumber(list[i]!);
  }
  if (/\bdouble (it|that)\b/.test(text)) quantity = 2;
  if (/\b(one more|another one|another)\b/.test(text) && quantity == null) quantity = 1;

  // An allergen named as something to avoid is not something they want to eat.
  const wantedText = cleaned
    .replace(/\b(?:no|without|avoid|skip|except)\s+(?:any\s+)?[\w]+(?:\s*(?:,|and|or)\s*(?:peanuts?|nuts?|dairy|milk|gluten|soya?|eggs?|shellfish))*/g, ' ')
    .replace(/\b(?:cant|cannot|doesnt|dont|shouldnt|never) (?:have|eat|take|want|like) [\w ]+/g, ' ')
    .replace(/\b(?:allergic|allergy|allergies|intolerant|sensitive) to [\w ,]+/g, ' ').replace(/\b\w+[- ]free\b/g, ' ').replace(/\b\w+ allergy\b/g, ' ');
  // Background in an earlier sentence ("prawns put me in hospital") is not part of the order.
  const sentence = wantedText.split(/[.!?;]+/).findLast((part) => tokens(part).some(isFood)) ?? wantedText;
  const known = tokens(sentence).filter(isFood);
  // "one masala dosa and two medu vadas"
  const segments = sentence.split(/\band\b|,|\bplus\b|\bwith\b|&|\+/).map((part) => ({ food: tokens(part).filter(isFood), n: new RegExp(`\\b${num}\\b`).exec(part) })).filter((part) => part.food.length);
  const dishes = segments.length > 1 ? segments.map((part) => ({ food: part.food, quantity: part.n ? toNumber(part.n[1]!) : 1 })) : [];
  // "dinner", "something" or a cuisine already says what they want, so stray words are just chat.
  const generic = cuisine != null || /\b(food|meal|dinner|lunch|breakfast|brunch|snack|something|anything|surprise me)\b/.test(text);
  const leftover = generic ? [] : tokens(wantedText).filter((w) => !filler.has(w) && !foods.has(w) && !/^\d+$/.test(w) && w.length > 2);

  let intent: Intent = 'order', target: string[] = [], replacement: string | null = null, choice: number | null = null;
  const instead = /^(.+?) instead of (?:the )?(.+)$/.exec(text);
  const swap = /\b(?:swap|replace|switch|exchange|change)\s+(?:out\s+)?(?:the\s+|my\s+)?(.+?)\s+(?:for|with|to|by)\s+(.+)$/.exec(text);
  const remove = /\b(?:remove|delete|take out|drop|take off|get rid of|leave out|dont want)\s+(?:the\s+|my\s+)?(.+)$/.exec(text);
  const pick = /^(?:i(?:ll| will)? (?:take|have|want|go with)\s+)?(?:the\s+)?(?:option|number|no\.?)?\s*#?\s*(first|second|third|fourth|fifth|1|2|3|4|5)(?:st|nd|rd|th)?(?:\s+(?:one|option))?(?:\s+please)?[.!]*$/.exec(text);
  const only = (list: string) => words.length > 0 && words.every((w) => list.split(' ').includes(w));

  if (plainYes) intent = 'yes';
  else if (only('hi hello hey hii namaste genie there good morning evening afternoon')) intent = 'greet';
  else if (only('thanks thank you so much great cool awesome nice shukriya dhanyavaad genie bye')) intent = 'thanks';
  else if (/\b(what can you do|how does this work|help me understand)\b/.test(text) || only('help')) intent = 'help';
  else if (/\bcancel\b.*\b(order|it)\b/.test(text)) intent = 'cancel_order';
  else if (/\b(where(?:s| is) (?:my|the) (?:order|food)|track|status|how long (?:will|until|till))\b/.test(text)) intent = 'track';
  else if (/\b(show|view|see|whats in|check|open)\b.*\bcart\b/.test(text) || text === 'cart') intent = 'show_cart';
  else if (/\b(clear|empty|start over|reset)\b/.test(text) && !swap) intent = 'clear';
  else if (/\b(usual|same as last time|last order again|repeat my|order again|reorder)\b/.test(text)) intent = 'usual';
  else if (pick) { intent = 'choose'; choice = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 }[pick[1]!] ?? Number(pick[1]); }
  else if (instead) { intent = 'swap'; target = tokens(instead[2]!); replacement = instead[1]!; }
  else if (swap) { intent = 'swap'; target = tokens(swap[1]!); replacement = swap[2]!; }
  else if (remove) { intent = 'remove'; target = tokens(remove[1]!); }
  else if (new RegExp(`\\b(make (?:it|that|them|this|the|\\w+)\\b.*\\b${num}\\b|double (?:it|that)|${num} of (?:them|those|these|it|that))`).test(text) && quantity != null) { intent = 'quantity'; target = known; }
  else if (/\b(one more|another one|\d+ more|two more|three more)\b/.test(text)) { intent = 'more'; target = known; }
  else if (new RegExp(`\\b${num} (?:less|fewer)\\b`).test(text)) { intent = 'more'; target = known; quantity = -toNumber(new RegExp(`\\b${num} (?:less|fewer)\\b`).exec(text)![1]!); }
  else if (compare && !known.length && !cuisine) intent = 'refine';
  else if (/^(no|nope|nah|not now|nahi|mat karo|rehne do|dont|do not|stop|wait|hold on|cancel|leave it|not yet)\b/.test(lower) && !known.length && !cuisine && !leftover.length) intent = 'no';

  // "let's do four plates": a number and nothing to eat is about what is already in the cart.
  if (intent === 'order' && quantity != null && !known.length && !leftover.length && !generic && !from && !cuisine && limit == null && max_eta == null && !/\b(spicy|light|jain|vegan|cheap)\b/.test(text)) intent = 'quantity';

  return {
    raw, text, hindi, intent, plainYes, looksAffirmative, quantity,
    food: known, dishes, unknown: known.length ? [] : leftover, cuisine, restaurant: from?.[1]?.trim() ?? null,
    max_total: perDish ? null : limit, max_price: perDish ? limit : null, max_eta,
    min_spice: !compare && /\b(spicy|fiery|hot and spicy)\b/.test(text) && !/\b(not|non|no) spicy\b/.test(text) ? 3 : null,
    max_spice: /\b(mild|not spicy|non spicy|no spice)\b/.test(text) ? 1 : null,
    exclude_allergens: vegan ? [...new Set([...exclude_allergens, 'dairy', 'egg'])] : exclude_allergens,
    veg_only: vegan || (/\b(veg|vegetarian|veggie)\b/.test(text) && !/\bnon[- ]?veg/.test(text)),
    jain: /\bjain\b/.test(text), vegan, light: /\blight\b/.test(text), cheap: /\bcheap(est)?\b/.test(text),
    meal: /\b(breakfast|lunch|dinner|brunch|snack)\b/.exec(text)?.[1] ?? null,
    openEnded: /\b(anything|whatever|surprise me|you (?:choose|decide|pick)|your choice|up to you|dealers choice)\b/.test(text),
    unclear: tokens(wantedText).filter((w) => !filler.has(w) && !foods.has(w) && !/^\d+$/.test(w) && w.length > 2),
    compare, target, replacement, choice,
  };
}
