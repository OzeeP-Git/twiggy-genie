import { AppError } from './errors.ts';

const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];
export type VegType = 'veg' | 'egg' | 'nonveg';

const aliases: Record<string, Diet> = {
  veg: 'veg',
  vegetarian: 'veg',
  pureveg: 'veg',
  jain: 'jain',
  eggetarian: 'eggetarian',
  egg: 'eggetarian',
  eggitarian: 'eggetarian',
  nonveg: 'nonveg',
  nonvegetarian: 'nonveg',
  any: 'nonveg',
};

export function parseDiet(value: unknown): Diet {
  const diet =
    aliases[
      String(value)
        .toLowerCase()
        .replace(/[^a-z]/g, '')
    ];
  if (!diet) throw new AppError('INVALID_INPUT', `diet must be one of ${DIETS.join(', ')}`);
  return diet;
}

export function dietAllows(diet: Diet, dish: { veg_type: VegType; jain_friendly: boolean }): boolean {
  switch (diet) {
    case 'nonveg':
      return true;
    case 'eggetarian':
      return dish.veg_type !== 'nonveg';
    case 'veg':
      return dish.veg_type === 'veg';
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly;
  }
}

/** From anything goes to strictest. Each diet allows a subset of the one before it. */
const byStrictness: Diet[] = ['nonveg', 'eggetarian', 'veg', 'jain'];
export const stricterDiet = (a: Diet, b: Diet): Diet => (byStrictness.indexOf(a) >= byStrictness.indexOf(b) ? a : b);

export const dietLabel: Record<Diet, string> = {
  veg: 'vegetarian',
  jain: 'Jain',
  eggetarian: 'eggetarian',
  nonveg: 'non-vegetarian',
};
