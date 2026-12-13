// Settings > Can't get: titles that were looked for and had no usable copy, why, and what would fill the most of them
// (server/src/catalog/gaps.ts). Three quiet tiles (by cause), one sentence of advice, then the titles as plain Settings rows:
// a person's tries first, a handful shown, the rest one press away. One cheap GET when Settings opens; the server answers from memory.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CantGet, CantGetEntry, CinemaSource } from '../../../shared/types';
import { Focusable, FocusSection } from '../nav/spatial';

const fmt = (n: number) => n.toLocaleString('en-US');
const SHOWN = 8;

/** the title page of a film or show (an episode has no page of its own here) */
export function entryPath(e: CantGetEntry): string | null {
  if (!e.tmdbId || e.kind === 'episode') return null;
  return e.kind === 'movie' ? `/title/movie/${encodeURIComponent(`tmdb-movie-${e.tmdbId}`)}` : `/title/show/${encodeURIComponent(`tmdb-tv-${e.tmdbId}`)}`;
}

/** the short reason on the right of a row */
export function statusText(e: CantGetEntry): string {
  switch (e.status) {
    case 'indexer':
      return (e.elsewhere?.complete ?? 0) > 0 ? 'Not listed · posted elsewhere' : 'Not listed';
    case 'provider':
      return 'Taken down';
    case 'lq-only':
      return 'Poor copies only';
    case 'available':
      return 'Available now';
    default:
      return 'Checking';
  }
}

/** what the last check saw, in plain words (read out with the row; the row itself stays one line) */
export function hintText(e: CantGetEntry): string {
  if (e.status === 'available') return 'A good copy turned up';
  if (e.status === 'indexer') {
    if (!e.elsewhere) return e.origin === 'tried' ? 'You tried this one' : 'Found while sampling';
    return e.elsewhere.complete > 0 ? 'Posted to Usenet, but our indexers don’t list it' : 'No public post found either';
  }
  if (e.status === 'provider') return 'Every good copy is gone from our provider';
  if (e.status === 'lq-only') return 'Only groups known for poor quality have it';
  return e.origin === 'tried' ? 'You tried this one' : 'Found while sampling';
}

function Tile({ k, big, label, sub }: { k: string; big: string; label: string; sub: string }) {
  return (
    <Focusable focusKey={`CANTGET-${k}`} className="stat-tile" testId={`cantget-${k}`} label={`${label}: ${big}. ${sub}`}>
      <span className="stat-big">{big}</span>
      <span className="stat-label">{label}</span>
      <span className="stat-sub">{sub}</span>
    </Focusable>
  );
}

export function CantGetSection({ source }: { source: CinemaSource }) {
  const [g, setG] = useState<CantGet | null | undefined>(undefined);
  const [all, setAll] = useState(false);
  const nav = useNavigate();
  useEffect(() => {
    let live = true;
    if (!source.getCantGet) {
      setG(null);
      return;
    }
    source.getCantGet().then((v) => live && setG(v), () => live && setG(null));
    return () => {
      live = false;
    };
  }, [source]);
  if (!g) return null;
  const c = g.counts;
  if (!g.entries.length && !c.indexer && !c.provider && !c.lqOnly) return null;
  const rows = all ? g.entries : g.entries.slice(0, SHOWN);
  return (
    <section className="settings-section stats-section cantget-section" id="cant-get" data-testid="cant-get">
      <h2 className="row-title">Can’t get</h2>
      <FocusSection focusKey="SETTINGS-cantget-tiles" className="stat-tiles" row>
        <Tile k="indexer" big={fmt(c.indexer)} label="Not listed" sub="No indexer of ours has it" />
        <Tile k="provider" big={fmt(c.provider)} label="Taken down" sub="Gone from our provider" />
        <Tile k="lq" big={fmt(c.lqOnly)} label="Poor copies only" sub="Skipped on purpose" />
        {c.availableNow > 0 && <Tile k="now" big={fmt(c.availableNow)} label="Available now" sub="Found on a re-check" />}
      </FocusSection>
      <p className="stat-note" data-testid="cantget-advice">{g.recommendation.text}</p>
      <FocusSection focusKey="SETTINGS-cantget-list" className="settings-list cantget-list">
        {rows.map((e) => (
          <Focusable key={e.key} className={`setting cantget-row is-${e.status}`} focusKey={`CANTGET-${e.key}`} testId="cantget-row" onEnter={entryPath(e) ? () => nav(entryPath(e)!) : undefined} label={`${e.title}${e.year ? ` (${e.year})` : ''}: ${statusText(e)}. ${hintText(e)}`}>
            <span className="setting-label">
              <span>
                {e.title}
                {e.year && e.kind !== 'episode' ? <small className="cantget-year"> {e.year}</small> : null}
              </span>
            </span>
            <span className="setting-val">{statusText(e)}</span>
          </Focusable>
        ))}
        {g.entries.length > SHOWN && (
          <Focusable className="setting" focusKey="CANTGET-more" testId="cantget-more" onEnter={() => setAll((v) => !v)} label={all ? 'Show fewer' : `Show all ${g.entries.length}`}>
            <span>{all ? 'Show fewer' : `Show all ${fmt(g.entries.length)}`}</span>
          </Focusable>
        )}
      </FocusSection>
      {g.sources && (
        <p className="stat-note" data-testid="cantget-sources">
          Checked against {g.sources.indexers.join(', ') || 'no indexer'}
          {g.sources.providers.length ? ` and ${g.sources.providers.map(providerName).join(', ')}` : ''}. Re-checked by itself, and whenever one is added or changed.
        </p>
      )}
    </section>
  );
}

/** news.newshosting.com → Newshosting */
export function providerName(host: string): string {
  const parts = host.toLowerCase().split('.').filter((p) => !/^(news|nntp|ssl|secure|eu|us|www|reader|\d+)$/.test(p));
  const name = parts.length > 1 ? parts[parts.length - 2]! : parts[0] ?? host;
  return name.charAt(0).toUpperCase() + name.slice(1);
}
