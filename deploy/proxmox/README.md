# Proxmox: host tuning and the media LXC

Two scripts, both idempotent (re-running changes only what differs) and both with `--dry-run`:

| Script | Where | Does |
|---|---|---|
| `host-tuning.sh` | Proxmox host | ZFS ARC cap 4 GiB · zram 8 GiB lz4 · swappiness 10 / page-cluster 0 · KSM · i915 `enable_guc=3` + firmware check · `intel-gpu-tools`, `vainfo` · `evsiu-hoststats` (host memory signals for the app) |
| `create-lxc.sh` | Proxmox host | CT 120 "media" (Debian 13, unprivileged, nesting/fuse/keyctl), 56 GiB limit + 52 GiB `memory.high` + 4 GiB swap, mounts, `/dev/dri/renderD128` + `/dev/net/tun`, 568 idmap, hookscript, Docker inside (`lxc-bootstrap.sh`) |
| `media-ct-hook.sh` | installed to `local:snippets/evsiu-media-hook.sh` | pre-start: waits for the TrueNAS VM's NFS and mounts it on the host |
| `ai-vm-hook.sh` | for the future AI VM: `qm set <id> --hookscript local:snippets/evsiu-ai-vm-hook.sh` (copy it to `/var/lib/vz/snippets/` first) | pre-start: CT memory.high 52→34, max 56→38; post-stop: back |
| `lxc-bootstrap.sh` | inside the CT (pushed by `create-lxc.sh`) | Docker CE + compose plugin, `daemon.json` (local log driver, live-restore), apps user, directories, `/mnt/remote` shared |

Steps (no clicking needed): RUNBOOK.md phases 1–3. Reasons: deploy/MEMORY.md (why an LXC, the RAM table) and below.

## Layout

```
Proxmox host                                   media CT 120 (unprivileged)
/mnt/evsiu/cache   XFS on zvol nvme-pool/evsiu-cache ──► /srv/cache     rclone VFS cache, head files, Jellyfin cache
                   (sparse 320G, primarycache=metadata)
nvme-pool:subvol-120-disk-1 (ZFS) ─────────────────────► /srv/appdata   configs + SQLite of every app (vzdump: yes)
/mnt/evsiu/media   NFS 192.168.12.90:/mnt/tank/media ──► /mnt/media     libraries (symlinks), torrents, kept files
/mnt/evsiu/backups NFS …:/mnt/tank/backups ────────────► /mnt/backups   the BFF's nightly ledger backups
/dev/dri/renderD128 (gid = CT render group) ───────────► /dev/dri/renderD128
/dev/net/tun ──────────────────────────────────────────► /dev/net/tun   Gluetun
                                                        /mnt/remote     rclone FUSE mount (made inside the CT)
```

## Choices and why

| Choice | Why |
|---|---|
| **Unprivileged LXC, not a VM** | RAM is a cgroup limit, page cache is the host's (reclaimable); the iGPU is shared by device mapping, not passed through (MEMORY.md) |
| `nesting=1,keyctl=1` | Docker inside an unprivileged CT |
| `fuse=1` | rclone's FUSE mount of NzbDav's WebDAV |
| Proxmox **device passthrough** (`dev0: /dev/dri/renderD128,gid=<render>,mode=0660`) | Proxmox ≥ 8.2 maps the device into the user namespace with the container-side gid (Proxmox forum: iGPU into unprivileged LXC; Jellyfin docs: "Device Passthrough … with the correct GID"). `create-lxc.sh` reads the CT's `render` gid and prints it for `.env` (`RENDER_GID`) |
| **idmap 568 → 568** | NFS files from TrueNAS are owned by `apps` (568). In a default unprivileged CT, CT uid 568 is host 100568 and the files would look like `nobody`. Mapping just 568 1:1 (and `root:568:1` in `/etc/subuid`/`subgid`) keeps everything else shifted |
| NFS mounted on the **host**, bind-mounted into the CT | an unprivileged CT cannot mount NFS. The TrueNAS VM runs on this host, so fstab can't mount it at boot: entries are `noauto` and the CT's **pre-start hook** mounts them once TrueNAS answers (and refuses to start the CT without the library) |
| NFS options `vers=4.2,hard,nconnect=4,rsize/wsize=1M,noatime` | throughput for 4K remux reads/writes; `hard` = no silent I/O errors on a TrueNAS reboot |
| Cache on an **XFS zvol** with `primarycache=metadata` | files on a ZFS dataset are cached in **ARC** (capped at 4 GiB on the host), not in the CT's page cache — the elastic head store would be capped at 4 GiB. A zvol with XFS goes through the normal page cache (charged to the CT, reclaimable), and `primarycache=metadata` stops ARC from caching the same blocks a second time |
| `volblocksize=64K`, sparse, `fstrim.timer` | large sequential files; space returns to the pool when rclone evicts |
| Appdata on a ZFS subvol on **nvme-pool** (mirror) | SQLite databases want redundancy and snapshots; included in `vzdump` backups. Note: one INNOGRIT drive has stable media errors — the mirror tolerates one failure; replace it when convenient |
| `memory.high` 52 / `memory.max` 56 GiB, swap 4 GiB | reclaim (and throttle) before OOM; swap lands in the host's zram |
| `startup order=2,up=30`, TrueNAS `order=1,up=120` | TrueNAS first; the hook waits for NFS anyway |
| Docker `daemon.json`: `local` log driver 10 MB × 5, `live-restore` | log rotation by default for every container; restarting dockerd does not stop the stack |
| `/mnt/remote` made `rshared` by `evsiu-remote-shared.service` | rclone's mount (in its container) must propagate to the CT and into every `rslave` consumer |

## TrueNAS VM RAM change (note)
Today the TrueNAS VM has 15 GiB and no swap, with ~2.3 GiB free (Immich, Nextcloud, NPM, Vaultwarden … all inside).
Round 7 gives it **20 GiB, fixed** (its RAM is pinned anyway by the ASM1164 passthrough): `qm set 100 --memory 20480
--balloon 0` while it is stopped (RUNBOOK phase 2). Its ARC sizes itself inside those 20 GiB; nothing it does can take
RAM from the media CT, and the reverse.

## Fallback: the VM variant
If Docker-in-LXC breaks after an upgrade: a Debian 13 VM, 24–32 GiB, `balloon: 0`, the iGPU via `hostpci0:
0000:00:02.0` (the host then has no local console) or SR-IOV (`i915-sriov-dkms`, out of tree), NFS mounted inside the
VM, the same `deploy/compose.yml` and `.env`. You lose the elastic page cache (MEMORY.md).
