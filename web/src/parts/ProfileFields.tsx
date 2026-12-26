import { ALLERGENS, allergenPlural } from '../../../src/domain/allergens.ts';
import { CITIES } from '../../../src/domain/geo.ts';
import type { Profile } from '../api.ts';
import { Choice } from './ui.tsx';

export type FoodProfile = Omit<Profile, 'budget' | 'approval'> & { budget: string };
export const blankProfile: FoodProfile = {
  diet: 'veg',
  allergens: [],
  city: 'Bengaluru',
  area: null,
  budget: '500',
  address_line: '',
};
export const toBody = ({ diet, allergens, city, area, budget, address_line }: FoodProfile) => ({
  diet,
  allergens,
  city,
  area,
  budget: budget ? Number(budget) : null,
  address_line,
});

const DIETS = [
  ['veg', 'Veg'],
  ['jain', 'Jain'],
  ['eggetarian', 'Veg + egg'],
  ['nonveg', 'Non-veg'],
] as const;
/** The same city, area and allergen lists the server uses. */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const areasOf = (city: string) => Object.keys(CITIES[city]!.areas);

export function AllergenPicker({ value, onChange }: { value: string[]; onChange: (allergens: string[]) => void }) {
  const others = value.filter((a) => !ALLERGENS.some((known) => known === a));
  return (
    <fieldset>
      <legend>Allergic to</legend>
      <div className="tags">
        {[...ALLERGENS, ...others].map((id) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={value.includes(id)}
              onChange={(e) => onChange(e.target.checked ? [...value, id] : value.filter((a) => a !== id))}
            />
            <span>{capital(allergenPlural(id))}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ProfileFields({ value, onChange }: { value: FoodProfile; onChange: (v: FoodProfile) => void }) {
  const set = (patch: Partial<FoodProfile>) => onChange({ ...value, ...patch });
  return (
    <>
      <Choice
        name="diet"
        legend="I eat"
        options={DIETS}
        value={value.diet as 'veg'}
        onChange={(diet) => set({ diet })}
      />
      <AllergenPicker value={value.allergens} onChange={(allergens) => set({ allergens })} />
      <div className="row">
        <label className="field">
          City
          <select value={value.city} onChange={(e) => set({ city: e.target.value, area: null })}>
            {Object.keys(CITIES).map((city) => (
              <option key={city}>{city}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Area
          <select value={value.area ?? ''} onChange={(e) => set({ area: e.target.value || null })}>
            <option value="">City centre</option>
            {areasOf(value.city).map((area) => (
              <option key={area}>{area}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="row">
        <label className="field">
          Flat and street
          <input
            value={value.address_line === 'City centre' ? '' : value.address_line}
            maxLength={200}
            autoComplete="street-address"
            onChange={(e) => set({ address_line: e.target.value })}
          />
        </label>
        <label className="field">
          Usual budget (₹)
          <input
            type="number"
            min="1"
            max="100000"
            inputMode="numeric"
            value={value.budget}
            placeholder="None"
            onChange={(e) => set({ budget: e.target.value })}
          />
        </label>
      </div>
    </>
  );
}
