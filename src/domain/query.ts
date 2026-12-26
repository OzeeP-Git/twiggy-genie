import { tokens } from './text.ts';

/** Words people use for a kind of food, mapped to the word in the cuisine names of the dataset. */
const cuisineWords: Record<string, string> = {
  sweet: 'dessert',
  sweets: 'dessert',
  mithai: 'dessert',
  meetha: 'dessert',
  icecream: 'dessert',
  chaat: 'street',
  snack: 'street',
  snacks: 'street',
  salad: 'healthy',
  diet: 'healthy',
  tiffin: 'south',
  punjabi: 'north',
  indochinese: 'chinese',
};

/** Words that say nothing about which dish is meant. */
const noise = new Set(
  `one two three four five six seven eight nine ten under max option options good best nice tasty cheap fast quick top
   rated popular lunch dinner breakfast brunch meal light restaurant restaurants near nearby open non nonveg any anything
   people person portion portions serving servings surprise`.split(/\s+/),
);

export interface QueryMeaning {
  /** What is left to match against dish and cuisine names. */
  words: string[];
  min_spice?: number;
  max_spice?: number;
  vegOnly: boolean;
  jainOnly: boolean;
  allergens: string[];
}

/** People and models put wishes in the search box: "spicy veg gluten-free dosa". Turn the wishes into filters. */
export function interpretQuery(query: string): QueryMeaning {
  const meaning: QueryMeaning = { words: [], vegOnly: false, jainOnly: false, allergens: [] };
  const rest = query.replace(/\b([a-z]+(?: nut)?)[- ]free\b/gi, (_all, allergen: string) => {
    meaning.allergens.push(allergen);
    return ' ';
  });
  for (const word of tokens(rest)) {
    if (word === 'spicy' || word === 'hot') meaning.min_spice = 3;
    else if (word === 'mild') meaning.max_spice = 1;
    else if (word === 'veg') meaning.vegOnly = true;
    else if (word === 'jain') meaning.jainOnly = true;
    else if (word === 'vegan') {
      meaning.vegOnly = true;
      meaning.allergens.push('dairy', 'egg');
    } else if (!noise.has(word) && !/^\d+$/.test(word)) meaning.words.push(cuisineWords[word] ?? word);
  }
  return meaning;
}

export const cuisineTokens = (cuisine: string) => tokens(cuisine).map((word) => cuisineWords[word] ?? word);
