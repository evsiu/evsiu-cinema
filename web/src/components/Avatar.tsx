// A profile's picture: an uploaded image (Jellyfin user image, cropped to the squircle) or one of the 28 built-in
// art-glass tiles (shared/avatars.ts), in the night or day palette to match the app.
import { memo, useMemo } from 'react';
import { avatarSvg, defaultAvatarFor } from '../../../shared/avatars';
import type { Profile } from '../../../shared/types';
import { useApp } from '../app/context';

/** data: URLs per tile + palette: an <img> is rasterised once and cached by the browser, an inline SVG is repainted
 * with its container (the glass sidebar / top bar repaint on every scroll) */
const urls = new Map<string, string>();
export function avatarUrl(id: string, theme: 'night' | 'day'): string {
  const k = `${id}:${theme}`;
  let u = urls.get(k);
  if (!u) {
    u = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(avatarSvg(id, { theme, uid: 'a' }))}`;
    urls.set(k, u);
  }
  return u;
}

export function useAvatarTheme(): 'night' | 'day' {
  const { settings } = useApp();
  if (settings.theme === 'day') return 'day';
  if (settings.theme === 'system' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: light)').matches) return 'day';
  return 'night';
}

export const AvatarTile = memo(function AvatarTile({ id, theme, className = '', label }: { id: string; theme: 'night' | 'day'; className?: string; label?: string }) {
  const src = useMemo(() => avatarUrl(id, theme), [id, theme]);
  return <img className={`avatar-tile ${className}`} src={src} alt={label ?? ''} draggable={false} decoding="async" />;
});

export function ProfileAvatar({ p, className = '' }: { p: Pick<Profile, 'name' | 'avatar' | 'image'>; className?: string }) {
  const theme = useAvatarTheme();
  if (p.image?.kind === 'url') return <img className={`avatar-tile avatar-img ${className}`} src={p.image.url} alt="" draggable={false} />;
  return <AvatarTile id={p.avatar ?? defaultAvatarFor(p.name)} theme={theme} className={className} />;
}
