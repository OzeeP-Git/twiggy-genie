import { tokens } from '../domain/text.ts';

/** The vocabulary of Genie's language layer: English, Hinglish, common words in Devanagari, and food emoji. */
export const emoji: Record<string, string> = {
  '🌶': 'spicy',
  '🍕': 'pizza',
  '🍔': 'burger',
  '🍛': 'curry',
  '🍚': 'rice',
  '🍜': 'noodles',
  '🍗': 'chicken',
  '🍖': 'mutton',
  '🐟': 'fish',
  '🍤': 'prawn',
  '🦐': 'prawn',
  '🦀': 'crab',
  '🥚': 'egg',
  '🥜': 'peanut',
  '🥛': 'milk',
  '🥗': 'salad',
  '🍫': 'chocolate',
  '🍮': 'custard',
  '🍰': 'dessert',
  '🍨': 'dessert',
};
export const devanagari: Record<string, string> = {
  मुझे: 'mujhe',
  कुछ: 'kuch',
  तीखा: 'teekha',
  चाहिए: 'chahiye',
  हाँ: 'haan',
  हां: 'haan',
  नहीं: 'nahi',
  पनीर: 'paneer',
  बिरयानी: 'biryani',
  चिकन: 'chicken',
  डोसा: 'dosa',
  इडली: 'idli',
  मीठा: 'meetha',
  खाना: 'khana',
  दो: 'do',
  एक: 'ek',
  तीन: 'teen',
  प्लेट: 'plate',
  मूंगफली: 'mungfali',
  बिना: 'bina',
  के: 'ke',
  अंदर: 'andar',
  सस्ता: 'sasta',
  कम: 'kam',
  ऑर्डर: 'order',
  करो: 'karo',
  कर: 'kar',
  और: 'aur',
  चावल: 'rice',
  रुपये: 'rupees',
  मिनट: 'minutes',
  में: 'mein',
  सौ: 'sau',
  हजार: 'hazaar',
  चार: 'chaar',
  पांच: 'paanch',
  पाँच: 'paanch',
  लोग: 'log',
  लोगों: 'logon',
  लिए: 'liye',
  जैन: 'jain',
  क्या: 'kya',
  इसमें: 'isme',
  इनमें: 'inme',
  दूध: 'doodh',
  अंडा: 'anda',
  है: 'hai',
};
export const foods = new Set(
  tokens(
    'biryani paneer dosa idli sambar vada upma chicken mutton prawn crab fish egg rice noodles manchurian chilli schezwan hakka kung pao gobi thali paratha dal makhani naan butter masala kadai chole bhature jeera rogan josh curry fry roll kathi pav bhaji bhel puri pani dabeli khichdi millet quinoa sprouts tikka bowl grilled brownie chocolate gulab jamun rasmalai custard fruit chikki lemon mysore chettinad rava medu dum hyderabadi pizza burger sushi momos momo pasta sandwich shawarma kebab icecream cake coffee tea chai juice coke soup samosa halwa lassi kheer jalebi fries taco ramen korma vindaloo tandoori peanut aloo fried starter',
  ),
);
const dish = `(?:plates?|${[...foods].join('|')})`;
export const hinglish: [RegExp, string][] = [
  [/\b(\d+)\s*(?:rs|rupaye|rupees|rupay)?\s*(?:ke|se)\s*(?:andar|neeche|niche|kam)(?:\s*(?:mein|me))?\b/g, 'under $1'],
  [/\b(\d+)\s*(?:min|minute|minutes)\s*(?:mein|me|ke andar)\b/g, 'in $1 minutes'],
  [/\b(?:kam|thoda kam|zyada nahi)\s+(?:teekha|tikha|teekhi|spicy)\b/g, 'less spicy'],
  [/\b(?:zyada|aur)\s+(?:teekha|tikha|spicy)\b/g, 'more spicy'],
  [/\b(?:teekha|tikha|teekhi|masaledar|chatpata|chatpati)\b/g, 'spicy'],
  [/\b(?:sasta wala|aur sasta|thoda sasta)\b/g, 'cheaper'],
  [/\b(?:sasta|saste|sasti)\b/g, 'cheap'],
  [/\b(?:meetha|mithai)\b/g, 'dessert'],
  [/\bhalka\b/g, 'light'],
  [/\b(?:accha|acha|achha|acchi|achi|badhiya)\b/g, 'good'],
  [/\b(?:mungfali|moongphali)\b/g, 'peanut'],
  [/\bdoodh\b/g, 'milk'],
  [/\b(?:anda|ande)\b/g, 'egg'],
  [/\b(?:murgh|murg|murga)\b/g, 'chicken'],
  [/\bkaju\b/g, 'cashew'],
  [/\bbina\s+(\w+)(?:\s+(?:ke|ka|wala))?\b/g, 'without $1'],
  [/\b(\w+)\s+(?:se\s+)allergy(?:\s+hai)?\b/g, 'allergic to $1'],
  [/\b(\w+)\s+(?:ki|ke)\s+jagah\s+(.+?)(?:\s+(?:kar|daal|dal|laga|de)\s*(?:do|dijiye|dena))?$/g, 'swap $1 for $2'],
  [/\b(?:cart khali kar|sab(?: kuch)? (?:hata|nikal))(?:o| (?:do|de|dijiye|dena))?\b/g, 'clear the cart'],
  [/\b(\w+)\s+(?:hata|nikal)\s*(?:do|dijiye|dena)?\b/g, 'remove $1'],
  [/\bek aur\b/g, 'one more'],
  [/\b(?:hamesha wala|wahi wala|roz wala)\b/g, 'my usual'],
  [/\b(?:order|khana)\s+(?:kahan|kaha)\s+(?:hai|pahuncha)\b/g, 'where is my order'],
  [/\bkab (?:tak )?(?:aayega|ayega|milega)\b/g, 'where is my order'],
  [/\border cancel (?:kar|karo|kardo)\b(?: do)?/g, 'cancel my order'],
  [/\bcart (?:dikhao|dikha do)\b/g, 'show cart'],
  [/\b(?:daal|laga|jod|(?<=\bbhi )dal) (?:do|de|dijiye|dena)\b/g, 'add'],
  [/\b(?:dikhao|dikha do|batao)\b/g, 'show'],
  [/\bbhook lagi(?: hai)?\b/g, 'i am hungry'],
  [/\b(?:kuch bhi|jo bhi)\b/g, 'anything'],
  [/\b(?:logon|log)\b/g, 'people'],
  [/\bek\s+(?=(?:ko|dost|jain|veg|vegan|non)\b)/g, 'one '],
  [/\bdo\s+(?=(?:people|jain|veg|vegan|non)\b)/g, 'two '],
  [/\b(\w+) nahi (?:khata|khati|khate|kha sakta|kha sakti|kha sakte)\b/g, 'cant eat $1'],
  // "do dosa" is two dosas, "bhej do dosa" asks to send one.
  [
    new RegExp(
      `(?<!\\b(?:mangwa|manga|bhej|dila|de|kar|daal|dal|laga|jod|hata|nikal|bana|rakh|dikha)\\s+)\\bdo\\s+(?=${dish}|kar\\b)`,
      'g',
    ),
    '2 ',
  ],
  [new RegExp(`\\bek\\s+(?=${dish})`, 'g'), '1 '],
  [/\bteen\s+(?=\w)/g, '3 '],
  [/\bchaar\s+(?=\w)/g, '4 '],
  [/\bpaanch\s+(?=\w)/g, '5 '],
  [/\b(?:2|do) kar (?:do|dijiye|dena)\b/g, 'make it 2'],
  [/\b(?:3|teen) kar (?:do|dijiye|dena)\b/g, 'make it 3'],
  [/\b(\d+) kar (?:do|dijiye|dena)\b/g, 'make it $1'],
  [
    /\b(?:mangwa do|manga do|mangwao|bhej do|bhejo|order kar do|order karo|khana hai|chahiye|dila do|de do|dedo)\b/g,
    'order',
  ],
  [/\bkhana\b/g, 'food'],
  [
    /\b(?:mujhe|mereko|hume|humko|hum|kuch|koi|yaar|bhai|bhi|zara|hai|hain|mein|ka|ki|ke|ko|wala|wali|liye|aur)\b/g,
    ' ',
  ],
];
export const hindiMarkers =
  /[\u0900-\u097F]|\b(mujhe|kuch|chahiye|haan|nahi|teekha|tikha|mangwa|manga do|bhej do|bhook|karo|kar do|bina|jagah|hata do|sasta|andar|yaar|bhai|hai|dikhao|meetha|theek|wala|acha|accha|rehne do|khana|hain|hum|logon|liye|ek|chaar|paanch)\b/;

/** Every word of a plain yes is one of these, and at least one phrase below says the yes itself. */
export const yesWords = new Set(
  `yes yeah yep yup ya yess y ok okay k sure confirm confirmed go ahead for proceed place order it do please haan han ha ji
   alright accha acha achha wahi yahi de dedo haanji theek thik hai kar karo kardo pakka bilkul fine good perfect great sounds looks now that thats this the lets is a done
   absolutely definitely correct right cool book bhai yaar im i am we are agree agreed certain works me course of exactly totally
   chalega chalo chal mangwa mangwao lo le bhej laga ship to`.split(/\s+/),
);
export const yesCore =
  /\b(yes|yeah|yep|yup|ya|yess|ok|okay|alright|sure|confirm|confirmed|go ahead|go for it|proceed|place it|place order|place the order|order it|do it|please do|haan|han|haanji|theek|thik|kar do|kardo|pakka|bilkul|chalega|chalo|mangwa (?:do|lo)|mangwao|(?:wahi|yahi) (?:de|kar) do|bhej do|le lo|perfect|absolutely|definitely|agreed?|of course|works for me|sounds good|looks good|thats fine|fine|book it|ship it)\b/;
export const thumb = /^(?:👍|👌|✅|💯)(?:[\u{1f3fb}-\u{1f3ff}]|\ufe0f|[\s!.])*$/u;
export const noCore =
  /\b(no|nope|nah|not|dont|do not|never|stop|wait|hold on|cancel|nahi|mat|rehne do|later|instead|but|without|change|remove|add|swap)\b/;

const numberWords: Record<string, number> = {
  a: 1,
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
  twelve: 12,
  dozen: 12,
  couple: 2,
  single: 1,
  double: 2,
  both: 2,
};
export const num =
  '(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|a dozen|dozen|a couple of|a couple)';
export const toNumber = (s: string) =>
  /^\d+$/.test(s) ? Number(s) : (numberWords[s.replace(/^a | of$/g, '').trim()] ?? 1);

export const cuisines: [RegExp, string][] = [
  [/\bsouth indian\b/, 'South Indian'],
  [/\bnorth indian\b|\bpunjabi\b/, 'North Indian'],
  [/\b(indo )?chinese\b/, 'Chinese'],
  [/\bstreet food\b|\bchaat\b|\bsnacks?\b/, 'Street Food'],
  [/\bhealthy\b|\bsalads?\b/, 'Healthy'],
  [/\bdesserts?\b|\bsweets?\b|\bsweet dish\b|\bsomething sweet\b/, 'Desserts'],
  [/\bseafood\b/, 'Seafood'],
];
/** "from street food" names a cuisine, "from Chaat Hub 1" a restaurant that only sounds like one. */
export const isCuisine = (name: string) => cuisines.some(([pattern]) => !name.replace(pattern, '').trim());
export const isFood = (word: string) => foods.has(word);
/** Foods that are an allergen in themselves. "Fried rice, but I cannot have egg" is not a wish for egg. */
export const avoidable = new Set(['egg', 'peanut', 'prawn', 'crab']);
/** Words that carry no food meaning, so what is left over after removing them is a name to search for. */
export const filler = new Set(
  tokens(`i im am want need would like get got give send bring have eat find show can could you we us our order ordering me my something some any anything food meal lunch dinner breakfast brunch snack tonight today now please pls hey hi hello genie
 under below within less than max maximum upto up budget rs rupees inr ₹ minutes minute mins min hour half arrive arrives arriving delivered delivery that which is are it its and or with without no not free allergic allergy to from for the of in on at by one two three four five six seven eight nine ten people person friends family office team party
 nice good best tasty yummy great cheap cheaper fast faster quick quickly soon spicy spicier spice hot mild light heavy less more too very really veg vegetarian non nonveg jain vegan pure also add another new different else other same this these those them there here surprise whatever they recommend recommended recommends their your choose decide pick
 actually dunno wait hmm okay ok yes no yeah sorry oh well so but if then than instead rather total fancy nothing nah maybe probably really kid son daughter wife husband mom dad boss colleague guest can cant cannot dont doesnt ill id lets re ve ask right pre approve approved without
 hungry starving craving mood love just only maybe thing things option make let lets do does be portion portions plate plates serving servings each per rupee dish cuisine style type kind indian south north chinese street healthy dessert sweet seafood
 peanut nut dairy milk gluten wheat soy egg shellfish lactose
 us were who whose likes table group gang bunch crowd feed serve folks everyone everybody else someone somebody adult pax
 brother sister mother father girlfriend boyfriend partner roommate flatmate cousin aunt uncle grandma grandpa child baby
 eggetarian eater eats meat keep total each head cost
 idea suggest suggestion recommendation rated rating highest top expensive costly priciest costliest cheapest spiciest hottest fastest quickest soonest
 nahi think bite restaurant place kitchen again last time what whats how where when why who good here have has had`),
);
