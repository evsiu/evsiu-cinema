// Minimal NZB reader for the blocklist prober: files with their segment message-ids, par2 recognised, nothing else.
import { validMessageId } from './nntp';

export interface NzbSegment {
  number: number;
  bytes: number;
  id: string;
}
export interface NzbFile {
  subject: string;
  /** the quoted file name from the subject, or the subject itself */
  name: string;
  par2: boolean;
  /** not par2 and not an obvious extra (nfo / sfv / txt / jpg …): what the verdict is about */
  main: boolean;
  bytes: number;
  segments: NzbSegment[];
}
export interface Nzb {
  files: NzbFile[];
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unxml = (s: string): string =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, d, h, n) => (d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : (ENT[String(n).toLowerCase()] ?? m)));

export const PAR2_RX = /\.par2\b|\.vol\d+[+-]\d+\.par2/i;
const EXTRA_RX = /\.(nfo|sfv|txt|jpe?g|png|gif|srr|srs|url|diz|md5|sha1|xml|nzb)$/i;
export const EXEC_RX = /\.(exe|scr|bat|cmd|com|msi|lnk|pif|vbs|js|jar|ps1)$/i;

export function fileNameFromSubject(subject: string): string {
  const q = /"([^"]+)"/.exec(subject);
  if (q) return q[1];
  const y = /^(?:\[[^\]]*\]\s*)*-?\s*(\S+\.\w{2,5})\s+\(?yEnc/i.exec(subject);
  return y ? y[1] : subject;
}

/** throws on anything that is not an NZB, or that carries a message-id that could break out of an NNTP command */
export function parseNzb(xml: string): Nzb {
  if (!/<nzb[\s>]/i.test(xml)) throw new Error('not an NZB');
  const files: NzbFile[] = [];
  const fileRx = /<file\b([^>]*)>([\s\S]*?)<\/file>/gi;
  let fm: RegExpExecArray | null;
  while ((fm = fileRx.exec(xml))) {
    const subject = unxml(/\bsubject="([^"]*)"/i.exec(fm[1])?.[1] ?? '');
    const segs: NzbSegment[] = [];
    const segRx = /<segment\b([^>]*)>([^<]*)<\/segment>/gi;
    let sm: RegExpExecArray | null;
    while ((sm = segRx.exec(fm[2]))) {
      const id = unxml(sm[2].trim()).replace(/^<|>$/g, '');
      if (!validMessageId(id)) throw new Error('NZB carries an invalid message-id');
      segs.push({ number: Number(/\bnumber="(\d+)"/i.exec(sm[1])?.[1] ?? segs.length + 1), bytes: Number(/\bbytes="(\d+)"/i.exec(sm[1])?.[1] ?? 0), id });
    }
    if (!segs.length) continue;
    segs.sort((a, b) => a.number - b.number);
    const name = fileNameFromSubject(subject);
    const par2 = PAR2_RX.test(name) || PAR2_RX.test(subject);
    files.push({ subject, name, par2, main: !par2 && !EXTRA_RX.test(name), bytes: segs.reduce((n, s) => n + s.bytes, 0), segments: segs });
  }
  if (!files.length) throw new Error('NZB has no files');
  return { files };
}
