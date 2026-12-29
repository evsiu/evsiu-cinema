# evsiu Media

Your own streaming service at home. Browse films, shows, live TV and sports in one app that looks like Apple TV, on every
screen in the house.

<table>
  <tr>
    <td><img src="docs/notes/shots-zk-verify/tv-home.png" alt="Home screen on a TV: hero with Play, seasonal collection tiles below" width="100%"></td>
    <td><img src="docs/notes/shots-zk-verify/tv-sports.png" alt="Sports hub on a TV: live and upcoming games, tonight's schedule and top stories" width="100%"></td>
  </tr>
  <tr>
    <td align="center"><sub>Home (demo data)</sub></td>
    <td align="center"><sub>Sports (demo data)</sub></td>
  </tr>
</table>

## Get your own

You need one computer that stays on (the **server**) and three accounts. You watch on everything else.

| Step | What you do |
|---|---|
| [1. Pick the server](SELF-HOSTING.md#step-1-pick-the-server) | A Linux computer, a NAS, or a Windows 10 or 11 PC. A Mac can't be the server |
| [2. Make three accounts](SELF-HOSTING.md#step-2-make-three-accounts) | Usenet provider, Usenet indexer and TMDB: [$30–125 a year](docs/setup/costs.md) in total |
| [3. Paste one line](#paste-one-line) | It installs everything and asks for the accounts as it goes |
| [4. Check it](SELF-HOSTING.md#step-4-check-it) | **Settings › Setup** in the app shows a green dot on every row |
| [5. Watch](docs/setup/README.md) | Add the app to your TVs, phones and computers |

New to this? Follow the [step-by-step guide](SELF-HOSTING.md). It covers every click.

### Paste one line

Paste it **on the server**, not on the TV, phone or laptop you watch on. Pick the line that matches the server:

**Linux or a NAS**: in its terminal, or over SSH.

```bash
curl -fsSL https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo bash
```

**Windows 10 or 11**: right-click **Start**, open **Terminal** or **PowerShell**, and paste this one.

```powershell
irm https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.ps1 | iex
```

Did it stop or show an error? See [If something goes wrong](docs/setup/troubleshooting.md). Pasting the same line again is always
safe: it keeps your answers and carries on.

### Watch on your devices

At the end, the installer prints your server's address, like `http://192.168.1.50:8095`. Open it on any device at home, or add
the app:

| TVs | Phones and computers |
|---|---|
| [Fire TV](docs/setup/fire-tv.md) | [iPhone and iPad](docs/setup/iphone-ipad.md) |
| [Google TV and Android TV](docs/setup/android-tv.md) | [Mac](docs/setup/mac.md) |
| [LG](docs/setup/lg.md) | [Windows](docs/setup/windows.md) |
| [Samsung](docs/setup/samsung.md) | [Any browser](docs/setup/browsers.md) |
| [Apple TV](docs/setup/apple-tv.md) | [Away from home](docs/setup/away-from-home.md) |

### Afterwards

- **Updates** install by themselves. [More about updates](docs/setup/running.md#updates)
- **Change anything** in the app, under **Settings › Setup**: accounts and storage. Updates are under **Settings › Software update**.
- **Remove it** with [one command](docs/setup/running.md#remove-it).

## What it does

- **Every film and show.** Press Play on a title you don't have, and it's fetched and starts when it's ready.
- **What's popular now.** Rows from the big streaming services, and Netflix's weekly Top 10.
- **Smart search.** "90s sci-fi with Keanu" works, and so do typos.
- **The best picture and sound for each device,** up to 4K and Dolby Atmos.
- **Any language.** Add another audio or subtitle language to a title.
- **Live TV.** Hundreds of free channels with a guide. Add an antenna to record.
- **Sports.** Live and upcoming games, replays, and scores you can hide.
- **Watch together** with people in other homes, with chat.
- **A profile for everyone,** with their own list and place in every title.
- **Little is stored.** Titles stream and leave again. Your watch history stays.

## More

| You want to | Read |
|---|---|
| Set it up, step by step | [SELF-HOSTING.md](SELF-HOSTING.md) |
| Fix a problem | [Troubleshooting](docs/setup/troubleshooting.md) |
| Update, back up or remove it | [Running your server](docs/setup/running.md) |
| See what changed | [Releases](https://github.com/evsiu/evsiu-cinema/releases/latest) |
| Change the code | [docs/DEVELOPING.md](docs/DEVELOPING.md) |
| Find any other document | [docs/README.md](docs/README.md) |

## Credits

- Film and TV data and images from [TMDB](https://www.themoviedb.org). This product uses the TMDB API but is not
  endorsed or certified by TMDB. Streaming availability data by JustWatch, via TMDB. Weekly charts from Netflix's
  published Top 10.
- Built on [Jellyfin](https://jellyfin.org), [Seerr](https://github.com/seerr-team/seerr) and the
  [Servarr](https://wiki.servarr.com) apps.
- Profile avatars: [DiceBear](https://www.dicebear.com/styles/) (code MIT; each style keeps its own licence, see
  [dicebear.com/licenses](https://www.dicebear.com/licenses/)).
- Icons: [Lucide](https://lucide.dev) (ISC). Fonts: Jost and IBM Plex, bundled via Fontsource.

This repository has no licence file, so default copyright applies.
