// Admin API of the break-detector audit trail (breaklog.ts). Admin only (the same adminSession as the janitor: guests 403, no session 401).
import { createReadStream } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { API } from '../../../shared/api';
import { PROFILES } from './breakdetect';
import { BreakLog, type BreakSummary, type Label, type SpanRecord } from './breaklog';
import { HttpError } from '../errors';

export interface BreakRouteDeps {
  adminSession: (req: FastifyRequest) => { userId: string; profile: { name: string } };
  /** feeds the detector is configured for (shown in the summary even before they have a span) */
  feeds: () => string[];
}

export function registerBreakRoutes(app: FastifyInstance, log: BreakLog, d: BreakRouteDeps): void {
  const feedOk = (f: string): boolean => Object.prototype.hasOwnProperty.call(PROFILES, f);
  app.get(API.adminBreaks, async (req): Promise<{ spans: SpanRecord[] }> => {
    d.adminSession(req);
    const q = req.query as { feed?: string; label?: string; limit?: string; before?: string };
    return { spans: log.list({ feed: q.feed, label: q.label, limit: q.limit ? Number(q.limit) : undefined, before: q.before ? Number(q.before) : undefined }) };
  });
  app.get(API.adminBreaksSummary, async (req): Promise<BreakSummary> => {
    d.adminSession(req);
    return log.summary(d.feeds());
  });
  app.get('/api/admin/breaks/:id/shot/:kind', async (req, reply) => {
    d.adminSession(req);
    const { id, kind } = req.params as { id: string; kind: string };
    const p = log.shotPath(id, kind);
    if (!p) throw new HttpError(404, 'No such picture');
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, max-age=3600').send(createReadStream(p));
  });
  app.post('/api/admin/breaks/:id/label', async (req) => {
    d.adminSession(req);
    const { id } = req.params as { id: string };
    const v = (req.body as { label?: unknown } | undefined)?.label;
    if (v !== 'good' && v !== 'fp' && v !== null) throw new HttpError(400, 'label must be "good", "fp" or null');
    const r = log.label(id, v as Label | null);
    if (!r) throw new HttpError(404, 'No such span');
    return { span: r.span, disabledNow: r.disabledNow, summary: log.summary(d.feeds()) };
  });
  app.post('/api/admin/breaks/feed/:feed', async (req) => {
    d.adminSession(req);
    const { feed } = req.params as { feed: string };
    const en = (req.body as { enabled?: unknown } | undefined)?.enabled;
    if (!feedOk(feed)) throw new HttpError(404, 'No such feed');
    if (typeof en !== 'boolean') throw new HttpError(400, 'enabled must be true or false');
    log.setEnabled(feed, en);
    return log.summary(d.feeds());
  });
}
