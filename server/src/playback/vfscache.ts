// How much of a file rclone's VFS cache (the NVMe tier) already holds, contiguously from a byte offset.
//
// rclone (--vfs-cache-mode full) keeps each cached file as a sparse file under <cache-dir>/vfs/<remote>/<path> and its
// metadata as JSON under <cache-dir>/vfsMeta/<remote>/<path>; the metadata's "Rs" lists the byte ranges present
// ([{ "Pos": 0, "Size": 33554432 }, …]; rclone lib/ranges, vfs/vfscache/item.go itemInfo). If the start of a file is
// already there (it was played or pre-warmed before), the smart-start planner can use the model's ingest prior at once
// instead of waiting ~0.6 s for the first ingest measurement — the NVMe-warm start becomes like the RAM-warm one.
//
// Config: RCLONE_VFS_META_DIR=/rclone-cache/vfsMeta/nzbdav (the vfsMeta directory of the remote, mounted read-only
// into the container) and the mount root it mirrors, RCLONE_MOUNT_ROOT=/mnt/remote. Unverified against a real rclone
// cache in this build (format read from the rclone source); any read or parse problem simply returns 0.
import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

export interface VfsCacheConfig {
  metaDir?: string;
  mountRoot?: string;
}

export function vfsCacheConfigFromEnv(env: NodeJS.ProcessEnv = process.env): VfsCacheConfig {
  return { metaDir: env.RCLONE_VFS_META_DIR || undefined, mountRoot: env.RCLONE_MOUNT_ROOT || (env.WARM_ROOTS ?? '/mnt/remote').split(',')[0] };
}

interface Range {
  Pos: number;
  Size: number;
}

/** bytes present contiguously from `from` (pure; exported for tests) */
export function contiguousFrom(ranges: Range[], from: number): number {
  const rs = [...ranges].filter((r) => r.Size > 0).sort((a, b) => a.Pos - b.Pos);
  let end = from;
  for (const r of rs) {
    if (r.Pos > end) break;
    end = Math.max(end, r.Pos + r.Size);
  }
  return Math.max(0, end - from);
}

export async function vfsCachedBytes(cfg: VfsCacheConfig, path: string, from = 0): Promise<number> {
  if (!cfg.metaDir || !cfg.mountRoot || !path.startsWith(cfg.mountRoot)) return 0;
  const rel = relative(cfg.mountRoot, path);
  if (!rel || rel.startsWith('..')) return 0;
  try {
    const meta = JSON.parse(await readFile(join(cfg.metaDir, rel), 'utf8')) as { Rs?: Range[] | null; Dirty?: boolean };
    return Array.isArray(meta.Rs) ? contiguousFrom(meta.Rs, from) : 0;
  } catch {
    return 0;
  }
}
