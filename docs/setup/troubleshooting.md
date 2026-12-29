# If something goes wrong

First, try the simple thing: **paste the install line again**. It keeps your answers and carries on where it stopped.

Then find what you see:

- [Pasting the line](#pasting-the-line)
- [While it installs](#while-it-installs)
- [Settings › Setup shows a red dot](#settings--setup-shows-a-red-dot)
- [Watching](#watching)
- [Updates](#updates)
- [Older versions](#older-versions)

Commands that start with `sudo` go in the server's terminal. On a Windows server, open that with
`wsl -d evsiu -u root`. On TrueNAS and Unraid, the installer picks a folder on your pool, so use that in place of
`/opt/evsiu`.

## Pasting the line

| You see | Do this |
|---|---|
| "A parameter cannot be found that matches parameter name 'fsSL'" | That's the Linux line in Windows PowerShell. Is this PC the server? Use the [Windows line](../../SELF-HOSTING.md#windows). If not, paste it on the Linux server |
| "'sudo' is not recognized" | The same: use the [Windows line](../../SELF-HOSTING.md#windows), or paste it on the Linux server |
| "This is a Mac" | A Mac can't be the server. Paste it on the computer that will be |
| "This copy is private" | Use the lines in [GitHub key for a private copy](../../SELF-HOSTING.md#github-key-for-a-private-copy) |
| "plan: unbound variable" | A fault in older versions. Paste the install line again: it gets past it now |

## While it installs

| You see | Do this |
|---|---|
| "containers with these names" | Jellyfin, Radarr or a similar app already runs in Docker here. Remove the old ones with the command it prints. Their settings stay |
| "ports are already used" | Stop the other Jellyfin, Radarr, Sonarr or Prowlarr on this computer |
| "Only N GB free" | Pick a folder on a bigger disk. On Windows, paste the line again and [pick another drive](running.md#move-it-to-another-drive) |
| "Some downloads didn't finish" | Check the internet connection, wait a few minutes and paste the install line again. It keeps what it already downloaded |
| "Usenet provider refused the user name or password" | Copy both again from the welcome email. The user name isn't your email address |
| "Can't reach your Usenet provider" | Check the server address and port in the welcome email. The port is usually 563 |
| "Your indexer didn't accept the API key" | Copy the key again. A free account doesn't work: buy the membership first |
| "Prowlarr has no Usenet indexer called …" | Type one of the names it lists, or the indexer's web address |
| "TMDB refused that token" | Use the long **API Read Access Token** that starts with `eyJ`, not the short API Key |
| "not counted as home" | Usually nothing to do. It left out a shared network, so strangers on it can't open your profiles. Is it yours? Put `LAN_TRUST=<network>` in `/opt/evsiu/deploy/home/.env` and paste the install line again |
| A service is "Not healthy" at the end | Wait a few minutes. Still there? `sudo docker logs --tail 50 <name>` says why |

## Settings › Setup shows a red dot

| You see | Do this |
|---|---|
| Usenet provider: "Too many connections in use" | Close other Usenet apps, or lower **Connections** to what your plan allows |
| Prowlarr: "No Usenet indexer yet" | Add it on the **Usenet indexer** row, or [in Prowlarr](#add-an-indexer-in-prowlarr) |
| Prowlarr: "NZBgeek paused by Prowlarr" | Check the API key on the indexer's site. If you reached your daily limit, it clears the next day |
| TMDB: "Wrong token" | Use the long **API Read Access Token** |
| "A saved value stopped the server starting" | The app started without that value. Fix the red row, then **Save** and **Restart** |

### Add an indexer in Prowlarr

1. Open `http://<your server>:9696`.
2. Go to **Indexers › Add Indexer**, search your indexer's name and click it.
3. Paste its **API key**. Press **Test**, then **Save**.

## Watching

| You see | Do this |
|---|---|
| The TV app can't find the server | Type the whole address with `:8095` at the end. The TV has to be on the same network, or on Tailscale |
| The page or the TV app loads forever, or says the server isn't answering | Wait 5 minutes: from the version after 0.18.9 the app notices it is stuck, restarts itself and writes down why. Still stuck? `sudo docker restart evsiu-cinema` |
| The same, on a Windows server | Wait 10 minutes: Windows checks it too. Still stuck? In PowerShell as administrator: `wsl --shutdown; Stop-ScheduledTask 'evsiu Media'; Start-ScheduledTask 'evsiu Media'`. That also restarts other Linux or Docker on the PC. Installed before 27 Dec 2026? Paste the install line again once, so Windows does this by itself |
| A title is found but never starts | No good copy right now. Try later. A second indexer helps |
| A TV, phone or computer says it's **out of space** | That's the device you watch on, not the server. **Download** saves a copy on it. Open **Downloads** and press **Remove**. **Play** needs no space |
| The server's drive is full | On the admin profile: **Settings › Storage › Manage storage**. On Windows you can also [move it to another drive](running.md#move-it-to-another-drive) |
| It stutters or won't play on one TV | The server is converting it for that TV. Intel or AMD graphics in the server help |
| Crackling or no sound from a soundbar | Change [Soundbar audio](README.md#soundbar) |

## Updates

| You see | Do this |
|---|---|
| "Updates need your GitHub key", or "GitHub key refused" | [Make a key](../../SELF-HOSTING.md#github-key-for-a-private-copy) and paste it in **Settings › Software update › GitHub key** |
| **Update now** ends in an error | Press **Show details** there: the last lines say why |
| "did not start correctly" | Nothing. You're on the version that worked, and the next release tries again |
| "could not be built" | Often the disk is full. Free some space, then press **Update now**. The details are in `<data folder>/config/evsiu/updater/build.log` |

## Older versions

Updates stopped working on these. Run the line for your version once. After that they work by themselves.

| Your version | Run once |
|---|---|
| 0.18.10 or older, **Update now** does nothing | The lines [below](#update-now-does-nothing) |
| 0.18.4 to 0.18.6 with a GitHub key | `sudo docker exec -e GITHUB_TOKEN= -e STATUS_DIR=/tmp/once evsiu-updater sh updater.sh now` |
| 0.18.3 | `sudo docker exec -e GITHUB_TOKEN= evsiu-updater sh updater.sh now` |
| 0.18.2 or older, "Not started yet" | `sudo docker restart evsiu-updater` |

### Update now does nothing

A file in evsiu's folder was changed by hand. Up to 0.18.10 the updater then kept the old version but noted the new one. These lines
save your changes to a file, put evsiu's own files back and update:

```bash
cd /opt/evsiu
sudo git diff > ~/evsiu-my-edits.patch
sudo git checkout -f .
sudo sed -i '/^EVSIU_VERSION=/d' deploy/home/.env
sudo docker exec evsiu-updater sh updater.sh now
```
