// The game page's venue weather: batch 1's single-canvas WeatherBackdrop behind the numbers. Rendered ONLY when the game payload has
// `venue.weather` (open-air venues; the BFF maps the WMO code to one of seven conditions and keeps the Open-Meteo reading fresh for
// 15 minutes). Effects: Full/Lite/Off follow html[data-fx] (tier 'auto'); a TV always passes 'lite'; reduced motion = a still frame.
// On a TV the loop also stops after 10 minutes without a key press, and the canvas is destroyed when the page is left.
import { lazy, Suspense, useEffect, useState } from 'react';
import type { VenueWeather as VenueWeatherData } from '../../../../shared/sports-data';
import '../../styles/venue-weather.css';

const WeatherBackdrop = lazy(() => import('./WeatherBackdrop'));
export const OPEN_METEO_URL = 'https://open-meteo.com/';
export const IDLE_STOP_MS = 10 * 60_000;
const CONDITIONS = ['clear', 'partly', 'cloudy', 'rain', 'storm', 'snow', 'fog'] as const;
type Cond = (typeof CONDITIONS)[number];

/** the server's condition word -> one of the seven scenes (anything else is cloudy, never a blank) */
export const sceneCondition = (c: unknown): Cond => ((CONDITIONS as readonly string[]).includes(String(c)) ? (c as Cond) : 'cloudy');

/** the numbers beside the sky: "61°F · wind 12 mph · 0.08 in precip", only what the server sent */
export function weatherLine(w: Pick<VenueWeatherData, 'tempF' | 'windMph' | 'precipIn'>): string {
  const bits: string[] = [];
  if (Number.isFinite(w.tempF)) bits.push(`${Math.round(w.tempF!)}°F`);
  if (Number.isFinite(w.windMph)) bits.push(`wind ${Math.round(w.windMph!)} mph`);
  if (Number.isFinite(w.precipIn) && w.precipIn! > 0) bits.push(`${w.precipIn!.toFixed(2)} in precip`);
  return bits.join(' · ');
}

const onTv = () => typeof document !== 'undefined' && (document.documentElement.classList.contains('layout-tv') || document.documentElement.classList.contains('native-tv'));

export function VenueWeather({ weather }: { weather?: VenueWeatherData | null }) {
  const [idle, setIdle] = useState(false);
  const tv = onTv();
  useEffect(() => {
    if (!weather || !tv) return;
    let t = setTimeout(() => setIdle(true), IDLE_STOP_MS);
    const wake = () => {
      clearTimeout(t);
      setIdle(false);
      t = setTimeout(() => setIdle(true), IDLE_STOP_MS);
    };
    window.addEventListener('keydown', wake);
    window.addEventListener('pointerdown', wake);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', wake);
      window.removeEventListener('pointerdown', wake);
    };
  }, [!!weather, tv]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!weather) return null;
  const c = sceneCondition(weather.cond);
  const line = weatherLine(weather);
  return (
    <div className="vw" data-testid="venue-weather" data-condition={c}>
      <div className="vw-sky">
        <Suspense fallback={null}>
          <WeatherBackdrop condition={c} isDay={weather.isDay} tier={idle ? 'off' : tv ? 'lite' : 'auto'} size="chip" />
        </Suspense>
      </div>
      <div className="vw-text">
        <strong className="vw-label">{weather.label}</strong>
        {line && <span className="vw-line">{line}</span>}
        <a className="vw-credit" href={OPEN_METEO_URL} target="_blank" rel="noopener noreferrer">Weather data by Open-Meteo.com</a>
      </div>
    </div>
  );
}
