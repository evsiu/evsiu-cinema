// The game page's venue weather: a cartoon sky behind the numbers. Rendered ONLY when the game payload has `venue.weather`
// (outdoor games; the BFF keeps the Open-Meteo reading fresh for 15 minutes and serves a stale one on an error).
import { lazy, Suspense } from 'react';
import { describeWeather, normalizeCondition, type VenueWeatherData } from './wx-tier';
import '../../styles/venue-weather.css';

const WeatherBackdrop = lazy(() => import('./WeatherBackdrop'));
export const OPEN_METEO_URL = 'https://open-meteo.com/';

export function VenueWeather({ weather }: { weather?: VenueWeatherData | null }) {
  if (!weather) return null;
  const c = normalizeCondition(weather.condition);
  const d = describeWeather(weather);
  return (
    <div className="vw" data-testid="venue-weather" data-condition={c}>
      <div className="vw-sky">
        <Suspense fallback={null}>
          <WeatherBackdrop condition={c} isDay={weather.isDay} tier="auto" size="chip" />
        </Suspense>
      </div>
      <div className="vw-text">
        <strong className="vw-label">{d.label}</strong>
        {d.line && <span className="vw-line">{d.line}</span>}
        <a className="vw-credit" href={OPEN_METEO_URL} target="_blank" rel="noopener noreferrer">Weather data by Open-Meteo.com</a>
      </div>
    </div>
  );
}
