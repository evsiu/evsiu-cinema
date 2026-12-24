// Every release reaches every device: the package list a release must hold, the checks on the Android apps, and the weekly
// release waiting for the TV apps' builds.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script
import { covered, missing } from '../../scripts/release-complete.mjs';
// @ts-expect-error plain .mjs script
import { homeBuildState, homeIsNewer, tvAppsProblem } from '../../scripts/release-plan.mjs';
import { problems, SIGNER, type Facts } from '../../scripts/apk-gate';

const full = ['evsiu-cinema-androidtv-0.18.8.apk', 'evsiu-cinema-androidtv-0.18.8-debug.apk', 'evsiu-cinema-androidtv-gecko-0.18.8.apk', 'evsiu-home-0.18.8.apk', 'SHA256SUMS-android', 'evsiu-cinema-tizen-unsigned.wgt', 'com.evsiu.cinema_0.18.8_all.ipk', 'SHA256SUMS-tv'];

describe('a release holds every device', () => {
  const without = (n: string) => missing(full.filter((x) => x !== n)).map((p: { device: string }) => p.device);
  it('names the device whose app is missing', () => {
    expect(missing(full)).toEqual([]);
    expect(without('evsiu-cinema-androidtv-gecko-0.18.8.apk')).toEqual(['Zidoo (evsiu Media)']);
    expect(without('evsiu-home-0.18.8.apk')).toEqual(['Zidoo (evsiu Home)']);
    // the Zidoo's build or a debug build never counts as the Fire TV one
    expect(without('evsiu-cinema-androidtv-0.18.8.apk')).toEqual(['Fire TV / Google TV / Shield']);
    expect(without('com.evsiu.cinema_0.18.8_all.ipk')).toEqual(['LG TV']);
  });
  it('checks releases from 0.18.8 on', () => {
    expect(['v0.18.7', 'v0.18.8', 'v0.19.0', 'v1.0.0'].map(covered)).toEqual([false, true, true, true]);
  });
  it('the weekly release waits for a TV build that failed or still runs', () => {
    const ok = { status: 'completed', conclusion: 'success' };
    expect(tvAppsProblem({ 'android.yml': ok, 'tizen-webos.yml': ok })).toBe('');
    expect(tvAppsProblem({ 'android.yml': { status: 'completed', conclusion: 'failure' }, 'tizen-webos.yml': ok })).toMatch(/Zidoo.*failure/);
    expect(tvAppsProblem({ 'android.yml': ok, 'tizen-webos.yml': { status: 'in_progress', conclusion: null } })).toMatch(/still building/);
  });
  it('a build of evsiu Home published after the last release is a change to ship', () => {
    const at = (t: string) => [{ name: 'evsiu-home.apk', updated_at: '2030-01-01T00:00:00Z' }, { name: 'SHA256SUMS-home', updated_at: t }];
    const release = Date.parse('2026-12-19T10:06:00Z');
    expect(homeIsNewer(at('2026-12-23T11:03:41Z'), release)).toBe(true);
    expect(homeIsNewer(at('2026-12-18T11:03:41Z'), release)).toBe(false);
    expect(homeIsNewer([], release)).toBe(false);
  });
  it('waits for evsiu Home while it builds; a failed build never stops the other devices', () => {
    expect(homeBuildState({ status: 'in_progress', conclusion: null })).toBe('wait');
    expect(homeBuildState({ status: 'completed', conclusion: 'failure' })).toBe('failed');
    expect(homeBuildState({ status: 'completed', conclusion: 'success' })).toBe('');
    expect(homeBuildState(undefined)).toBe('');
  });
});

describe('an APK every installed app accepts as its update', () => {
  const gecko: Facts = { packageName: 'com.evsiu.cinema.tv', versionCode: 300, versionName: 'x', minSdk: 26, signer: SIGNER, abis: ['armeabi-v7a', 'arm64-v8a'] };
  it('passes a good one', () => expect(problems('gecko', gecko, { published: 299 })).toEqual([]));
  it.each([
    ['another key', { signer: 'f'.repeat(64) }, /another key/],
    ['no signature', { signer: null }, /not signed/],
    ['64-bit only (refused by the Zidoo on 19 Dec)', { abis: ['arm64-v8a'] }, /no armeabi-v7a/],
    ['needs a newer Android', { minSdk: 31 }, /needs Android API 31/],
    ['a version number that went back', { versionCode: 1 }, /below the published/],
    ['a renamed package', { packageName: 'com.evsiu.media' }, /package com\.evsiu\.media/],
  ])('refuses %s', (_n, over, why) => expect(problems('gecko', { ...gecko, ...over }, { published: 299 }).join()).toMatch(why));
  it('a Fire TV on Fire OS 6 keeps getting the standard build', () => {
    expect(problems('standard', { ...gecko, minSdk: 26, abis: [] }).join()).toMatch(/Fire OS 6/);
  });
});
