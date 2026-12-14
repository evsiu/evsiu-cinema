# Away from home

The simplest safe way is **Tailscale** (free for personal use): a private network of your own devices. Nothing is
opened to the internet.

1. On the server, the installer offers it near the end ("Away from home"). Said no then? Run
   `sudo /opt/evsiu/deploy/home/install.sh --tailscale`. It installs Tailscale, prints a sign-in link, and gives the
   server a private address.
2. Install Tailscale on each phone, laptop or TV you want to use away from home, and sign in to the same account.
3. Use the address shown in **Settings › Setup › Away from home** (for example `https://your-server.your-tailnet.ts.net`, or
   `http://100.x.y.z:8095`).

Want a normal web address (`https://media.example.com`) for invited family? See [ACCESS.md](../../ACCESS.md);
put it in **Settings › Setup › Web address** so invite links use it.
