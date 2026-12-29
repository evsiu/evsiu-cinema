# Set up your own evsiu Media

Five steps, about 30 minutes, most of it waiting. Keep this page open while you go.

1. [Pick the server](#step-1-pick-the-server)
2. [Make three accounts](#step-2-make-three-accounts)
3. [Paste one line](#step-3-paste-one-line)
4. [Check it](#step-4-check-it)
5. [Add your devices](#step-5-add-your-devices)

Invited to a **private** copy? You also need a [GitHub key](#github-key-for-a-private-copy).

## Step 1: Pick the server

The server is the computer that stays on and runs everything. It isn't the device you watch on.

| Computer | Works? | Good to know |
|---|---|---|
| Linux (Ubuntu, Debian, Fedora) | Yes, the best choice | A small mini PC is plenty |
| TrueNAS SCALE or Unraid | Yes | Turn on Docker (Apps) first |
| Windows 10 or 11 | Yes | It has to stay awake and signed in, and converts video more slowly |
| Synology or QNAP | Not tested | Needs Container Manager or Container Station, and SSH |
| Mac | No | You can watch on it |

It needs:

- an Intel or AMD processor (x86-64) with 4 cores
- 8 GB of memory (16 GB is better)
- about 100 GB of free disk space
- 100 Mbps internet or faster, and a network cable if you can

You don't have to install anything first. On Linux and Windows the installer adds what's missing.

## Step 2: Make three accounts

You need all three. In total they cost about [$30–125 a year](docs/setup/costs.md).

| Account | What it's for | Which one we use | Keep this for step 3 |
|---|---|---|---|
| [Usenet provider](#usenet-provider) | Films and shows stream from it | Newshosting (paid) | User name and password |
| [Usenet indexer](#usenet-indexer) | Finds films and shows on the provider | NZBgeek (paid) | API key |
| [TMDB](#tmdb) | Pictures, logos and trailers | TMDB (free) | API Read Access Token |

### Usenet provider

1. Go to [newshosting.com](https://www.newshosting.com) and pick the **Unlimited** plan.
2. Choose a user name and password at the checkout, and pay.
3. Write both down. The user name is **not** your email address.

Another provider works too. Its welcome email has the server address, port, user name and password you'll need.

### Usenet indexer

1. Go to [nzbgeek.info](https://nzbgeek.info), press **Register**, and confirm the email.
2. Buy a membership. The yearly one is enough. A free account does **not** work here.
3. Click your user name (top right) and copy the **API key**.

DrunkenSlug, NZBFinder, NzbPlanet and most others work too.

### TMDB

1. [Sign up](https://www.themoviedb.org/signup) and confirm the email.
2. Open [Settings › API](https://www.themoviedb.org/settings/api), request a key and choose **Developer**. In the form, any app
   name works, and `http://localhost` works as the web address.
3. Copy the long **API Read Access Token**. It starts with `eyJ`. Don't use the short "API Key".

## Step 3: Paste one line

Do this **on the server**. Pick the line that matches it.

### Linux or a NAS

Open its terminal, or connect to it over SSH. On TrueNAS that's **System › Shell**. Paste:

```bash
curl -fsSL https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo bash
```

### Windows

1. Right-click **Start** and open **Terminal** or **PowerShell**.
2. Paste this and press Enter:

```powershell
irm https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.ps1 | iex
```

3. Press **Yes** when Windows asks for permission.
4. If it asks you to restart, do that and paste the same line again.
5. More than one drive? It asks which one to use. Type its letter, like `D`.

It adds Windows' own Linux (WSL) and installs everything inside it. Your files aren't touched.

### What it asks

Press Enter to keep the value it shows in brackets. Passwords and keys stay hidden as you type or paste them.

| It asks | You answer |
|---|---|
| Install Docker and git? (only if they're missing) | Enter |
| GitHub key | Paste your [key](#github-key-for-a-private-copy), or Enter to skip |
| Folder for everything | Enter, or a folder on a bigger disk |
| Set your accounts up now? | Enter. Or `n` to add them later in the app |
| Which provider? | Enter for Newshosting, or `other` |
| Server address, SSL port | Enter for Newshosting. Otherwise see the welcome email |
| User name, Password | From your Usenet provider |
| Connections to use | Enter |
| Indexer name | Enter for NZBgeek, or another one's name |
| API key | From your Usenet indexer |
| Second indexer name | Enter for none |
| TMDB API Read Access Token | The long one that starts with `eyJ` |
| Admin name | Enter |
| Playback storage | Enter to use the plan it suggests |
| Away from home? (not on Windows) | `y` to watch outside your home with [Tailscale](docs/setup/away-from-home.md), or Enter to skip |

Windows also asks whether to switch off sleep while the PC is plugged in. Press Enter.

It checks each account as you go. Then it installs and connects everything by itself, and prints the address to open.

**Something went wrong?** Paste the same line again. It keeps your answers and carries on. If it stops at the same place, see
[Troubleshooting](docs/setup/troubleshooting.md).

## Step 4: Check it

1. On any device at home, open the address the installer printed, like `http://192.168.1.50:8095`.
2. Pick your profile.
3. Go to **Settings › Setup**. Every row should have a green dot.

A red dot says what's wrong. Open that row, fix the value, then press **Test**, **Save** and **Restart**.

Skipped an account in step 3? Add it here: each row has the same steps.

## Step 5: Add your devices

| TVs | Phones and computers |
|---|---|
| [Fire TV](docs/setup/fire-tv.md) | [iPhone and iPad](docs/setup/iphone-ipad.md) |
| [Google TV and Android TV](docs/setup/android-tv.md) | [Mac](docs/setup/mac.md) |
| [LG](docs/setup/lg.md) | [Windows](docs/setup/windows.md) |
| [Samsung](docs/setup/samsung.md) | [Any browser](docs/setup/browsers.md) |
| [Apple TV](docs/setup/apple-tv.md) | [Soundbar settings](docs/setup/README.md#soundbar) |

That's it. Updates install by themselves.

## GitHub key for a private copy

Only needed if you were invited to a private copy. The key lets your server download the app and its updates.

1. Accept the invite in the email from GitHub.
2. On GitHub, open **Settings › Developer settings › Personal access tokens › Tokens (classic)**.
3. Press **Generate new token (classic)**. Tick **repo** and **read:packages**, and choose **No expiration**.
4. Copy the key, then use these lines in step 3 instead.

Linux or a NAS:

```bash
read -rs -p "GitHub key: " KEY; echo
curl -fsSL -H "Authorization: token $KEY" https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo EVSIU_GITHUB_TOKEN="$KEY" bash
```

Windows, in PowerShell **as administrator**:

```powershell
$env:EVSIU_GITHUB_TOKEN = Read-Host 'GitHub key'
irm -Headers @{ Authorization = "token $env:EVSIU_GITHUB_TOKEN" } https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.ps1 | iex
```

Already installed, or the key stopped working? Paste a new one in **Settings › Software update › GitHub key**.

## Extras you can add

| Extra | What it gives you | How |
|---|---|---|
| Tailscale (free) | Watch away from home, with nothing opened to the internet | [Away from home](docs/setup/away-from-home.md) |
| A web address | Invite links that open anywhere | [ACCESS.md](ACCESS.md), then **Settings › Setup › Web address** |
| Phone alerts (free) | A message when something needs you | Make a topic in the [ntfy](https://ntfy.sh) app, then **Settings › Setup › Alerts** |
| Intel or AMD graphics | Faster video conversion, so more people can watch at once | Nothing to do on Linux: it's found by itself |

You **don't** need a VPN, torrents, or to set up Jellyfin, Radarr or Sonarr yourself. Free live channels, sports replays, more
audio and subtitle languages, and watch parties are already in it.

## Next

- [Running your server](docs/setup/running.md): updates, storage, backups and removing it
- [Troubleshooting](docs/setup/troubleshooting.md)
