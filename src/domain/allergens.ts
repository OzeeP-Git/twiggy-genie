/** Allergens the dataset labels. Anything else is matched on the dish name and reported as unverified. */
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'] as const;
export type Allergen = (typeof ALLERGENS)[number];

const synonyms: Record<string, Allergen[]> = {
  peanut: ['peanut'],
  groundnut: ['peanut'],
  mungfali: ['peanut'],
  moongphali: ['peanut'],
  nut: ['peanut', 'tree_nut'],
  'tree nut': ['tree_nut'],
  treenut: ['tree_nut'],
  cashew: ['tree_nut'],
  kaju: ['tree_nut'],
  almond: ['tree_nut'],
  badam: ['tree_nut'],
  pistachio: ['tree_nut'],
  pista: ['tree_nut'],
  walnut: ['tree_nut'],
  hazelnut: ['tree_nut'],
  dairy: ['dairy'],
  milk: ['dairy'],
  lactose: ['dairy'],
  doodh: ['dairy'],
  cheese: ['dairy'],
  paneer: ['dairy'],
  butter: ['dairy'],
  ghee: ['dairy'],
  curd: ['dairy'],
  cream: ['dairy'],
  gluten: ['gluten'],
  wheat: ['gluten'],
  maida: ['gluten'],
  soy: ['soy'],
  soya: ['soy'],
  soybean: ['soy'],
  'soy sauce': ['soy'],
  egg: ['egg'],
  anda: ['egg'],
  shellfish: ['shellfish'],
  prawn: ['shellfish'],
  shrimp: ['shellfish'],
  crab: ['shellfish'],
  lobster: ['shellfish'],
  crustacean: ['shellfish'],
};

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/** "Peanuts", "tree-nuts", "milk" and "nuts" all map to the labels used in the data. Unknown words are kept. */
export function normalizeAllergens(values: readonly string[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    const word = clean(String(value)).replace(/ (allergy|allergies|products?)$/, '');
    if (!word || word === 'none' || word === 'no') continue;
    const single = word.replace(/ies$/, 'y').replace(/s$/, '');
    const known = synonyms[word] ?? synonyms[single];
    if (known) known.forEach((a) => out.add(a));
    else out.add(single);
  }
  return [...out].sort();
}

export const isLabelled = (allergen: string): allergen is Allergen =>
  (ALLERGENS as readonly string[]).includes(allergen);

/** Which of the user's allergens this dish hits, by label or, for unlabelled ones such as "fish", by name. */
export function allergenHits(
  allergens: readonly string[],
  dish: { name: string; allergens: readonly string[] },
): string[] {
  const words = clean(dish.name)
    .split(' ')
    .map((w) => w.replace(/s$/, ''));
  return allergens.filter((a) => dish.allergens.includes(a) || a.split(' ').every((part) => words.includes(part)));
}

export const allergenLabel = (allergen: string) => allergen.replace(/_/g, ' ');
/** The way people say it: "no peanuts", "no tree nuts", but "no dairy". */
export const allergenPlural = (allergen: string) => allergenLabel(allergen).replace(/nut$/, 'nuts');
