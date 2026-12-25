# Host your own evsiu Media

Your own copy, on your own computer. About 30 minutes from nothing, most of it waiting.

**Start to finish, in short:**

1. Pick the computer that will be the server: Linux, a NAS, or a Windows PC ([1](#1-a-computer-that-stays-on)).
2. Make three accounts: a **Usenet provider** (Newshosting), a **Usenet indexer** (NZBgeek) and **TMDB** (free).
   Each one below says exactly where to click and which value you'll need ([2–4](#2-a-usenet-provider-paid-monthly)).
3. Run **one command**. It asks for each value in turn, says where to find it, checks it, and sets everything up
   ([Install](#2-install)).
4. Open the app. Every row in **Settings › Setup** is green. Done.

Keep this page open while the installer runs: it asks for things in the same order as below.

## 1. What you need

### Required

Every item here is needed, or the install doesn't work (or the app looks bare).

#### 1. A computer that stays on
- What: the server that runs everything. Linux (Ubuntu, Debian, Fedora), a NAS (TrueNAS SCALE, Unraid), or a
  Windows 10 or 11 PC. A Linux mini PC or a NAS suits it best: a Windows PC has to stay awake and signed in. Not a Mac.
  Intel or AMD (x86-64). 8 GB memory (16 GB is comfortable), 4 cores, about 100 GB free disk, a wired connection and
  100 Mbps or faster internet.
- Get it ready: nothing, on Ubuntu, Debian, Fedora and Windows. The installer adds **Docker** and **git** if they're
  missing (it asks first). On a NAS, turn on Docker in its app screen. On a VM or LXC, turn on **FUSE** for it.
  Docker from the Snap store and Docker Desktop don't work for this; the installer says so if it finds one.

#### 2. A Usenet provider (paid, monthly)
What: the server the films and shows actually stream from. We use **Newshosting**; Frugal Usenet, Eweka and Easynews
work the same way.

Sign up (Newshosting, about 5 minutes):
1. Go to [newshosting.com](https://www.newshosting.com) and pick a plan. **Unlimited** is what we use (look for a
   deal, see [prices](#where-to-get-them-and-what-they-cost)).
2. Choose a **user name** and **password** on the checkout page and pay. Write the user name down: it's not your email.
3. The welcome email confirms it. You're ready.

What the installer asks ("Account 1 of 3"), and where it is:

| It asks | Newshosting | Another provider |
|---|---|---|
| Which provider? | press Enter (`newshosting`) | type `other` |
| Server address | filled in for you: `news.newshosting.com` | in its welcome email or help pages |
| SSL port | `563` (filled in) | almost always `563` |
| User name / password | the ones you chose at checkout | from its welcome email |
| Connections | press Enter (20 is plenty; plans allow 30 or 100) | 20, or fewer if your plan allows fewer |

The installer signs in to check them before it goes on.

#### 3. A Usenet indexer (small yearly fee)
What: the search engine that finds films and shows on your provider. We use **NZBgeek**; DrunkenSlug, NZBFinder,
NzbPlanet and most others work too.

Sign up (NZBgeek, about 5 minutes):
1. Go to [nzbgeek.info](https://nzbgeek.info), **Register**, and confirm the email it sends.
2. Buy a membership (the yearly one is enough). A free account **can't** be used by apps, so this step matters.
3. Open your account page (your user name, top right) and copy the **API key** (a long string of letters and numbers).

What the installer asks ("Account 2 of 3"):

| It asks | What to type |
|---|---|
| Indexer name | press Enter for `NZBgeek`, or type another one's name (e.g. `DrunkenSlug`), or its web address |
| API key | paste the key from step 3 (it isn't shown as you type) |
| Second indexer (optional) | press Enter to skip, or another indexer's name, then its key |

The installer adds it to Prowlarr for you and Prowlarr tests the key. If it's refused (a typo, or no membership yet)
the installer says so and asks again.

#### 4. A TMDB token (free)
What: artwork, logos, trailers and title details. Without it the app has no pictures.

Get it (about 5 minutes):
1. Sign up at [themoviedb.org/signup](https://www.themoviedb.org/signup) and confirm the email.
2. Open [Settings › API](https://www.themoviedb.org/settings/api) and create (request) an API key: choose
   **Developer**, accept the terms, and fill in the short form (personal use; any app name; a web address such as
   `http://localhost` is fine).
3. On the same page, copy the **long API Read Access Token** (it starts with `eyJ`), not the short "API Key".

What the installer asks ("Account 3 of 3"): paste that token. It checks it with TMDB. You can change it later in
**Settings › Setup › TMDB**.

#### 5. A GitHub key (free; the installer asks for it)
- What: lets your server read the repository to install and update once it is private (it will be), and download the
  ready-made, signed app instead of building each update on your computer.
- Get it and where it goes: see [Invited to a private copy](#invited-to-a-private-copy) below.

### Optional

Nice to have. Skip any of these and everything above still works.

| What | Why you'd want it | If you skip it | How |
|---|---|---|---|
| **Intel or AMD graphics** (Quick Sync / VAAPI) | converts video quickly for devices that can't play a file as it is | the processor does it instead: slower, and fewer people can watch at once | nothing to do: the installer finds `/dev/dri` and turns it on by itself |
| **Tailscale** (free) | watch away from home, safely, with nothing opened to the internet | the app works at home only | [Away from home](docs/setup/away-from-home.md) |
| **A web address** (e.g. `https://media.example.com`) | invite links for family that open anywhere | invite links use your home address | set it up ([ACCESS.md](ACCESS.md)), then **Settings › Setup › Web address** |
| **Phone alerts** ([ntfy](https://ntfy.sh), free) | a note on your phone when something needs you | you check **Settings** yourself | make a topic in the ntfy app, then **Settings › Setup › Alerts** |

**Not needed: a VPN.** This setup streams from your Usenet provider over an encrypted connection (port 563) and never
uses torrents, so there's no VPN to buy or set up. (Only the original creator's own server runs torrents, which is
why its setup uses one.) If you want a VPN anyway, the installer doesn't need it and won't use it.

You don't need to set up Jellyfin, Radarr, Sonarr, Prowlarr, Seerr or AltMount either: the installer does it.

### Where to get them, and what they cost

Prices change often and sales come and go: these were checked on **10 December 2026**. The checkout page is what counts.
No links here are affiliate links.

**What this project's own server uses:** **Newshosting** (Unlimited plan) as the Usenet provider, and **NZBgeek** as
the main Usenet indexer. A second indexer is worth it: when one is down or hits its daily limit, the other still finds
things (the app spreads searches across them and never uses up a paid indexer's daily limit on its own checks).

**Usenet provider** (pick one; all work the same way here). Look for *unlimited* downloads and at least 20 connections.

| Provider | Usual price | Holiday / Black Friday deal seen | Notes |
|---|---|---|---|
| [Newshosting](https://www.newshosting.com) (what we use) | about $72 a year after the first term | $25.05 for 15 months (~$1.67/month) | Highwinds network, long retention, up to 100 connections; includes Easynews web search and a VPN |
| [Easynews](https://www.easynews.com) | about $90 a year after the first term | $24.75–$29.85 for 15 months | same network as Newshosting, with a web search |
| [Frugal Usenet](https://frugalusenet.com) | about $45 a year | $32 for 12 months (holiday) | a different network (Netnews), a good cheap second provider |
| [Eweka](https://www.eweka.nl/en) | about €72 a year after the first term | €44.85 for 15 months | Europe-based, its own network |

**Usenet indexer** (one is enough to start; two is better).

| Indexer | Usual price | Holiday / Black Friday deal seen | Notes |
|---|---|---|---|
| [NZBgeek](https://nzbgeek.info) (what we use) | $12 a year, $40 for 5 years, $80 lifetime | $9 a year / $30 for 5 years / $60 lifetime (27–30 Nov 2026) | open sign-up, good TV and film coverage |
| [NZBFinder](https://nzbfinder.ws) | about €10–35 a year | 15% off ("BF2026") | free plan has 5 downloads a day: fine for trying it |
| [DrunkenSlug](https://drunkenslug.com) | about €10–25 a year | 4 extra months free | sign-up opens only a few times a year |

**Everything else is free:** [TMDB](https://www.themoviedb.org/signup) (artwork), [Tailscale](https://tailscale.com)
(away from home), [ntfy](https://ntfy.sh) (phone alerts), and a [GitHub](https://github.com/signup) account (private
copies).

**What it costs a year**

| | With holiday deals (first year) | At regular prices |
|---|---|---|
| Usenet provider | ~$20–32 | ~$45–90 |
| Usenet indexer | ~$9 | ~$12 |
| Second indexer (optional) | ~$9–13 | ~$12–25 |
| Everything else | $0 | $0 |
| **Total** | **about $30–55** | **about $60–125** |

Plus the computer's electricity. Tips: the big sales run from **Black Friday to the New Year**, and most deals are for
the first term only, so note the renewal price. A deal that's "15 months" is paid up front.

Where these prices come from (checked 10 Dec 2026): [4usenet Black Friday 2026](https://4usenet.com/black-friday),
[nzb.is Black Friday 2026](https://nzb.is/black-friday/), [NGR holiday specials](https://www.ngrblog.com/black-friday-usenet-specials/),
[usenet.com NZBgeek review](https://www.usenet.com/nzbgeek-review/), [cogipas best NZB sites](https://www.cogipas.com/best-nzb-sites/).

## 2. Install

On the computer that will be the server:

**Linux or a NAS**, in its terminal or over SSH:

```bash
curl -fsSL https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo bash
```

**Windows 10 or 11**, in PowerShell (see [On a Windows PC](#on-a-windows-pc)):

```powershell
irm https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.ps1 | iex
```

It asks, in this order, and says where to find each one as it goes:

1. Where to keep the files (press Enter for the folder it suggests; it needs about 100 GB free).
2. Whether to set up your accounts now. Answer `n` to start without them and add them later in the app
   (**Settings › Setup**, each row has the same steps).
3. Your Usenet provider ([what to type](#2-a-usenet-provider-paid-monthly)).
4. Your Usenet indexer and its API key ([what to type](#3-a-usenet-indexer-small-yearly-fee)).
5. Your TMDB token ([what to type](#4-a-tmdb-token-free)).
6. An admin name (press Enter for `admin`).
7. The playback storage plan: worked out from your free disk, memory, internet speed (measured, 6 s) and Usenet
   connections, shown with the times it gives. Enter keeps it; a number changes one value and the times update.

8. Away from home (optional): `y` sets up Tailscale ([more](docs/setup/away-from-home.md)).

Then it does everything else by itself: generates every other password and key, starts the services, adds your
indexer, connects it all, and prints the address to open. When it ends with "Everything is set up", it is.

Don't have an account yet? Press Enter to skip it: the installer finishes and tells you what's left. Run the same
command again later and it asks only for what's missing (Enter keeps everything you already typed).

Sports replays come with it: Sportarr is set up too, so finished games on the Sports tab show **Watch replay**
(it fetches that one game when you press it; nothing to follow or record by hand).

So do the other languages: a title's **...** menu › **More** can add an audio language your copy lacks (a second copy's sound,
lined up with yours) and subtitles in any language (Bazarr, set up for you, finds a real track; until then you get a
translated one). Watch parties with other homes work right away too: every install uses evsiu's party relay unless
you set another one on Settings › Setup › Watch party. Installs that update from an older version get all of this
with the update: after it, the updater connects anything new by itself.

### On a Windows PC

Right-click **Start**, choose **Terminal** or **PowerShell**, paste the Windows line above and press Enter. Say **Yes**
when Windows asks for permission. If it asks you to restart Windows, do that and paste the same line again.

It adds Windows' own Linux (WSL) with a small system called `evsiu`, and installs everything in there. Your files and any
other Linux you have aren't touched. Then it opens port 8095 to your home network and adds a task that starts it all
when you sign in to Windows.

- **After a restart, sign in once.** It starts by itself then; until someone signs in, it's off.
- **Keep the PC awake.** The installer offers to switch off sleep while it's plugged in.
- **Video is converted by the processor**, not the graphics card, so fewer people can watch at once than on Linux.
- Commands in this guide that start with `sudo` go in its Linux. Open it with `wsl -d evsiu -u root`.
- **Remove it all**, films and settings included, in PowerShell as administrator:

```powershell
Unregister-ScheduledTask 'evsiu Media' -Confirm:$false; Remove-NetFirewallRule -Name evsiu-media
netsh interface portproxy delete v4tov4 listenport=8095 listenaddress=0.0.0.0; wsl --unregister evsiu
```

### Invited to a private copy

The repository is private, so the installer needs a GitHub key once:

1. Accept the GitHub invite.
2. Make a key: GitHub › Settings › Developer settings › Personal access tokens › **Tokens (classic)** › Generate new
   token (classic). Tick **repo** and **read:packages**, set no expiry (or remember to renew it), and copy it.
3. Install with it (it is kept in `deploy/home/.env`, never shown, and used only to read releases and the app image):

```bash
read -rs -p "GitHub key: " KEY; echo
curl -fsSL -H "Authorization: token $KEY" https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo EVSIU_GITHUB_TOKEN="$KEY" bash
```

Installed without a key, or the key stopped working (expired, or you left the repo)? Paste a new one in
**Settings › Setup › GitHub key**: it is tested right there, and the next update uses it (no restart, no files to edit).

**TrueNAS SCALE:** run it from **System › Shell** (or SSH); it suggests a folder on your pool. **Synology / QNAP:**
use SSH with Container Manager installed (not tested on these).

On **Windows**, open PowerShell as administrator and use this instead:

```powershell
$env:EVSIU_GITHUB_TOKEN = Read-Host 'GitHub key'
irm -Headers @{ Authorization = "token $env:EVSIU_GITHUB_TOKEN" } https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.ps1 | iex
```

## 3. Add your Usenet indexer (only if you skipped it)

The installer adds it for you when you paste its API key. If you skipped that question, either run the install command
again and paste it, or add it by hand:

1. In a browser, open Prowlarr: `http://<your server>:9696` (the installer prints the address).
2. **Indexers › Add Indexer**. Type your indexer's name (for example NZBgeek) in the search box and click it.
3. Paste your indexer's **API key** into the **API Key** box. Leave everything else as it is.
4. Click **Test** (a green tick), then **Save**.

Prowlarr shares it with the movie and show downloaders by itself.

## 4. Check it

Open the app at `http://<your server>:8095`, pick your profile, and go to **Settings › Setup**. Every row should have a
green dot. A red one says what's wrong; tap it, fix the value, **Test**, **Save**, then **Restart**.

## 5. Your devices

[Fire TV, Android TV, Apple TV, iPhone and iPad, Mac, Windows, any browser](docs/setup/README.md).

## Settings › Setup

The admin profile's page for every key and address the app uses. Each service has a dot (green = connected), a **Test**
button and **Save**. Keys are write-only: once saved you only ever see `•••• last4`. They're stored encrypted on your
server, never in the browser, and take effect after **Restart**.

### Storage and speed

How much disk and memory the caches that make playing fast may use. The installer picks it for your machine; change it
any time in **Settings › Setup › Storage and speed**: the start, re-open, resume and jump times and the disk and memory
used follow each change at once. **Save** switches over the next time nothing is playing (it restarts the stream
services). What each value does:

| Value | What it buys | Costs |
|---|---|---|
| Title openings | titles you opened before start at once (their first minutes are kept) | disk |
| Recent pieces | rewinding and re-watching never fetch again | disk |
| Streaming cache | what plays now, and titles you're part-way through | disk |
| Parallel parts | how fast anything not kept arrives (start of a new title, far jumps) | memory (~0.4 GB each) and Usenet connections (~2.5 each) |

Fixed at the values measured best: 4 MB pieces, 256 MB read-ahead, new fetches picked up within a second.

## Updates

New versions install by themselves between 4 and 8 AM (your server's time zone), only from published releases, and
never while someone is watching. **Settings › Setup** (and its row in Settings) shows "Update available" as soon as a
release is out. With a GitHub key, the app image must carry a valid signature from this repository's release build;
without one, the release is built on your computer. If the new version doesn't start properly, it goes back to the
previous one by itself. Your keys, profiles and watch history are never touched.

A new release is cut by itself each week whenever something changed, so every fix reaches you within about a week.
After an update, the updater finishes the setup with the new version (it connects anything new, once per version).

**On 0.18.3?** Its updater has a bug that stops it updating with a GitHub key. Run this once; later updates work on
their own again:

```bash
sudo docker exec -e GITHUB_TOKEN= evsiu-updater sh updater.sh now
```

- Turn it off: **Settings › Setup › Automatic updates**.
- Update now: **Settings › Setup › Update now** (or `sudo docker exec evsiu-updater sh updater.sh now`)
- Go back: `sudo /opt/evsiu/deploy/home/install.sh --rollback`

## Good to know

- Everything private is in `deploy/home/.env` (only root can read it) and your data folder. Back up both.
- Re-run the install command any time: it keeps your keys and data.
- Live › Channels fills by itself with free channels (Pluto TV, Free-TV, iptv-org) and their guides, shortly after the first start. Channels that need a VPN (ESPN) stay hidden. To turn it off, put `IPTV_ORG=off` in `deploy/home/.env`.
- Passwords for the tools behind the app (Jellyfin, AltMount…): `sudo grep PASSWORD /opt/evsiu/deploy/home/.env`.
- Remove: `sudo /opt/evsiu/deploy/home/install.sh --uninstall` (your files stay).
  To also delete everything it made: `sudo systemctl disable --now evsiu-remote 2>/dev/null; sudo umount <data folder>/remote`, then delete
  `/opt/evsiu` and the data folder.
- Stuck? `cd /opt/evsiu/deploy/home && sudo docker compose ps` shows what's not healthy.

## If something goes wrong

The installer checks most of this before it starts, and **Settings › Setup** shows a red dot (and the Settings row says
"Needs attention") for anything that stops working later. What each one means:

| What you see | Why | What to do |
|---|---|---|
| "A parameter cannot be found that matches parameter name 'fsSL'" | the Linux line was pasted into Windows PowerShell | on the server that's Linux, paste it there; to use this Windows PC as the server, use the [Windows line](#on-a-windows-pc) |
| "'sudo' is not recognized", or "This is a Mac" | the Linux line was run on a computer that isn't Linux | run it on the server, not on the computer you watch on |
| Installer: "plan: unbound variable" | a fault in v0.18.4 to v0.18.8 stopped every first install | paste the install line again: it gets past it now |
| Installer: "containers with these names" | Jellyfin, Radarr or another of these already runs in Docker here | remove the old containers with the command it prints (their settings folders stay) |
| Installer: "ports are already used" | another Jellyfin, Radarr, Sonarr or Prowlarr runs on this computer | stop or uninstall it; for the app's own port, set `APP_PORT=` in `deploy/home/.env` |
| Installer: "Only N GB free" | the data folder is too small | pick a folder on a bigger disk (it asks again when you re-run) |
| Installer: "Usenet provider refused the user name or password" | a typo, or the account isn't active yet | copy them again from the provider's welcome email |
| Installer or Setup: "Can't reach your Usenet provider" | wrong server address or port | check both in the welcome email (port is usually 563) |
| Setup › Usenet provider: "Too many connections in use" | another Usenet app is using the account | close it; set "connections" to what your plan allows |
| Installer or Setup › TMDB: "Wrong token" | the short API Key was used | use the long **API Read Access Token** |
| Installer: "Your indexer didn't accept the API key" | a typo, or the indexer account has no paid membership yet | copy the key again from the indexer's account page; buy the membership first |
| Installer: "Prowlarr has no Usenet indexer called …" | a name Prowlarr doesn't know | run it again and type one of the names it lists, or the indexer's web address |
| Setup › Prowlarr: "No Usenet indexer yet" | the indexer question was skipped | run the install command again and paste its API key, or [add it in Prowlarr](#3-add-your-usenet-indexer-only-if-you-skipped-it) |
| Setup › Prowlarr: "NZBgeek paused by Prowlarr" | wrong indexer API key, or the daily limit of your plan | check the key on the indexer's site; a limit clears by itself the next day |
| Search finds a title but it never starts | the indexer has no copy, or the provider lacks it | try again later; a second indexer helps |
| Setup: "A saved value stopped the server starting" | a value saved on the page is incomplete | the app started with its own values; fix the red row, Save, Restart |
| Setup › Updates: "Updates need your GitHub key" | the copy went private and this install has no key | [make a key](#invited-to-a-private-copy) and paste it in **Settings › Setup › GitHub key** |
| Updates with a GitHub key fail: "signature check FAILED" (v0.18.3 or older) | a bug in those updaters dropped the image name when a key was set | run once: `sudo docker exec -e GITHUB_TOKEN= evsiu-updater sh updater.sh now` (installs the newest release; later updates work with the key) |
| Setup › Update now: "Not started yet" | an updater from v0.18.2 or older keeps running its old script | run once: `sudo docker restart evsiu-updater` |
| v0.18.6 or older with a GitHub key: no "Update available", or "GitHub key refused" | those updaters stopped when they couldn't use your key with the app image (fixed from v0.18.7: it builds the update instead, and the signature check reads the key) | run once, your key stays saved: `sudo docker exec -e GITHUB_TOKEN= -e STATUS_DIR=/tmp/once evsiu-updater sh updater.sh now` (that one update runs without the key; every later one uses it, from the app or automatically) |
| Setup › Updates: "GitHub key refused" | a private copy's key expired, or you're no longer invited | [make a new key](#invited-to-a-private-copy), put it in `GITHUB_TOKEN=` in `deploy/home/.env`, run `sudo ./deploy/home/install.sh --yes` |
| Setup › Updates: "couldn't build the update here" | without a GitHub key the updater builds each release on your computer, and that build failed | read `<data>/config/evsiu/updater/build.log` (often: not enough free disk), then `sudo docker exec evsiu-updater sh updater.sh now` |
| Setup › Updates: "last update rolled back" | the new version didn't start properly | nothing: you're back on the version that worked, and the next release tries again |
| Video stutters or won't play on one TV | that TV can't play the file as it is and the server converts it | works best with Intel/AMD graphics (found automatically); without them fewer people can watch at once |
| The TV app can't find the server | wrong address on the TV's first screen | type `http://<your server's address>:8095` (the installer prints it); both must be on the same network or Tailscale |
| A service shows "Not healthy" at the end of the install | a slow first start, usually | wait a few minutes; `sudo docker logs --tail 50 <name>` shows why (a crash often shows only there) |
| The installer says a network is "not counted as home" | it's shared (a building's or ISP's network, 100.64.x.x) or very wide | nothing, usually. Profiles open with one tap at home, so a shared network shouldn't count. Your own? Add `LAN_TRUST=<network>` to `deploy/home/.env` and run the installer again |

