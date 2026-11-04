// Pure rules for the weather scene: which condition word, which tier. No DOM, so they are unit-tested in node.
export type WxCondition = 'clear' | 'partly' | 'cloudy' | 'rain' | 'storm' | 'snow' | 'fog';
export type WxTier = 'full' | 'lite' | 'off';
export const WX_CONDITIONS: WxCondition[] = ['clear', 'partly', 'cloudy', 'rain', 'storm', 'snow', 'fog'];

/** the venue's weather as the BFF sends it (`venue.weather` on the game payload; the server maps the WMO code, the web only draws) */
export interface VenueWeatherData {
  condition: string;
  isDay: boolean;
  tempF?: number;
  windMph?: number;
  precipIn?: number;
  attribution?: string;
}

const SYN: Record<string, WxCondition> = {
  sunny: 'clear', clear: 'clear', 'partly-cloudy': 'partly', partly_cloudy: 'partly', partlycloudy: 'partly', partly: 'partly', mostlysunny: 'partly',
  cloudy: 'cloudy', overcast: 'cloudy', clouds: 'cloudy', rain: 'rain', drizzle: 'rain', showers: 'rain', shower: 'rain', thunderstorm: 'storm', storm: 'storm', thunder: 'storm',
  snow: 'snow', sleet: 'snow', flurries: 'snow', fog: 'fog', mist: 'fog', haze: 'fog',
};
/** any condition word from the server -> one of the seven scenes (unknown -> cloudy, never a blank) */
export function normalizeCondition(c: string | undefined | null): WxCondition {
  const k = String(c ?? '').toLowerCase().replace(/[\s]+/g, '-');
  return SYN[k] ?? SYN[k.replace(/-/g, '_')] ?? SYN[k.replace(/-/g, '')] ?? 'cloudy';
}

const RANK: Record<WxTier, number> = { off: 0, lite: 1, full: 2 };
const min = (a: WxTier, b: WxTier): WxTier => (RANK[a] <= RANK[b] ? a : b);

export interface WxEnv {
  /** html[data-fx] (null when the app has not set it) */
  fx: WxTier | null;
  reducedMotion: boolean;
  tv: boolean;
  /** the 1080p-class backdrop (fill-rate bound), not the chip */
  hero: boolean;
}

/** The tier a scene runs at. The prop is a ceiling; the Effects setting and reduced motion can only lower it; a TV never runs Full
 *  (the one decorative loop allowed there is the small Lite scene, see styles/tv.css). */
export function pickWeatherTier(req: WxTier | 'auto', env: WxEnv): WxTier {
  const base: WxTier = env.fx ?? (env.reducedMotion ? 'off' : 'full');
  let t = req === 'auto' ? base : min(req, base);
  if (env.tv || (env.hero && base !== 'full')) t = min(t, 'lite');
  return t;
}

/** the sky class that paints with no script at all (the fallback when the scene cannot mount) */
export const skyClass = (c: WxCondition, isDay: boolean) => `wx wx-k-${c}-${isDay ? 'd' : 'n'} wx-still`;

export const IDLE_STOP_MS = 10 * 60_000;

const LABEL: Record<WxCondition, string> = { clear: 'Clear', partly: 'Partly cloudy', cloudy: 'Cloudy', rain: 'Rain', storm: 'Thunderstorms', snow: 'Snow', fog: 'Fog' };
/** the words beside the scene: "Rain", and "64°F · wind 12 mph · 0.08 in" from whichever numbers the server sent */
export function describeWeather(w: VenueWeatherData): { label: string; line: string } {
  const c = normalizeCondition(w.condition);
  const bits: string[] = [];
  if (Number.isFinite(w.tempF)) bits.push(`${Math.round(w.tempF!)}°F`);
  if (Number.isFinite(w.windMph)) bits.push(`wind ${Math.round(w.windMph!)} mph`);
  if (Number.isFinite(w.precipIn) && w.precipIn! > 0) bits.push(`${w.precipIn!.toFixed(2)} in precip`);
  return { label: `${LABEL[c]}${w.isDay ? '' : ' (night)'}`, line: bits.join(' · ') };
}
