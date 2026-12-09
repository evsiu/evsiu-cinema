// deploy/truenas/best-quality-profile.py: the merged "Best available (4K first)" profile (its pure build() is run through python3) and
// the BFF's pick of it for the Sonarr series it adds.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isAnimeSeries, pickQualityProfile } from '../../server/src/pipeline/episodeget';

const hasPython = (() => {
  try {
    execFileSync('python3', ['--version']);
    return true;
  } catch {
    return false;
  }
})();

// Radarr-shaped profiles (items list every quality; groups carry their own id and name)
const q = (id: number, name: string, allowed: boolean) => ({ quality: { id, name }, items: [], allowed });
const group = (id: number, name: string, members: [number, string][], allowed: boolean) => ({ id, name, allowed, items: members.map(([i, n]) => q(i, n, allowed)) });
const items = (on: string[]) => [
  q(7, 'Bluray-1080p', on.includes('Bluray-1080p')),
  group(1001, 'WEB 1080p', [[3, 'WEBDL-1080p'], [15, 'WEBRip-1080p']], on.includes('WEB 1080p')),
  q(30, 'Remux-1080p', on.includes('Remux-1080p')),
  group(1002, 'WEB 2160p', [[18, 'WEBDL-2160p'], [17, 'WEBRip-2160p']], on.includes('WEB 2160p')),
  q(19, 'Bluray-2160p', on.includes('Bluray-2160p')),
  q(31, 'Remux-2160p', on.includes('Remux-2160p')),
];
// CF ids: 1 x265 (no HDR/DV), 2 x265 (HD), 3 HD Bluray Tier 01, 4 UHD Bluray Tier 01, 5 DV (w/o HDR fallback), 6 DV Boost, 7 HDR10+ Boost,
// 8 DD+ ATMOS, 9 TrueHD ATMOS, 10 Multi-audio
const fmts = (scores: Record<number, number>) => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => ({ format: id, name: `cf${id}`, score: scores[id] ?? 0 }));
const uhd = { id: 8, name: 'UHD Bluray + WEB', upgradeAllowed: true, cutoff: 1002, minFormatScore: 0, cutoffFormatScore: 10000, items: items(['WEB 2160p', 'Bluray-2160p']), formatItems: fmts({ 1: -10000, 4: 1800, 8: 3000, 9: 5000, 10: 25 }) };
const hd = { id: 7, name: 'HD Bluray + WEB', upgradeAllowed: true, cutoff: 7, minFormatScore: 0, items: items(['Bluray-1080p', 'WEB 1080p']), formatItems: fmts({ 2: -10000, 3: 1800, 4: 1, 8: 0 }) };
const formats = {
  'dv (w/o hdr fallback)': [5, 'dv-wo-hdr-fallback', -10000],
  'dv boost': [6, 'dv-boost', 1000],
  'hdr10+ boost': [7, 'hdr10plus-boost', 100],
  'dd+ atmos': [8, 'ddplus-atmos', 3000],
  'truehd atmos': [9, 'truehd-atmos', 5000],
  'multi-audio': [10, null, 0],
};

type Built = typeof uhd & { name: string };
function build(remux = false): Built {
  const py = `
import json, sys, importlib.util
spec = importlib.util.spec_from_file_location("bqp", "deploy/truenas/best-quality-profile.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
a = json.load(sys.stdin)
print(json.dumps(m.build(a["uhd"], a["hd"], {k: tuple(v) for k, v in a["formats"].items()}, remux=a["remux"])))`;
  return JSON.parse(execFileSync('python3', ['-I', '-B', '-c', py], { input: JSON.stringify({ uhd, hd, formats, remux }), cwd: process.cwd() }).toString());
}
const allowed = (p: Built) => p.items.filter((i) => i.allowed).map((i) => ('quality' in i && i.quality ? i.quality.name : (i as { name: string }).name));
const score = (p: Built, id: number) => p.formatItems.find((f) => f.format === id)!.score;

describe.skipIf(!hasPython)('Best available (4K first): 4K whenever it exists, 1080p only as the fallback', () => {
  it('allows the 2160p and the 1080p qualities of both TRaSH profiles, keeps the 2160p cutoff, and upgrades a fallback', () => {
    const p = build();
    expect(p.name).toBe('Best available (4K first)');
    expect(p).not.toHaveProperty('id');
    expect(allowed(p).sort()).toEqual(['Bluray-1080p', 'Bluray-2160p', 'WEB 1080p', 'WEB 2160p']);
    // group members follow their group
    const web1080 = p.items.find((i) => (i as { name?: string }).name === 'WEB 1080p') as ReturnType<typeof group>;
    expect(web1080.items.every((m) => m.allowed)).toBe(true);
    // the quality order (1080p items before 2160p ones) is untouched: Radarr ranks by it before any score
    expect(p.items.map((i) => ('quality' in i && i.quality ? i.quality.name : (i as { name: string }).name))).toEqual(uhd.items.map((i) => ('quality' in i && i.quality ? i.quality.name : (i as { name: string }).name)));
    expect(p.cutoff).toBe(1002);
    expect(p.upgradeAllowed).toBe(true);
    expect(p.minFormatScore).toBe(0);
    expect(allowed(p)).not.toContain('Remux-2160p');
  });

  it('keeps both profiles’ penalties and tiers (2160p wins a conflict) and adds the HDR / audio scores', () => {
    const p = build();
    expect(score(p, 1)).toBe(-10000); // x265 without HDR/DV (from the 4K profile)
    expect(score(p, 2)).toBe(-10000); // x265 at 1080p (from the 1080p profile)
    expect(score(p, 3)).toBe(1800); // HD Bluray tier, only in the 1080p profile
    expect(score(p, 4)).toBe(1800); // UHD tier: the 4K profile's value, not the 1080p one's
    expect(score(p, 5)).toBe(-10000); // Dolby Vision profile 5 (no HDR10 base) is never grabbed
    expect(score(p, 6)).toBe(1000);
    expect(score(p, 7)).toBe(1000); // HDR10+ as strong as DV: Samsung TVs show HDR10+, not DV
    expect(score(p, 8)).toBe(3000);
    expect(score(p, 9)).toBe(5000);
    expect(score(p, 10)).toBe(25); // not one of ours: left alone
  });

  it('--remux adds Remux-2160p and makes it the cutoff (Radarr only, opt-in)', () => {
    const p = build(true);
    expect(allowed(p)).toContain('Remux-2160p');
    expect(p.cutoff).toBe(31);
  });

  it('never changes its inputs', () => {
    const before = JSON.stringify([uhd, hd]);
    build(true);
    expect(JSON.stringify([uhd, hd])).toBe(before);
  });
});

describe.skipIf(!hasPython)('Best available (anime): 1080p and 2160p in one group, scores decide', () => {
  // Sonarr-shaped 4K-first profile: WEB 1080p (group) < WEB 2160p (group), Bluray-1080p not allowed; CF 10 = Dual audio
  const sonarrBest = { ...uhd, name: 'Best available (4K first)', items: items(['WEB 1080p', 'WEB 2160p']), cutoff: 1002 };
  function anime(): Built {
    const py = `
import json, sys, importlib.util
spec = importlib.util.spec_from_file_location("bqp", "deploy/truenas/best-quality-profile.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
print(json.dumps(m.build_anime(json.load(sys.stdin), 10)))`;
    return JSON.parse(execFileSync('python3', ['-I', '-B', '-c', py], { input: JSON.stringify(sonarrBest), cwd: process.cwd() }).toString());
  }
  it('puts every allowed 1080p and 2160p quality in ONE group at the top tier, so scores decide between them', () => {
    const p = anime();
    expect(p.name).toBe('Best available (anime)');
    expect(p).not.toHaveProperty('id');
    const on = p.items.filter((i) => i.allowed) as unknown as { id: number; name: string; items: { quality: { name: string }; allowed: boolean }[] }[];
    expect(on).toHaveLength(1);
    expect(on[0]!.items.map((m) => m.quality.name).sort()).toEqual(['WEBDL-1080p', 'WEBDL-2160p', 'WEBRip-1080p', 'WEBRip-2160p']);
    expect(on[0]!.items.every((m) => m.allowed)).toBe(true);
    expect(on[0]!.id).toBeGreaterThan(1002);
    expect(p.cutoff).toBe(on[0]!.id);
    // the group sits where WEB 2160p was (the top): nothing allowed outranks it
    expect(p.items.indexOf(on[0] as never)).toBe(sonarrBest.items.findIndex((i) => (i as { name?: string }).name === 'WEB 2160p') - 1);
  });
  it('scores Dual audio 0 (Edison 9 Dec: anime plays in Japanese) and keeps every other score', () => {
    const p = anime();
    expect(score(p, 10)).toBe(0);
    expect(score(p, 1)).toBe(-10000);
    expect(score(p, 9)).toBe(5000);
  });
  it('the app adds anime with this profile and the anime type', () => {
    const list = [{ id: 7, name: 'WEB-1080p' }, { id: 9, name: 'Best available (4K first)' }, { id: 10, name: 'Best available (anime)' }];
    expect(pickQualityProfile(list, true)?.id).toBe(10);
    expect(pickQualityProfile(list)?.id).toBe(9);
    expect(pickQualityProfile(list.slice(0, 2), true)?.id).toBe(9);
    expect(isAnimeSeries({ genres: ['Animation', 'Anime', 'Fantasy'] })).toBe(true);
    expect(isAnimeSeries({ genres: ['Animation'], originalLanguage: { name: 'Japanese' } })).toBe(true);
    expect(isAnimeSeries({ genres: ['Animation'], originalLanguage: { name: 'English' } })).toBe(false);
    expect(isAnimeSeries({ genres: ['Drama'], originalLanguage: { name: 'Japanese' } })).toBe(false);
  });
});

describe('the script is safe to keep in a public repo and matches the vendored TRaSH formats', () => {
  const src = readFileSync('deploy/truenas/best-quality-profile.py', 'utf8');
  it('reads keys from the apps’ own files and has no addresses', () => {
    expect(src).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(src).toMatch(/config\.xml/);
  });
  it('every slug it uses is vendored for both arrs, with the TRaSH id and name', () => {
    const slugs = ['dv-wo-hdr-fallback', 'dv-boost', 'hdr10plus-boost', 'hdr', 'truehd-atmos', 'dts-x', 'atmos-undefined', 'ddplus-atmos', 'truehd', 'dts-hd-ma', 'flac', 'pcm', 'dts-hd-hra', 'ddplus', 'dts-es', 'dts', 'aac', 'dd'];
    for (const app of ['radarr', 'sonarr'])
      for (const s of slugs) {
        expect(src).toContain(`"${s}"`);
        const j = JSON.parse(readFileSync(`config/trash/${app}-${s}.json`, 'utf8')) as { trash_id: string; name: string; specifications: unknown[] };
        expect(j.trash_id).toMatch(/^[0-9a-f]{32}$/);
        expect(j.specifications.length).toBeGreaterThan(0);
      }
    expect(JSON.parse(readFileSync('config/trash/radarr-dv-wo-hdr-fallback.json', 'utf8')).name).toBe('DV (w/o HDR fallback)');
  });
});

describe('the app’s own Sonarr adds follow the best-quality profile', () => {
  it('"Best available (4K first)" wins over WEB-1080p / HD-1080p in any order; without it nothing changes', () => {
    const list = [{ id: 1, name: 'Any' }, { id: 4, name: 'HD-1080p' }, { id: 7, name: 'WEB-1080p' }, { id: 8, name: 'WEB-2160p' }, { id: 9, name: 'Best available (4K first)' }];
    expect(pickQualityProfile(list)?.id).toBe(9);
    expect(pickQualityProfile([...list].reverse())?.id).toBe(9);
    expect(pickQualityProfile(list.filter((p) => p.id !== 9))?.id).toBe(7);
  });
});
