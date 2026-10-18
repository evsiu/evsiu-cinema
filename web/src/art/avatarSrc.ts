// Round 11: where an avatar's WebP comes from — avatars/fluent/<file> next to the app (main build: public dir; Tizen:
// emitted into the package), or a data URL in the single-file demo. See web/vite.config.ts avatarArt().
import inline from 'virtual:evsiu-avatar-art';

export function avatarSrc(file: string): string {
  return inline?.[file] ?? `${import.meta.env.BASE_URL}avatars/fluent/${file}`;
}
