// HTTP doors of your ads: the list and files every player reads (/api/ads, /api/ads/file/:id, /api/ads/thumb/:id) and the library
// managed from Settings (/api/admin/ads…, admin profiles only; /api/admin/* is also closed at the guest entrance).
import { createReadStream } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Readable } from 'node:stream';
import { API } from '../../../shared/api';
import { AD_THUMB, ADMIN_AD_UPLOADS, ADMIN_ADS } from '../../../shared/ad-paths';
import type { AdInfo } from '../../../shared/types';
import { HttpError } from '../errors';
import { adPath, parseRange } from './ads';
import { AdLibrary, LibError } from './library';

export function registerAdRoutes(app: FastifyInstance, lib: AdLibrary, o: { admin: (req: FastifyRequest) => void }): void {
  const fail = (e: unknown): never => {
    if (e instanceof LibError) {
      const err = new HttpError(e.status, e.message, undefined, e.status === 409 ? 'offset' : undefined) as HttpError & { extra?: unknown };
      throw Object.assign(err, { extra: e.extra });
    }
    throw e;
  };
  app.get(API.ads, async (): Promise<AdInfo[]> =>
    (await lib.list()).map((a) => ({ id: a.id, name: a.name, url: a.url, type: a.type, ...(a.durSec ? { durSec: a.durSec } : {}), ...(a.codecs ? { codecs: a.codecs } : {}) })));
  app.get<{ Params: { id: string } }>(API.adFile, async (req, reply) => {
    const ad = adPath(lib.dir, req.params.id);
    if (!ad) throw new HttpError(404, 'No such ad');
    const r = parseRange(typeof req.headers.range === 'string' ? req.headers.range : undefined, ad.bytes);
    reply.header('content-type', ad.type).header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=300');
    if (r === null) return reply.code(416).header('content-range', `bytes */${ad.bytes}`).send();
    if (r) return reply.code(206).header('content-range', `bytes ${r.start}-${r.end}/${ad.bytes}`).header('content-length', r.end - r.start + 1).send(createReadStream(ad.path, { start: r.start, end: r.end }));
    return reply.header('content-length', ad.bytes).send(createReadStream(ad.path));
  });
  app.get<{ Params: { id: string } }>(AD_THUMB, async (req, reply) => {
    if (!/^[0-9a-f]{12}$/.test(req.params.id)) throw new HttpError(404, 'No such ad');
    const f = await lib.thumb(req.params.id);
    if (!f) throw new HttpError(404, 'No picture');
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, max-age=86400').send(createReadStream(f));
  });

  app.get(ADMIN_ADS, async (req) => {
    o.admin(req);
    return { ads: await lib.list(), jobs: lib.listJobs(), canImport: lib.canImport };
  });
  app.post<{ Body: { name?: string; bytes?: number } }>(ADMIN_AD_UPLOADS, { bodyLimit: 4096 }, async (req) => {
    o.admin(req);
    try { return lib.begin(String(req.body?.name ?? ''), Number(req.body?.bytes)); } catch (e) { return fail(e); }
  });
  // the parts: raw bytes (no JSON, no multipart), read as a stream straight to disk
  app.register(async (a) => {
    a.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
    a.post<{ Params: { job: string }; Querystring: { offset?: string } }>(`${ADMIN_AD_UPLOADS}/:job/chunk`, async (req, reply) => {
      const body = req.body as Readable | undefined;
      try {
        o.admin(req);
        if (!body || typeof (body as Readable).pipe !== 'function') throw new LibError(415, 'Send the part as application/octet-stream');
        return await lib.chunk(req.params.job, Number(req.query.offset), body);
      } catch (e) {
        body?.resume?.();
        if (e instanceof LibError && e.status === 409) return reply.code(409).send({ error: e.message, code: 'offset', ...e.extra });
        return fail(e);
      }
    });
  });
  app.post<{ Params: { job: string } }>(`${ADMIN_AD_UPLOADS}/:job/done`, async (req, reply) => {
    o.admin(req);
    try { return lib.finish(req.params.job); } catch (e) {
      if (e instanceof LibError && e.status === 409) return reply.code(409).send({ error: e.message, code: 'offset', ...e.extra });
      return fail(e);
    }
  });
  app.delete<{ Params: { job: string } }>(`${ADMIN_AD_UPLOADS}/:job`, async (req) => {
    o.admin(req);
    lib.cancel(req.params.job);
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: { name?: string } }>(`${ADMIN_ADS}/:id/rename`, { bodyLimit: 4096 }, async (req) => {
    o.admin(req);
    try { return { id: lib.rename(req.params.id, String(req.body?.name ?? '')) }; } catch (e) { return fail(e); }
  });
  app.delete<{ Params: { id: string } }>(`${ADMIN_ADS}/:id`, async (req) => {
    o.admin(req);
    try { lib.remove(req.params.id); return { ok: true }; } catch (e) { return fail(e); }
  });
}
