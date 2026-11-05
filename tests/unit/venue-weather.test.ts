// The game page's venue weather card: nothing without data, the visible Open-Meteo credit, the condition mapping, the numbers line.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { IDLE_STOP_MS, sceneCondition, VenueWeather, weatherLine } from '../../web/src/components/weather/VenueWeather';

const w = { cond: 'snow', intensity: 2, icy: false, isDay: false, label: 'Snow', tempF: 28, windMph: 9, at: 0, source: 'open-meteo' } as const;

describe('VenueWeather', () => {
  it('renders nothing without data', () => {
    expect(renderToString(createElement(VenueWeather, { weather: undefined }))).toBe('');
    expect(renderToString(createElement(VenueWeather, { weather: null }))).toBe('');
  });
  it('shows the label, numbers and the Open-Meteo credit link when data exists', () => {
    const html = renderToString(createElement(VenueWeather, { weather: { ...w } }));
    expect(html).toContain('data-testid="venue-weather"');
    expect(html).toContain('Weather data by Open-Meteo.com');
    expect(html).toContain('href="https://open-meteo.com/"');
    expect(html).toContain('>Snow<');
    expect(html).toContain('28°F');
  });
  it('maps the seven conditions through and everything else to cloudy', () => {
    for (const c of ['clear', 'partly', 'cloudy', 'rain', 'storm', 'snow', 'fog']) expect(sceneCondition(c)).toBe(c);
    expect(sceneCondition('hail')).toBe('cloudy');
    expect(sceneCondition(undefined)).toBe('cloudy');
  });
  it('the numbers line uses only what exists', () => {
    expect(weatherLine({ tempF: 61.4, windMph: 12.2, precipIn: 0.08 })).toBe('61°F · wind 12 mph · 0.08 in precip');
    expect(weatherLine({})).toBe('');
    expect(weatherLine({ tempF: 50, precipIn: 0 })).toBe('50°F');
  });
  it('the TV loop stops after ten minutes idle', () => expect(IDLE_STOP_MS).toBe(600_000));
});
