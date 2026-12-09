# Host your own evsiu Media

Your own copy, on your own computer or NAS, in three steps. About 20 minutes, most of it waiting.

## 1. What you need

**A computer that stays on**
- Linux with Docker: Ubuntu or Debian, TrueNAS SCALE, Unraid, or a mini PC. x86-64 (Intel or AMD).
- 8 GB memory (16 GB is comfortable), 4 cores, about 100 GB free disk.
- An Intel CPU with graphics (Quick Sync) is best: it converts video for devices that need it.
- A wired connection and 100 Mbps or faster internet.

**Three accounts**

| Account | What it's for | Cost |
|---|---|---|
| A Usenet provider (Frugal, Newshosting, Eweka…) | where the films and shows stream from | paid, monthly |
| One Usenet indexer (NZBGeek, DrunkenSlug…) | finds them | usually a small yearly fee |
| [TMDB](https://www.themoviedb.org/signup) | artwork, logos, trailers and title details: the app looks bare without it | free |

TMDB key: sign up, then [Settings › API](https://www.themoviedb.org/settings/api) › request a developer key, and copy
the long **API Read Access Token** (not the short API key). The installer asks for it.

**Optional**
- [Tailscale](https://tailscale.com) (free): watch away from home.

You don't need to set up Jellyfin, Radarr, Sonarr or anything else: the installer does it.

## 2. Install

On the computer, in a terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo bash
```

It asks where to keep the files, your Usenet provider, your TMDB token and an admin name, then does everything else: generates every
password and key, starts the services, connects them, and prints the address to open.

**Invited to a private copy?** The repository is private, so the installer needs a GitHub key once:

1. Accept the GitHub invite.
2. Make a key: GitHub › Settings › Developer settings › Personal access tokens › **Tokens (classic)** › Generate new
   token (classic). Tick **repo** and **read:packages**, set no expiry (or remember to renew it), and copy it.
3. Install with it (it is kept in `deploy/home/.env`, never shown, and used only to read releases and the app image):

```bash
read -rs -p "GitHub key: " KEY; echo
curl -fsSL -H "Authorization: token $KEY" https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo EVSIU_GITHUB_TOKEN="$KEY" bash
```

If the key stops working (expired, or you left the repo), updates pause until you put a new one in
`deploy/home/.env` (`GITHUB_TOKEN=`) and run `sudo ./deploy/home/install.sh --yes`.

**TrueNAS SCALE:** run it from **System › Shell** (or SSH); it suggests a folder on your pool. **Synology / QNAP:**
use SSH with Container Manager installed. Docker must be installed first everywhere else
([get Docker](https://docs.docker.com/engine/install/)).

Then, once:
1. Open Prowlarr at `http://<your server>:9696` › **Indexers › Add** › your indexer › Save.
2. Open the app at `http://<your server>:8095`, pick your profile, go to **Settings › Setup**. Everything should show a
   green dot.

## 3. Your devices

[Fire TV, Android TV, Apple TV, iPhone and iPad, Mac, Windows, any browser](docs/setup/README.md).

## Settings › Setup

The admin profile's page for every key and address the app uses. Each service has a dot (green = connected), a **Test**
button and **Save**. Keys are write-only: once saved you only ever see `•••• last4`. They're stored encrypted on your
server, never in the browser, and take effect after **Restart**.

## Updates

New versions install by themselves, at 4 AM, only from published releases. Each one is checked first: the app
image must carry a valid signature from this repository's release build. If the new version doesn't start properly,
it goes back to the previous one by itself. Your keys, profiles and watch history are never touched.

- Turn it off: **Settings › Setup › Automatic updates**.
- Update now: `sudo docker exec evsiu-updater sh updater.sh now`
- Go back: `sudo /opt/evsiu/deploy/home/install.sh --rollback`

## Good to know

- Everything private is in `deploy/home/.env` (only root can read it) and your data folder. Back up both.
- Re-run the install command any time: it keeps your keys and data.
- Passwords for the tools behind the app (Jellyfin, AltMount…): `sudo grep PASSWORD /opt/evsiu/deploy/home/.env`.
- Remove: `sudo /opt/evsiu/deploy/home/install.sh --uninstall` (your files stay).
- Stuck? `cd /opt/evsiu/deploy/home && sudo docker compose ps` shows what's not healthy.
