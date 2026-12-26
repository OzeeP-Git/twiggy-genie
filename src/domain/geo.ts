import { AppError } from './errors.ts';

export interface Point { lat: number; lng: number }

export const CITIES: Record<string, Point & { aliases: string[] }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, aliases: ['bangalore', 'blr'] },
  Mumbai: { lat: 19.076, lng: 72.8777, aliases: ['bombay'] },
  Delhi: { lat: 28.6139, lng: 77.209, aliases: ['newdelhi', 'delhincr'] },
  Hyderabad: { lat: 17.385, lng: 78.4867, aliases: ['hyd'] },
  Chennai: { lat: 13.0827, lng: 80.2707, aliases: ['madras'] },
  Pune: { lat: 18.5204, lng: 73.8567, aliases: ['poona'] },
};

export function parseCity(value: unknown): string {
  const key = String(value).toLowerCase().replace(/[^a-z]/g, '');
  const match = Object.entries(CITIES).find(([name, c]) => name.toLowerCase() === key || c.aliases.includes(key));
  if (!match) throw new AppError('INVALID_INPUT', `Twiggy delivers in ${Object.keys(CITIES).join(', ')}`);
  return match[0];
}

export function distanceKm(a: Point, b: Point): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Streets are longer than straight lines, and a rider averages 25 km/h in city traffic. */
const ROAD_FACTOR = 1.3;
const RIDER_KMH = 25;

export const travelMinutes = (km: number) => Math.ceil((km * ROAD_FACTOR * 60) / RIDER_KMH);

/** A saved pin is only trusted if it is actually in the city the user delivers to. */
export function pinWithinCity(city: string, pin: Partial<Point> | undefined): Point {
  const centre = CITIES[city]!;
  if (pin?.lat != null && pin.lng != null && distanceKm(centre, pin as Point) <= 30) return { lat: pin.lat, lng: pin.lng };
  return { lat: centre.lat, lng: centre.lng };
}
