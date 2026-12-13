// NZB repair in front of AltMount's SABnzbd API (server/src/pipeline/sab-proxy.ts): every arr grab, not only the app's own.
import { describe, expect, it } from 'vitest';
import { forwardSab, sabProxyConfigFromEnv } from '../../server/src/pipeline/sab-proxy';
import { parseNzb } from '../../server/src/usenet/nzb';
import { buildNzb } from './nntp-fakes';

const cfg = { enabled: true, altmountUrl: 'http://altmount:8080', timeoutMs: 5000 };
const kaka = buildNzb('t', [{ name: 'The.Terror.1963.1080p.BluRay.x264-KaKa.part01.rar', segments: 3 }, ...Array.from({ length: 5 }, (_, i) => ({ name: `kaka-theterror1080p.r0${i}`, segments: 3 }))]).xml;
const plain = buildNzb('p', [{ name: 'Film.2024.2160p.WEB-DL.mkv', segments: 3 }]).xml;

function fakeAltmount() {
  const calls: { url: string; method: string; nzb?: string; fields: Record<string, string> }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const c: (typeof calls)[number] = { url, method: init.method ?? 'GET', fields: {} };
    if (init.body instanceof FormData) {
      for (const [k, v] of init.body as unknown as Iterable<[string, FormDataEntryValue]>) {
        if (typeof v === 'string') c.fields[k] = v;
        else c.nzb = await v.text();
      }
    } else if (init.body) {
      const ct = (init.headers as Record<string, string>)['content-type'] ?? '';
      const f = await new Request('http://x/', { method: 'POST', headers: { 'content-type': ct }, body: init.body }).formData();
      for (const [k, v] of f as unknown as Iterable<[string, FormDataEntryValue]>) {
        if (typeof v === 'string') c.fields[k] = v;
        else c.nzb = await v.text();
      }
    }
    calls.push(c);
    return new Response(JSON.stringify({ status: true, nzo_ids: ['SABnzbd_nzo_1'] }), { headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
async function upload(xml: string) {
  const f = new FormData();
  f.append('name', new Blob([xml], { type: 'application/x-nzb' }), 'The.Terror.1963.nzb');
  f.append('nzbname', 'The.Terror.1963');
  const r = new Request('http://x/', { method: 'POST', body: f });
  return { contentType: r.headers.get('content-type')!, body: Buffer.from(await r.arrayBuffer()) };
}

describe('SAB repair proxy', () => {
  it('passes every other call through unchanged, AltMount key and all', async () => {
    const a = fakeAltmount();
    const r = await forwardSab(cfg, a.fetchImpl, { method: 'GET', query: 'mode=queue&output=json&apikey=K' });
    expect(r.status).toBe(200);
    expect(a.calls[0]!.url).toBe('http://altmount:8080/sabnzbd/api?mode=queue&output=json&apikey=K');
  });
  it('an uploaded NZB with a misnamed first RAR volume reaches AltMount renamed; the other fields stay', async () => {
    const a = fakeAltmount();
    const u = await upload(kaka);
    const r = await forwardSab(cfg, a.fetchImpl, { method: 'POST', query: 'mode=addfile&cat=movies&apikey=K', ...u });
    expect(r.renamed).toEqual(['The.Terror.1963.1080p.BluRay.x264-KaKa.part01.rar -> kaka-theterror1080p.rar']);
    const names = parseNzb(a.calls[0]!.nzb!).files.map((f) => f.name);
    expect(names[0]).toBe('kaka-theterror1080p.rar');
    expect(a.calls[0]!.fields.nzbname).toBe('The.Terror.1963');
    expect(a.calls[0]!.url).toContain('mode=addfile&cat=movies&apikey=K');
  });
  it('an NZB that needs nothing goes through byte for byte', async () => {
    const a = fakeAltmount();
    const u = await upload(plain);
    const r = await forwardSab(cfg, a.fetchImpl, { method: 'POST', query: 'mode=addfile&apikey=K', ...u });
    expect(r.renamed).toBeUndefined();
    expect(a.calls[0]!.nzb).toBe(plain);
  });
  it('is on when AltMount is configured; SAB_REPAIR_PROXY=off turns it off', () => {
    expect(sabProxyConfigFromEnv({ ALTMOUNT_URL: 'http://altmount:8080/' }).enabled).toBe(true);
    expect(sabProxyConfigFromEnv({ ALTMOUNT_URL: 'http://altmount:8080', SAB_REPAIR_PROXY: 'off' }).enabled).toBe(false);
    expect(sabProxyConfigFromEnv({}).enabled).toBe(false);
  });
});
