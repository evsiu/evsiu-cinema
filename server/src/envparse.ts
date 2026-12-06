// Env readers shared by the config-from-env functions: a number with a default, and the off / dry / on switches.

/** a finite number, else `d` (unset, empty, junk, or below `min`) */
export const envNumber = (v: string | undefined, d: number, min = -Infinity): number => {
  const n = v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n >= min ? n : d;
};

/** 'off', 'false' and '0' switch a feature off (case-insensitive) */
export const envOff = (v: string | undefined): boolean => {
  const s = (v ?? '').toLowerCase();
  return s === 'off' || s === 'false' || s === '0';
};

/** off / dry / on, with 'true' and '1' meaning on; anything else is `d` */
export const envMode = (v: string | undefined, d: 'off' | 'dry' | 'on'): 'off' | 'dry' | 'on' => {
  const s = (v ?? d).toLowerCase();
  return envOff(s) ? 'off' : s === 'dry' ? 'dry' : s === 'on' || s === 'true' || s === '1' ? 'on' : d;
};

/** "from=to,from2=to2" (WARM_PATH_MAP, ALTMOUNT_PATH_MAP) → prefix pairs; malformed entries are dropped */
export const envPathMap = (v: string | undefined): [string, string][] =>
  (v ?? '').split(',').map((p) => p.split('=').map((x) => x.trim()) as [string, string]).filter((p) => p.length === 2 && p[0] && p[1]);
