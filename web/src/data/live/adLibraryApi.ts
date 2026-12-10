// Settings > Ads > Your ads over the BFF (server/src/ads/adroutes.ts). Its own chunk: loaded when Settings shows the library.
import { ADMIN_AD_UPLOADS, ADMIN_ADS } from '../../../../shared/ad-paths';
import type { AdJob, AdLibraryApi, AdLibraryState } from '../../../../shared/types';
import { uploadInParts } from '../adUpload';

type Call = <T>(path: string, init?: RequestInit & { query?: Record<string, unknown>; interactive?: boolean }) => Promise<T>;

/**
 * The ads library of a LiveSource, built from its own request method (session header, re-sign-in, restart retries). It is reached here
 * instead of through a LiveSource method so not a byte of it is on the app's first-load path (tests/unit/budget.test.ts has no room).
 */
export function adLibraryFor(source: object): AdLibraryApi | null {
  const call = (source as { call?: Call }).call;
  return typeof call === 'function' ? adLibraryApi(call.bind(source) as Call) : null;
}

export function adLibraryApi(call: Call): AdLibraryApi {
  const J = (m: string, body?: unknown) => ({ method: m, ...(body ? { body: JSON.stringify(body) } : {}), interactive: true });
  const enc = encodeURIComponent;
  const state = () => call<AdLibraryState>(ADMIN_ADS, { interactive: true });
  return {
    state,
    importFile: (file, name, onProgress, signal) => uploadInParts(file, name, {
      begin: (n, bytes) => call<AdJob>(ADMIN_AD_UPLOADS, J('POST', { name: n, bytes })),
      part: (job, offset, blob) => call<AdJob>(`${ADMIN_AD_UPLOADS}/${enc(job)}/chunk`, { method: 'POST', body: blob, headers: { 'content-type': 'application/octet-stream' }, query: { offset }, interactive: true, ...(signal ? { signal } : {}) }),
      done: (job) => call<AdJob>(`${ADMIN_AD_UPLOADS}/${enc(job)}/done`, J('POST', {})),
      where: async (job) => (await state()).jobs.find((j) => j.id === job)?.received,
      cancel: async (job) => void (await call(`${ADMIN_AD_UPLOADS}/${enc(job)}`, J('DELETE'))),
    }, onProgress, signal),
    rename: async (id, name) => void (await call(`${ADMIN_ADS}/${enc(id)}/rename`, J('POST', { name }))),
    remove: async (id) => void (await call(`${ADMIN_ADS}/${enc(id)}`, J('DELETE'))),
    dismiss: async (job) => void (await call(`${ADMIN_AD_UPLOADS}/${enc(job)}`, J('DELETE'))),
  };
}
