// Output with secret redaction. Everything the CLI prints goes through redact(): any registered secret value
// (and anything that looks like an API key or a bearer token) is replaced before it reaches stdout.

const secrets = new Set<string>();

export function registerSecret(value: string | undefined | null): void {
  if (!value) return;
  if (value.length < 4) return; // too short to redact safely; such values are rejected by validation anyway
  secrets.add(value);
}

export function clearSecretsForTest(): void {
  secrets.clear();
}

export function redact(text: string): string {
  let out = text;
  // longest first so a secret that contains another is fully hidden
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) {
    if (out.includes(s)) out = out.split(s).join('‹redacted›');
  }
  out = out.replace(/(MediaBrowser [^\n]*Token=")[^"]+"/g, '$1‹redacted›"');
  out = out.replace(/(Bearer )[A-Za-z0-9._-]{12,}/g, '$1‹redacted›');
  out = out.replace(/([?&](?:api_?key|apikey|token)=)[^&\s]+/gi, '$1‹redacted›');
  return out;
}

export interface Sink {
  write(line: string): void;
}

let sink: Sink = { write: (l) => process.stdout.write(l + '\n') };

export function setSink(s: Sink): void {
  sink = s;
}

export function out(line = ''): void {
  sink.write(redact(line));
}

export function warn(line: string): void {
  sink.write(redact(`  ! ${line}`));
}
