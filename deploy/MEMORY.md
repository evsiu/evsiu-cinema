# Memory on the 96 GB host: elastic, but nothing else gets shut down

Edison's rule: *"if it's fast we can momentarily take it all, but we don't want other things to shut down."* This page is
the host/LXC half of that (ROUND7 §A host recipe). The BFF's adaptive warm budget (PSI + MemAvailable controller) is the
app half and lives in the app's own docs; the env names it reads are listed at the end.

## The three kinds of memory, and why only one of them may be elastic

| Kind | Examples here | Can the kernel take it back under pressure? |
|---|---|---|
| **Pinned guest RAM** (VFIO passthrough) | TrueNAS VM (ASM1164 SATA controller), future AI VM (RTX 3090) | **No.** A VM with PCI passthrough must have all of its RAM mapped for DMA; ballooning does not work (Proxmox forum, leesteken — ROUND7 §A). Fixed size, gone from the host while the VM runs. |
| **Anonymous / shmem** (process heaps, **tmpfs**, `/dev/shm`) | Jellyfin, NzbDav, the *arr .NET heaps, the old 24–26 GB `/heads` tmpfs | Only by swapping it out. Without enough swap the cgroup is OOM-killed. |
| **Page cache** (file data the kernel keeps after a read) | head/tail files on the NVMe cache volume, rclone's VFS cache files, library files Jellyfin just read | **Yes, instantly and automatically**, oldest first, under host-wide or cgroup pressure. Nothing is killed. |

**Measured in this sandbox** (`/tmp` experiment, kernel 6.18, cgroup v1 memory controller with a 256 MiB limit — the
LXC uses cgroup v2 `memory.high`/`memory.max`, same reclaim code):

| Test inside the 256 MiB cgroup | Result |
|---|---|
| read a 1 GiB file three times (3 GiB of page cache) | finished normally; usage peaked at **255 MiB**, 11 507 limit hits = reclaims, **0 OOM kills**, PSI some avg10 0.00 → 0.18 |
| allocate 512 MiB of anonymous memory (`bytearray`) | **SIGKILL by the OOM killer** |
| write 512 MiB into a tmpfs | **SIGKILL by the OOM killer** at 255 MiB written |

That is the whole argument for round 7's design: **cache only in page cache, never in anonymous memory or tmpfs.**
The old plan (24 GB tmpfs head store + 2 GB transcode tmpfs inside a 40 GB VM) would have pinned 26 GB the same way a
passthrough VM does. Now:

- **Head store v2 = page-cache-first**: head/tail files live on the NVMe cache volume (`/srv/cache/heads`, 200 GB disk
  budget) and are warmed into the page cache by reading them; the kernel drops them when anything else needs the RAM.
- **Pinned tier: 2 GB tmpfs** (`/heads-pinned`, `HEADSTORE_PINNED_GB=2`): only the title playing now and the very next one.
- **Jellyfin `/transcode` stays a 2 GB tmpfs** (segments are written once and deleted after 720 s; disk would be slower and
  wear the NVMe). It counts toward Jellyfin's own 8 GB container limit, so a runaway transcode kills a transcode, not the box.

## Why an unprivileged LXC and not a media VM

| | Media VM (round 5 plan) | **Unprivileged LXC (round 7)** |
|---|---|---|
| RAM | 40 GB reserved (pinned if the iGPU is passed through) | a **cgroup limit**: unused RAM stays the host's |
| Page cache | inside the guest, invisible to the host | **the host's own page cache**, reclaimable host-wide |
| iGPU | whole-device passthrough (host loses its console) or out-of-tree SR-IOV | `/dev/dri/renderD128` **device-mapped**, shared, near-zero overhead (JellyWatch 2026 guide; Proxmox forum) |
| Boot / overhead | second kernel, ~1 GB | none |
| Isolation | stronger | user-namespaced; fine for a home media stack. Docker-in-LXC needs `nesting=1` (and `keyctl=1`) |

The VM stays the fallback: if a future kernel or Docker release breaks Docker-in-LXC, the same `deploy/compose.yml` runs
unchanged in a Debian VM with `hostpci0` (iGPU) and a 24–32 GB **non-ballooned** allocation.

## The budget (96 GiB)

| Consumer | AI VM **off** | AI VM **on** | Notes |
|---|---:|---:|---|
| Proxmox host: kernel, pve daemons, slab | ~2 | ~2 | |
| Host ZFS ARC (`zfs_arc_max`) | ≤ 4 | ≤ 4 | rpool (SN850X) + nvme-pool metadata. The cache zvol is `primarycache=metadata`, so its data is cached once (page cache), not twice |
| zram swap (lz4) | 0 … ~3 | 0 … ~3 | 8 GiB of swap space; costs RAM only when used (~3:1 compression) |
| **TrueNAS VM** (pinned) | **20** | **20** | was 15 GiB with no swap; Immich/Nextcloud/NPM/ARC all live inside it and can never take the LXC's RAM, nor the reverse |
| **AI VM** (pinned, RTX 3090) | 0 | **24** | stopped by default / on demand |
| **media LXC `memory.max`** | **56** | **38** | `ai-vm-hook.sh` lowers it *before* the AI VM pins its RAM, restores it after |
| media LXC `memory.high` | 52 | 34 | above this the kernel reclaims the LXC's page cache and throttles; OOM only at max |
| ↳ containers' anonymous use, typical | 6–10 | 6–10 | Jellyfin 1–2 (+2 transcode tmpfs), NzbDav 0.5–1, *arr ×5 ~1.5, rclone buffers ≤0.5, Seerr/Maintainerr/Bazarr/… ~1.5 |
| ↳ subtitles made from the sound (in the app's container) | 0 … ~0.6 | 0 … ~0.6 | only while somebody reads them; the listener stops 3 minutes after the last ask and does not start with less than 1.5 GB free |
| ↳ **elastic page cache** (heads, VFS cache, library reads) | up to **~42** | up to **~24** | grows into idle RAM, shrinks under pressure |
| **Free floor** (never planned for) | **≥ 14** | **≥ 8** | 96 − 6 − 20 − 56 = 14; 96 − 6 − 20 − 24 − 38 = 8 |

Container limits (`mem_limit`) are ceilings for runaway processes; they deliberately add up to more than the LXC limit,
because the LXC's `memory.high` is the real governor. Reservations add up to ~5.5 GB. One exception matters:
**page cache is charged to the container that first reads the file**, so `evsiu-cinema` (which warms the heads) has a
48 GB `mem_limit` — a 1 GB limit there would silently cap the warm cache at 1 GB.

### What happens in each pressure scenario

| Event | Where the memory comes from | Who notices | Result |
|---|---|---|---|
| Immich ML burst (+6 GB), Nextcloud preview burst, TrueNAS ARC growth | **inside the TrueNAS VM's fixed 20 GB** (its ARC shrinks) | nobody outside TrueNAS | the LXC and host are unaffected — they cannot be, the VM's RAM is pinned. (The old note "TrueNAS ARC growth eats the host" does not apply to a passthrough VM.) |
| AI VM start (24 GB pinned) | `ai-vm-hook.sh` pre-start: `memory.high` 52→34 GB (kernel reclaims page cache, ~seconds), then `memory.max` 56→38, then QEMU allocates | the BFF sees PSI and its cgroup's `memory.high` drop and shrinks its warm budget (prefetch stops above PSI 5 %) | AI VM starts; nothing in the LXC is killed as long as anonymous use < 34 GB (typical 6–10) |
| AI VM start **without** the hook | QEMU's allocation forces host-wide reclaim of the LXC's page cache | same | still works (page cache is reclaimable) but slower and with a PSI spike; install the hook |
| 3 simultaneous transcodes + library scan | Jellyfin's anonymous memory + `/transcode` tmpfs, inside its 8 GB limit | Jellyfin cgroup | worst case one ffmpeg is OOM-killed inside Jellyfin's cgroup; the rest of the stack is untouched |
| Every warm feature at once (heads + VFS read-ahead) | page cache | LXC `memory.high` | reclaim, no kills (the experiment above) |
| Something leaks anonymous memory in the LXC | grows to `memory.high` → throttled + reclaims cache, then zram (LXC swap 4 GB), then OOM at `memory.max` | the leaking container's own `mem_limit` usually fires first | only the leaking container restarts (`restart: unless-stopped`) |

## Host recipe (`deploy/proxmox/host-tuning.sh`, idempotent, `--dry-run`)

| Setting | Value | Why |
|---|---|---|
| `zfs_arc_max` / `zfs_arc_min` | 4 GiB / 1 GiB (`/etc/modprobe.d/zfs.conf`, live + initramfs) | fact: OpenZFS defaults to 50 % of RAM; the PVE ≥ 8.1 installer writes 10 % (max 16 GiB) ≈ 9.6 GiB here (Proxmox admin guide, "Limit ZFS Memory Usage"). Judgment: 4 GiB is enough for rpool + nvme-pool metadata; the guests cache their own data |
| zram | 8 GiB, lz4, priority 100 (`zram-tools`) | a safety net for spikes; lz4 is the fastest common algorithm for swap |
| `vm.swappiness` | 10 | prefer dropping page cache over swapping anonymous pages |
| `vm.page-cluster` | 0 | zram has no seek cost; read one page, not 8 |
| KSM | `ksmtuned` enabled | merges identical pages of unpinned guests; cannot touch the pinned TrueNAS/AI VM RAM (honest: small win here) |
| LXC `memory` / `swap` | 56 GiB / 4 GiB | the limit (cgroup `memory.max`) and its swap allowance (into zram) |
| LXC `lxc.cgroup2.memory.high` | 52 GiB | reclaim + throttle before the hard limit, so the kernel shrinks cache instead of killing |
| `evsiu-hoststats` | `/proc/meminfo`, `/proc/pressure/memory`, ARC size → `/mnt/evsiu/cache/host/` every 2 s | inside the LXC, `/proc/meminfo` is lxcfs's view of the CT; the BFF also needs the **host's** MemAvailable for the 12 GB floor |
| AI VM hookscript | `ai-vm-hook.sh` (pre-start / post-stop) | shrinks the CT before 24 GB get pinned; gives it back after |

Verification (after `host-tuning.sh` and a reboot):

```sh
awk '$1=="c_max"||$1=="size"{printf "%s %.1f GiB\n",$1,$3/2^30}' /proc/spl/kstat/zfs/arcstats   # c_max 4.0
zramctl; swapon --show                                     # /dev/zram0 8G lz4, prio 100
sysctl vm.swappiness vm.page-cluster                       # 10, 0
cat /sys/fs/cgroup/lxc/120/memory.max /sys/fs/cgroup/lxc/120/memory.high   # 60129542144 55834574848
cat /sys/fs/cgroup/lxc/120/memory.pressure                 # some avg10 should idle at 0.00
cat /mnt/evsiu/cache/host/meminfo | head -3                # updated every 2 s
```

## What the BFF reads (contract with the app's round-7 memory controller)

`deploy/compose.yml` gives the `evsiu-cinema` container these, read-only:

| Env | Path in the container | Content |
|---|---|---|
| `MEM_MEMINFO` | `/host/meminfo` | the LXC's lxcfs `/proc/meminfo` (MemTotal = the CT limit) |
| `MEM_HOST_MEMINFO` | `/host-stats/meminfo` | the whole host's `/proc/meminfo` (from `evsiu-hoststats`) — the 12 GB floor is host-wide |
| `MEM_CGROUP_DIR`, `MEM_PSI` | `/host-cgroup`, `/host-cgroup/memory.pressure` | the LXC's cgroup v2 directory: `memory.current`, `memory.high`, `memory.max`, PSI |
| `MEM_FLOOR_GB` | – | 12 |
| `HEADSTORE_DIR` / `HEADSTORE_GB` | `/heads` (NVMe) / 200 | page-cache-first head files |
| `HEADSTORE_PINNED_DIR` / `HEADSTORE_PINNED_GB` | `/heads-pinned` (tmpfs) / 2 | the pinned tier |

These names are this bundle's proposal; if the BFF's implementation settles on different names, change them in
`compose.yml` only (nothing else reads them).
