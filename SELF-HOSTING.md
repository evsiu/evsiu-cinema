# Host your own evsiu Media

Your own copy, on your own computer or NAS, in five steps. About 20 minutes, most of it waiting.

## 1. What you need

**A computer that stays on**
- Linux with Docker: Ubuntu or Debian, TrueNAS SCALE, Unraid, or a mini PC. x86-64 (Intel or AMD).
- 8 GB memory (16 GB is comfortable), 4 cores, about 100 GB free disk.
- An Intel CPU with graphics (Quick Sync) is best: it converts video for devices that need it.
- A wired connection and 100 Mbps or faster internet.

**Three accounts** (make them before you install)

| What | What it does | Examples | Cost | Where it goes |
|---|---|---|---|---|
| **Usenet provider** | the server the films and shows actually stream from | Newshosting, Frugal Usenet, Eweka | paid, monthly | the installer asks for its **server**, **port**, **user name** and **password** (from the provider's welcome email) |
| **Usenet indexer** | the search engine that finds them on the provider | NZBgeek, DrunkenSlug, NZBFinder | small yearly fee | after install, in Prowlarr: your indexer's **API key** (step 3 below) |
| **TMDB account** | artwork, logos, trailers and title details: the app looks bare without it | themoviedb.org | free | the installer asks for your **API Read Access Token** |

Where to find each one:
- **Usenet provider:** the welcome email, or the provider's account page. Port is usually **563**. It also says how
  many **connections** your plan allows (the installer asks; 20 if you don't know).
- **Usenet indexer API key:** log in to the indexer's website › your **profile** or **API** page › copy the API key.
- **TMDB token:** sign up at themoviedb.org › [Settings › API](https://www.themoviedb.org/settings/api) › request a
  developer key (personal use) › copy the long **API Read Access Token**. Not the short "API Key".

**Optional**
- [Tailscale](https://tailscale.com) (free): watch away from home.

You don't need to set up Jellyfin, Radarr, Sonarr or anything else: the installer does it.

## 2. Install

On the computer, in a terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo bash
```

It asks where to keep the files, your Usenet provider's details, your TMDB token and an admin name, then does everything else: generates every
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

## 3. Add your Usenet indexer (once)

The installer can't sign in to your indexer for you, so this one step is by hand. It takes a minute:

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

## If something goes wrong

The installer checks most of this before it starts, and **Settings › Setup** shows a red dot (and the Settings row says
"Needs attention") for anything that stops working later. What each one means:

| What you see | Why | What to do |
|---|---|---|
| Installer: "ports are already used" | another Jellyfin, Radarr, Sonarr or Prowlarr runs on this computer | stop or uninstall it; for the app's own port, set `APP_PORT=` in `deploy/home/.env` |
| Installer: "Only N GB free" | the data folder is too small | pick a folder on a bigger disk (it asks again when you re-run) |
| Installer: "Usenet provider refused the user name or password" | a typo, or the account isn't active yet | copy them again from the provider's welcome email |
| Installer or Setup: "Can't reach your Usenet provider" | wrong server address or port | check both in the welcome email (port is usually 563) |
| Setup › Usenet provider: "Too many connections in use" | another Usenet app is using the account | close it; set "connections" to what your plan allows |
| Installer or Setup › TMDB: "Wrong token" | the short API Key was used | use the long **API Read Access Token** |
| Setup › Prowlarr: "No Usenet indexer yet" | the indexer step was skipped | [add it in Prowlarr](#3-add-your-usenet-indexer-once) |
| Setup › Prowlarr: "NZBgeek paused by Prowlarr" | wrong indexer API key, or the daily limit of your plan | check the key on the indexer's site; a limit clears by itself the next day |
| Search finds a title but it never starts | the indexer has no copy, or the provider lacks it | try again later; a second indexer helps |
| Setup: "A saved value stopped the server starting" | a value saved on the page is incomplete | the app started with its own values; fix the red row, Save, Restart |
| Setup › Updates: "GitHub key refused" | a private copy's key expired, or you're no longer invited | [make a new key](#invited-to-a-private-copy), put it in `GITHUB_TOKEN=` in `deploy/home/.env`, run `sudo ./deploy/home/install.sh --yes` |
| Setup › Updates: "last update rolled back" | the new version didn't start properly | nothing: you're back on the version that worked, and the next release tries again |
| Video stutters or won't play on one TV | that TV can't play the file as it is and the server converts it | works best with Intel/AMD graphics (found automatically); without them fewer people can watch at once |
| The TV app can't find the server | wrong address on the TV's first screen | type `http://<your server's address>:8095` (the installer prints it); both must be on the same network or Tailscale |
| A service shows "Not healthy" at the end of the install | a slow first start, usually | wait a few minutes; `sudo docker compose logs --tail 50 <name>` in `deploy/home` shows why |

