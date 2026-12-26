import { AppError } from './errors.ts';

export interface Point {
  lat: number;
  lng: number;
}
interface City extends Point {
  aliases: string[];
  /** Neighbourhoods people know, so that delivery time can start from their part of town. */
  areas: Record<string, [lat: number, lng: number]>;
}

export const CITIES: Record<string, City> = {
  Bengaluru: {
    lat: 12.9716,
    lng: 77.5946,
    aliases: ['bangalore', 'blr'],
    areas: {
      'MG Road': [12.9756, 77.605],
      Indiranagar: [12.9784, 77.6408],
      Koramangala: [12.9352, 77.6245],
      'HSR Layout': [12.9121, 77.6446],
      Jayanagar: [12.9308, 77.5838],
      Malleshwaram: [13.0031, 77.5643],
      Hebbal: [13.0358, 77.597],
      Whitefield: [12.9698, 77.75],
    },
  },
  Mumbai: {
    lat: 19.076,
    lng: 72.8777,
    aliases: ['bombay'],
    areas: {
      Colaba: [18.9067, 72.8147],
      'Lower Parel': [18.9953, 72.83],
      Dadar: [19.0178, 72.8478],
      Bandra: [19.0596, 72.8295],
      Andheri: [19.1136, 72.8697],
      Powai: [19.1176, 72.906],
      Chembur: [19.0522, 72.9005],
      Borivali: [19.2307, 72.8567],
    },
  },
  Delhi: {
    lat: 28.6139,
    lng: 77.209,
    aliases: ['newdelhi', 'delhincr'],
    areas: {
      'Connaught Place': [28.6315, 77.2167],
      'Karol Bagh': [28.6514, 77.1907],
      'Hauz Khas': [28.5494, 77.2001],
      Saket: [28.5245, 77.2066],
      'Lajpat Nagar': [28.5677, 77.2433],
      'Mayur Vihar': [28.6094, 77.2941],
      Dwarka: [28.5921, 77.046],
      Rohini: [28.7495, 77.0565],
    },
  },
  Hyderabad: {
    lat: 17.385,
    lng: 78.4867,
    aliases: ['hyd'],
    areas: {
      'Banjara Hills': [17.4156, 78.4347],
      'Jubilee Hills': [17.4326, 78.4071],
      'HITEC City': [17.4435, 78.3772],
      Gachibowli: [17.4401, 78.3489],
      Secunderabad: [17.4399, 78.4983],
      Charminar: [17.3616, 78.4747],
      Kukatpally: [17.4948, 78.3996],
      Dilsukhnagar: [17.3688, 78.5247],
    },
  },
  Chennai: {
    lat: 13.0827,
    lng: 80.2707,
    aliases: ['madras'],
    areas: {
      'T Nagar': [13.0418, 80.2341],
      Adyar: [13.0012, 80.2565],
      'Anna Nagar': [13.085, 80.2101],
      Mylapore: [13.0368, 80.2676],
      Nungambakkam: [13.0569, 80.2425],
      Egmore: [13.0732, 80.2609],
      Velachery: [12.9815, 80.218],
      Tambaram: [12.9249, 80.1],
    },
  },
  Pune: {
    lat: 18.5204,
    lng: 73.8567,
    aliases: ['poona'],
    areas: {
      Shivajinagar: [18.5308, 73.8475],
      'Koregaon Park': [18.5362, 73.894],
      Kothrud: [18.5074, 73.8077],
      'Viman Nagar': [18.5679, 73.9143],
      Baner: [18.559, 73.7868],
      Hadapsar: [18.5089, 73.926],
      Swargate: [18.5018, 73.8636],
      Hinjewadi: [18.5912, 73.7389],
    },
  },
};

const key = (value: unknown) =>
  String(value)
    .toLowerCase()
    .replace(/[^a-z]/g, '');

export function parseCity(value: unknown): string {
  const wanted = key(value);
  const match = Object.entries(CITIES).find(([name, c]) => key(name) === wanted || c.aliases.includes(wanted));
  if (!match) throw new AppError('INVALID_INPUT', `Twiggy delivers in ${Object.keys(CITIES).join(', ')}.`);
  return match[0];
}

/** The area by its proper name, or null when none was given. */
export function parseArea(city: string, value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const areas = Object.keys(CITIES[city]!.areas);
  const match = areas.find((name) => key(name) === key(value));
  if (!match) throw new AppError('INVALID_INPUT', `Areas in ${city} are ${areas.join(', ')}.`);
  return match;
}

export function distanceKm(a: Point, b: Point): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Streets are longer than straight lines, and a rider averages 25 km/h in city traffic. */
const ROAD_FACTOR = 1.3;
const RIDER_KMH = 25;

export const travelMinutes = (km: number) => Math.ceil((km * ROAD_FACTOR * 60) / RIDER_KMH);

/** Where to deliver: a pin that really is in the city, else the chosen area, else the city centre. */
export function deliveryPoint(city: string, area: string | null, pin: Partial<Point> = {}): Point {
  const { lat, lng, areas } = CITIES[city]!;
  if (pin.lat != null && pin.lng != null && distanceKm({ lat, lng }, pin as Point) <= 30) {
    return { lat: pin.lat, lng: pin.lng };
  }
  if (area) return { lat: areas[area]![0], lng: areas[area]![1] };
  return { lat, lng };
}
