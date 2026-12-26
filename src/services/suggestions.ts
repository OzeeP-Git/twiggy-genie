import { config } from '../config.ts';
import { CITIES } from '../domain/geo.ts';
import type { Profile } from './auth.ts';
import type { CatalogueService } from './catalogue.ts';
import { baseName, type SearchInput } from './search.ts';

interface Weather {
  temperature: number;
  raining: boolean;
}
const cache = new Map<string, { at: number; value: Weather | null }>();

/** Weather for the city centre only; nothing about the user leaves the server. Failure just means no weather. */
async function weatherIn(city: string): Promise<Weather | null> {
  if (!config.weatherEnabled) return null;
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.value;
  let value: Weather | null = null;
  try {
    const { lat, lng } = CITIES[city]!;
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation`,
      { signal: AbortSignal.timeout(2500) },
    );
    const { current } = (await res.json()) as { current: { temperature_2m: number; precipitation: number } };
    if (typeof current?.temperature_2m === 'number')
      value = { temperature: Math.round(current.temperature_2m), raining: current.precipitation > 0 };
  } catch {
    /* the time of day is enough */
  }
  cache.set(city, { at: Date.now(), value });
  return value;
}

const indiaHour = (now = new Date()) => (now.getUTCHours() + 5 + (now.getUTCMinutes() >= 30 ? 1 : 0)) % 24;

export function mealAt(hour: number): { meal: string; search: SearchInput; ask: string } {
  if (hour >= 5 && hour < 11)
    return {
      meal: 'breakfast',
      ask: 'Get me a South Indian breakfast',
      search: { cuisine: 'South Indian', max_spice: 2 },
    };
  if (hour >= 11 && hour < 16) return { meal: 'lunch', ask: 'A light lunch', search: { cuisine: 'Healthy' } };
  if (hour >= 16 && hour < 19)
    return { meal: 'evening snack', ask: 'Some street food', search: { cuisine: 'Street Food' } };
  if (hour >= 19 && hour < 23)
    return { meal: 'dinner', ask: 'North Indian dinner', search: { cuisine: 'North Indian' } };
  return { meal: 'late-night bite', ask: 'A dessert', search: { cuisine: 'Desserts' } };
}

export async function suggest(catalogue: CatalogueService, profile: Profile, now = new Date()) {
  const weather = await weatherIn(profile.city);
  let { meal, search, ask } = mealAt(indiaHour(now));
  let reason = `Good for ${/^[aeiou]/.test(meal) ? 'an' : 'a'} ${meal}`;
  if (weather?.raining) {
    reason = `It is raining in ${profile.city}, so something hot and spicy`;
    search = { min_spice: 3 };
    ask = 'Something hot and spicy';
  } else if (weather && weather.temperature >= 34) {
    reason = `${weather.temperature}°C in ${profile.city}, so something light`;
    search = { cuisine: 'Healthy', max_spice: 1 };
    ask = 'Something light and healthy';
  } else if (weather && weather.temperature <= 16) {
    reason = `${weather.temperature}°C in ${profile.city}, so something warming`;
    search = { cuisine: 'North Indian', min_spice: 2 };
    ask = 'Something warm and North Indian';
  }
  const find = (filters: SearchInput) =>
    catalogue.search(profile, {
      ...filters,
      limit: 6,
      dishes_per_restaurant: 3,
      max_price: profile.budget ?? undefined,
    });
  let result = await find(search);
  // Some cities lack a cuisine. Mild dishes from any kitchen are the next best idea.
  if (!result.restaurants.length) {
    result = await find({ max_spice: 1 });
    ask = 'Something light';
  }
  // Three different dishes, not the same one from three kitchens.
  const seen = new Set<string>();
  const dishes = result.restaurants
    .flatMap((r) => r.matching_dishes.map((d) => ({ ...d, restaurant_name: r.name })))
    .filter((d) => !seen.has(baseName(d.name)) && seen.add(baseName(d.name)))
    .slice(0, 3)
    .map(({ dish_id, name, price, eta_minutes, veg_type, restaurant_name }) => ({
      dish_id,
      name,
      price,
      eta_minutes,
      veg_type,
      restaurant_name,
    }));
  return { meal, weather, reason, ask, dishes };
}
