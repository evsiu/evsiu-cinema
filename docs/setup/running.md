# Running your server

Most things are in the app, under **Settings › Setup**, on the admin profile.

- [Settings › Setup](#settings--setup)
- [Updates](#updates)
- [Storage and speed](#storage-and-speed)
- [Backups](#backups)
- [A Windows PC as the server](#a-windows-pc-as-the-server)
- [Commands](#commands)
- [Remove it](#remove-it)

Commands that start with `sudo` go in the server's terminal. On a Windows server, open that with
`wsl -d evsiu -u root`. On TrueNAS and Unraid, the installer picks a folder on your pool, so use that in place of
`/opt/evsiu`.

## Settings › Setup

Every account and address the app uses has a row here. A green dot means it works, a red one says what's wrong. To change
one, press **Test**, **Save**, then **Restart**. Saved keys are stored encrypted on your server, and only their last four
characters are ever shown.

## Updates

- New versions install by themselves between 4 and 8 AM, never while someone is watching.
- If a new version doesn't start properly, the last one comes back by itself.
- Your keys, profiles and watch history are never touched.
- Update now, or turn automatic updates off, in **Settings › Software update** on the admin profile. It shows every step and says how it ended. The server restarts during the update, so anything that is playing stops.
- Changed a file in evsiu's folder by hand? The change is kept if it still fits the new version, else it is saved as `<data folder>/config/evsiu/updater/hand-edits-….patch`.
- Go back one version: `sudo /opt/evsiu/deploy/home/install.sh --rollback`

A release comes out about once a week when something changed. On 0.18.6 or older and updates don't work? See
[Older versions](troubleshooting.md#older-versions).

## Storage and speed

**Settings › Setup › Storage and speed** sets how much disk and memory is used to make playing fast. The installer picks
good values. As you change one, the page shows what it does to start and jump times. **Save** switches over once nothing is
playing.

| Value | What more of it gives you | What it uses |
|---|---|---|
| Title openings | Titles you opened before start at once | Disk |
| Recent pieces | Rewinding and watching again don't fetch twice | Disk |
| Streaming cache | Room for what plays now and what you're part-way through | Disk |
| Parallel parts | New titles and far jumps arrive faster | About 0.4 GB memory and 2.5 Usenet connections each |

## Backups

Back up two things: your data folder (`/opt/evsiu/data` unless you picked another) and `/opt/evsiu/deploy/home/.env`. The
`.env` file holds your keys and passwords, so keep the copy private.

## A Windows PC as the server

- **You can turn the PC off at night.** In the morning, turn it on and sign in with the Windows account you installed it with. The
  server starts by itself; give it a few minutes. Until you sign in, it's off.
- **Keep the PC awake while people watch.** It can't play anything while it sleeps. After sleep it carries on by itself.
- **The processor converts video**, not the graphics card, so fewer people can watch at once than on Linux.

### Move it to another drive

1. Paste the [Windows line](../../SELF-HOSTING.md#windows) again.
2. When it says which drive it's on, type the letter of the drive you want, like `D`.
3. Keep the window open until it says **Moved**.

Your keys, profiles and films move with it. The new drive needs as much free space as it takes now, plus 10 GB.

Everything runs in a small Linux called `evsiu`, inside Windows. Any other Linux you have there isn't touched.

## Commands

| To | Run |
|---|---|
| Change your answers | Paste the install line again. It keeps your keys and data |
| See what isn't running well | `cd /opt/evsiu/deploy/home && sudo docker compose ps` |
| See why one service fails | `sudo docker logs --tail 50 <name>` |
| Show the passwords of Jellyfin and the other tools | `sudo grep PASSWORD /opt/evsiu/deploy/home/.env` |
| Set up Tailscale later | `sudo /opt/evsiu/deploy/home/install.sh --tailscale` |
| Turn the free live channels off | Put `IPTV_ORG=off` in `/opt/evsiu/deploy/home/.env`, then paste the install line again |

## Remove it

**Linux or a NAS.** This removes the app and keeps your files:

```bash
sudo /opt/evsiu/deploy/home/install.sh --uninstall
```

To delete your files too, run this after it, then delete `/opt/evsiu` and your data folder:

```bash
sudo systemctl disable --now evsiu-remote 2>/dev/null; sudo umount /opt/evsiu/data/remote
```

Picked another data folder? Use it in place of `/opt/evsiu/data`.

**Windows.** This removes everything, films and settings included. In PowerShell as administrator:

```powershell
Unregister-ScheduledTask 'evsiu Media' -Confirm:$false; Remove-NetFirewallRule -Name evsiu-media
netsh interface portproxy delete v4tov4 listenport=8095 listenaddress=0.0.0.0; wsl --unregister evsiu
```
