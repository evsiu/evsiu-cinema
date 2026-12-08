// Venue weather (batch 1, step 6): Open-Meteo `current` + `daily` for a venue's coordinates, mapped to the seven animated conditions the page draws.
// Weather data by Open-Meteo.com (CC BY 4.0, non-commercial use; https://open-meteo.com/) - the attribution string travels in the payload.
// Fahrenheit / mph / inch. 15-minute cache per venue (coordinates rounded to 3 decimals), the last good reading is served (flagged stale) when the
// source fails, rate-limited or switched off (SRC_OPEN_METEO=off); the module is then simply absent from the game payload.
import type { VenueWeather, WeatherCondition } from '../../../shared/sports-data';
import type { SwrCache } from '../../../shared/swr';
import { isEnabled, type HealthBook } from './source-health';
import { politeFetch, TTL_CLASS, type RateLimiter } from './sports-infra';

export const ATTRIBUTION = 'Weather data by Open-Meteo.com';

/** Open-Meteo's documented WMO codes -> condition, intensity (1 light .. 3 heavy), icy flag, label. 28 codes from the documentation, plus 97 from the report table. */
export const WMO: Record<number, [WeatherCondition, 1 | 2 | 3, boolean, string]> = {
  0: ['clear', 2, false, 'Clear sky'], 1: ['clear', 2, false, 'Mainly clear'], 2: ['partly', 2, false, 'Partly cloudy'], 3: ['cloudy', 2, false, 'Overcast'],
  45: ['fog', 2, false, 'Fog'], 48: ['fog', 2, true, 'Rime fog'],
  51: ['rain', 1, false, 'Light drizzle'], 53: ['rain', 2, false, 'Drizzle'], 55: ['rain', 3, false, 'Dense drizzle'], 56: ['rain', 1, true, 'Freezing drizzle'], 57: ['rain', 3, true, 'Dense freezing drizzle'],
  61: ['rain', 1, false, 'Light rain'], 63: ['rain', 2, false, 'Rain'], 65: ['rain', 3, false, 'Heavy rain'], 66: ['rain', 1, true, 'Freezing rain'], 67: ['rain', 3, true, 'Heavy freezing rain'],
  71: ['snow', 1, false, 'Light snow'], 73: ['snow', 2, false, 'Snow'], 75: ['snow', 3, false, 'Heavy snow'], 77: ['snow', 1, false, 'Snow grains'],
  80: ['rain', 1, false, 'Light showers'], 81: ['rain', 2, false, 'Showers'], 82: ['rain', 3, false, 'Violent showers'],
  85: ['snow', 1, false, 'Snow showers'], 86: ['snow', 3, false, 'Heavy snow showers'],
  95: ['storm', 2, false, 'Thunderstorm'], 96: ['storm', 2, false, 'Thunderstorm, hail'], 97: ['storm', 3, false, 'Heavy thunderstorm'], 99: ['storm', 3, false, 'Severe thunderstorm, hail'],
};
/** pure: a WMO code (and is_day) → our condition. An unknown code is "cloudy", never a crash. */
export function mapWmo(code: number, isDay: number | boolean | undefined): { cond: WeatherCondition; intensity: 1 | 2 | 3; icy: boolean; label: string; isDay: boolean } {
  const r = WMO[code] ?? (['cloudy', 2, false, `Unknown (${code})`] as [WeatherCondition, 1 | 2 | 3, boolean, string]);
  return { cond: r[0], intensity: r[1], icy: r[2], label: r[3], isDay: !(isDay === 0 || isDay === false) };
}

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

/** pure: an Open-Meteo forecast answer → VenueWeather. Undefined when `current` is missing. */
export function shapeWeather(j: J, at: number): (VenueWeather & { hiF?: number; loF?: number; sunrise?: string; sunset?: string }) | undefined {
  const c = j?.current;
  const code = num(c?.weather_code);
  if (!c || code === undefined) return undefined;
  const m = mapWmo(code, c.is_day);
  const d = j.daily ?? {};
  return {
    cond: m.cond, intensity: m.intensity, icy: m.icy, isDay: m.isDay, label: m.label,
    ...(num(c.temperature_2m) !== undefined ? { tempF: Math.round(c.temperature_2m) } : {}),
    ...(num(c.wind_speed_10m) !== undefined ? { windMph: Math.round(c.wind_speed_10m) } : {}),
    ...(num(c.precipitation) !== undefined ? { precipIn: Math.round(c.precipitation * 100) / 100 } : {}),
    ...(num(d.temperature_2m_max?.[0]) !== undefined ? { hiF: Math.round(d.temperature_2m_max[0]) } : {}),
    ...(num(d.temperature_2m_min?.[0]) !== undefined ? { loF: Math.round(d.temperature_2m_min[0]) } : {}),
    ...(typeof d.sunrise?.[0] === 'string' ? { sunrise: d.sunrise[0] } : {}),
    ...(typeof d.sunset?.[0] === 'string' ? { sunset: d.sunset[0] } : {}),
    at, source: 'open-meteo', attribution: ATTRIBUTION,
  };
}

export const weatherUrl = (lat: number, lon: number): string =>
  `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`
  + '&current=temperature_2m,weather_code,is_day,wind_speed_10m,precipitation'
  + '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset'
  + '&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=auto&forecast_days=1';

export class Weather {
  private get: ReturnType<typeof politeFetch>;
  /** last good reading per venue (coordinates to 3 dp): served flagged stale when the source fails */
  private last = new Map<string, VenueWeather>();
  constructor(private cache: SwrCache, f: typeof fetch, private health?: HealthBook, limiter?: RateLimiter, private now: () => number = Date.now) {
    this.get = politeFetch(f, limiter);
  }
  /** weather now at the coordinates, or undefined (source off, hidden, or nothing cached and the call failed) */
  async at(lat: number, lon: number): Promise<VenueWeather | undefined> {
    if (!isEnabled('open-meteo') || (this.health && !this.health.visible('open-meteo'))) return undefined;
    const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
    try {
      const w = await this.cache.get(`wx:${key}`, TTL_CLASS.weather, async () => {
        if (this.health && !this.health.mayFetch('open-meteo')) throw new Error('backed off');
        try {
          const r = await this.get(weatherUrl(lat, lon), { timeoutMs: 6000 });
          const w = shapeWeather(await r.json(), this.now());
          if (!w) throw new Error('shape');
          this.health?.success('open-meteo');
          this.last.set(key, w);
          return w;
        } catch (e) {
          if (!/backed off/.test(String((e as Error).message))) this.health?.failure('open-meteo', e, String((e as Error).message) === 'shape');
          throw e;
        }
      });
      // the cache serves the old reading while it refreshes: say so when it is older than its TTL (the refresh failed or is pending)
      return this.now() - w.at > TTL_CLASS.weather ? { ...w, stale: true } : w;
    } catch {
      const prev = this.last.get(key);
      return prev ? { ...prev, stale: true } : undefined;
    }
  }
}
