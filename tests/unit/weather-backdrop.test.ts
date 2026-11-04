// WeatherBackdrop rules: tier selection (Effects, reduced motion, TV), condition words, the words beside the sky, no node without data,
// the visible Open-Meteo credit, the script-free fallback class, and that the lazy chunk's CSS is Chromium 85 safe and composited.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeWeather, normalizeCondition, pickWeatherTier, skyClass, WX_CONDITIONS, IDLE_STOP_MS } from '../../web/src/components/weather/wx-tier';
import { VenueWeather } from '../../web/src/components/weather/VenueWeather';

const env = (o = {}) => ({ fx: null, reducedMotion: false, tv: false, hero: false, ...o }) as Parameters<typeof pickWeatherTier>[1];

describe('tier selection', () => {
  it('auto follows html[data-fx]', () => {
    expect(pickWeatherTier('auto', env({ fx: 'full' }))).toBe('full');
    expect(pickWeatherTier('auto', env({ fx: 'lite' }))).toBe('lite');
    expect(pickWeatherTier('auto', env({ fx: 'off' }))).toBe('off');
  });
  it('without data-fx, reduced motion means off, otherwise full', () => {
    expect(pickWeatherTier('auto', env({ reducedMotion: true }))).toBe('off');
    expect(pickWeatherTier('auto', env())).toBe('full');
  });
  it('the prop is a ceiling: Effects and reduced motion only lower it', () => {
    expect(pickWeatherTier('full', env({ fx: 'lite' }))).toBe('lite');
    expect(pickWeatherTier('lite', env({ fx: 'full' }))).toBe('lite');
    expect(pickWeatherTier('full', env({ fx: 'off' }))).toBe('off');
    expect(pickWeatherTier('full', env({ reducedMotion: true }))).toBe('off');
  });
  it('a TV never runs Full; a Lite-or-less hero never runs Full either', () => {
    expect(pickWeatherTier('full', env({ fx: 'full', tv: true }))).toBe('lite');
    expect(pickWeatherTier('auto', env({ fx: 'off', tv: true }))).toBe('off');
    expect(pickWeatherTier('full', env({ fx: 'lite', hero: true }))).toBe('lite');
    expect(pickWeatherTier('full', env({ fx: 'full', hero: true }))).toBe('full');
  });
  it('the TV loop stops after ten minutes idle', () => expect(IDLE_STOP_MS).toBe(600_000));
});

describe('conditions and words', () => {
  it('the seven scenes map to themselves; synonyms and unknowns never blank', () => {
    for (const c of WX_CONDITIONS) expect(normalizeCondition(c)).toBe(c);
    expect(normalizeCondition('Partly Cloudy')).toBe('partly');
    expect(normalizeCondition('thunderstorm')).toBe('storm');
    expect(normalizeCondition('overcast')).toBe('cloudy');
    expect(normalizeCondition('??')).toBe('cloudy');
    expect(normalizeCondition(undefined)).toBe('cloudy');
  });
  it('describes the reading with only the numbers that exist', () => {
    expect(describeWeather({ condition: 'rain', isDay: true, tempF: 61.4, windMph: 12.2, precipIn: 0.08 })).toEqual({ label: 'Rain', line: '61°F · wind 12 mph · 0.08 in precip' });
    expect(describeWeather({ condition: 'clear', isDay: false })).toEqual({ label: 'Clear (night)', line: '' });
  });
  it('the no-script fallback is a plain sky class', () => expect(skyClass('snow', false)).toBe('wx wx-k-snow-n wx-still'));
});

describe('VenueWeather', () => {
  it('renders nothing without data', () => {
    expect(renderToString(createElement(VenueWeather, { weather: undefined }))).toBe('');
    expect(renderToString(createElement(VenueWeather, { weather: null }))).toBe('');
  });
  it('shows the label, numbers and the Open-Meteo credit link when data exists', () => {
    const html = renderToString(createElement(VenueWeather, { weather: { condition: 'snow', isDay: false, tempF: 28, windMph: 9 } }));
    expect(html).toContain('data-testid="venue-weather"');
    expect(html).toContain('Weather data by Open-Meteo.com');
    expect(html).toContain('href="https://open-meteo.com/"');
    expect(html).toContain('Snow (night)');
  });
});

describe('weather css', () => {
  const css = readFileSync(join(__dirname, '../../web/src/components/weather/wx-scene.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('Chromium 85 safe and no backdrop-filter', () => expect(css).not.toMatch(/aspect-ratio|\binset\s*:|:is\(|:has\(|@container|backdrop-filter/));
  it('keyframes move transform and opacity only', () => {
    for (const m of css.matchAll(/@keyframes\s+[\w-]+\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) expect(m[1]).not.toMatch(/(box-shadow|background|filter|width|height|top|left|margin)\s*:/);
  });
});
