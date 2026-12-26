// Round 6: config/recyclarr.yml validates against Recyclarr's own JSON schema (vendored in contracts/recyclarr-schema)
// and every trash_id in it exists in the TRaSH Guides snapshot (contracts/trash-ids.json); the 8K custom formats match
// 8K release names and nothing else.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Ajv from 'ajv';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const config = parse(read('config/recyclarr.yml'), { customTags: [{ tag: '!env_var', resolve: (v: string) => `\${${v}}` }] }) as Record<string, Record<string, {
  quality_profiles: { trash_id?: string; name?: string; qualities?: { name: string; qualities?: string[] }[]; min_format_score?: number }[];
  custom_formats: { trash_ids: string[]; assign_scores_to: { name?: string; trash_id?: string }[] }[];
}>>;
const trash = JSON.parse(read('contracts/trash-ids.json')) as {
  customFormats: Record<'radarr' | 'sonarr', Record<string, { id: string; name: string; default: number }>>;
  qualityProfiles: Record<'radarr' | 'sonarr', Record<string, { id: string; name: string; qualities: string[] }>>;
};

describe('config/recyclarr.yml', () => {
  it('validates against Recyclarr’s config schema', () => {
    const ajv = new Ajv({ allErrors: true, strict: false });
    const dir = join(root, 'contracts/recyclarr-schema');
    for (const f of readdirSync(join(dir, 'config'))) ajv.addSchema({ ...JSON.parse(readFileSync(join(dir, 'config', f), 'utf8')), $id: `https://recyclarr.invalid/config/${f}` });
    const validate = ajv.compile({ ...JSON.parse(readFileSync(join(dir, 'config-schema.json'), 'utf8')), $id: 'https://recyclarr.invalid/config-schema.json' });
    const ok = validate(config);
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });
  it('every trash_id is a real TRaSH custom format / quality profile of that service', () => {
    for (const svc of ['radarr', 'sonarr'] as const) {
      const cfIds = new Set(Object.values(trash.customFormats[svc]).map((x) => x.id));
      const qpIds = new Set(Object.values(trash.qualityProfiles[svc]).map((x) => x.id));
      for (const inst of Object.values(config[svc])) {
        for (const p of inst.quality_profiles) if (p.trash_id) expect(qpIds.has(p.trash_id), `${svc} profile ${p.trash_id}`).toBe(true);
        for (const c of inst.custom_formats) for (const id of c.trash_ids) expect(cfIds.has(id), `${svc} cf ${id}`).toBe(true);
        // scores only go to profiles defined in the same instance
        const names = new Set(inst.quality_profiles.map((p) => p.name));
        for (const c of inst.custom_formats) for (const a of c.assign_scores_to) expect(names.has(a.name)).toBe(true);
      }
    }
  });
  it('both lanes on both services; every audio format TRaSH scores is present; 8K profile only on the 4K servers', () => {
    expect(Object.keys(config.radarr)).toEqual(['radarr', 'radarr-4k']);
    expect(Object.keys(config.sonarr)).toEqual(['sonarr', 'sonarr-4k']);
    const audio = ['truehd-atmos', 'dts-x', 'ddplus-atmos', 'truehd', 'dts-hd-ma', 'flac', 'pcm', 'dts-hd-hra', 'ddplus', 'dts', 'aac', 'dd'];
    for (const svc of ['radarr', 'sonarr'] as const)
      for (const inst of Object.values(config[svc])) {
        const all = new Set(inst.custom_formats.flatMap((c) => c.trash_ids));
        for (const a of audio) expect(all.has(trash.customFormats[svc][a].id), `${svc} ${a}`).toBe(true);
        expect(all.has(trash.customFormats[svc]['dv-wo-hdr-fallback'].id)).toBe(true); // never DV profile 5 for Samsung
      }
    expect(config.radarr.radarr.quality_profiles.some((p) => p.name?.startsWith('8K'))).toBe(false);
    const k8 = config.radarr['radarr-4k'].quality_profiles.find((p) => p.name === '8K (optional)')!;
    expect(k8.min_format_score).toBeGreaterThan(Math.max(...Object.values(trash.customFormats.radarr).map((x) => x.default ?? 0)));
  });
  it('Best available: 4K before 1080p, own language, no bad groups, on both services (what friends’ servers pick by)', () => {
    const scored = (svc: 'radarr' | 'sonarr', profile: string) =>
      new Set(config[svc][svc].custom_formats.filter((c) => c.assign_scores_to.some((a) => a.name === profile)).flatMap((c) => c.trash_ids));
    for (const [svc, name] of [['radarr', 'Best available (4K first)'], ['sonarr', 'Best available (4K first)'], ['sonarr', 'Best available (anime)']] as const) {
      const p = config[svc][svc].quality_profiles.find((x) => x.name === name)!;
      expect(p.qualities![0].qualities ?? [p.qualities![0].name], name).toEqual(expect.arrayContaining([expect.stringContaining('2160p')]));
      const ids = scored(svc, name);
      for (const cf of ['language-not-original', 'lq', 'br-disk', 'upscaled', 'web-tier-01', 'hdr', 'dv-wo-hdr-fallback']) expect(ids.has(trash.customFormats[svc][cf].id), `${name} ${cf}`).toBe(true);
    }
  });
  it('the 8K custom format matches 8K release names only', () => {
    for (const svc of ['radarr', 'sonarr']) {
      const cf = JSON.parse(read(`config/${svc}-cf-8k.json`)) as { specifications: { implementation: string; fields: { value: string } }[] };
      const re = new RegExp(cf.specifications[0].fields.value, 'i');
      for (const yes of ['Film.2024.4320p.WEB-DL.DDP5.1.Atmos.HEVC-GRP', 'Film 2024 UHD-8K HDR10 HEVC', 'Film.2024.8K.HDR.REMUX.TrueHD.7.1.Atmos-GRP']) expect(re.test(yes), yes).toBe(true);
      for (const no of ['Film.2024.2160p.WEB-DL.DDP5.1.Atmos.HEVC-GRP', 'Film.2024.1080p.BluRay.x264-8KGRP', 'Film.2024.2160p.UHD.BluRay.REMUX']) expect(re.test(no), no).toBe(false);
    }
  });
  it('multi-audio / multi-subs formats match language-rich release names only, and their scores stay a tie-breaker', () => {
    const rx = (svc: string, slug: string) => new RegExp((JSON.parse(read(`config/${svc}-cf-${slug}.json`)) as { specifications: { fields: { value: string } }[] }).specifications[0].fields.value, 'i');
    for (const svc of ['radarr', 'sonarr']) {
      const audio = rx(svc, 'multi-audio');
      const subs = rx(svc, 'multi-subs');
      for (const yes of ['Film.2024.MULTi.1080p.WEB.H264-GRP', 'Film 2024 Dual Audio 1080p', 'Film.2024.Multi-Audio.2160p', 'Show.S01E01.MULTI.VFF.2160p', 'Film.2024.Multi.Language.1080p']) expect(audio.test(yes), yes).toBe(true);
      for (const no of ['Film.2024.1080p.WEB-DL.DDP5.1-GRP', 'Multiverse.of.Madness.2022.1080p', 'Film.2024.1080p.WEB-DL.MULTi-SUBS.x264', 'Film.2024.Multiple.Choice.1080p']) expect(audio.test(no), no).toBe(false);
      for (const yes of ['Film.2024.1080p.WEB-DL.MULTi-SUBS.x264', 'Film 2024 Multi Subs 1080p', 'Film.2024.Multi.Subtitles.2160p']) expect(subs.test(yes), yes).toBe(true);
      for (const no of ['Film.2024.MULTi.1080p.WEB.H264-GRP', 'Film.2024.1080p.WEB-DL.DDP5.1-GRP']) expect(subs.test(no), no).toBe(false);
    }
    const script = read('deploy/truenas/multilang-formats.py');
    const m = script.match(/SCORES = \{"multi-audio": (\d+), "multi-subs": (\d+)\}/)!;
    // far below the smallest gap between TRaSH release-group tiers (and 3 orders under the -10000 penalties)
    expect(Number(m[1])).toBeLessThanOrEqual(50);
    expect(Number(m[2])).toBeGreaterThan(0);
  });
});
