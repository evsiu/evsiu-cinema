# Away from home

The simplest safe way is **Tailscale** (free for personal use): nothing is opened to the internet.

1. Install Tailscale on the server (`curl -fsSL https://tailscale.com/install.sh | sh`, then `tailscale up`; on a NAS,
   from its app catalog) and on each phone, laptop or TV you want to use away from home.
2. Sign in to the same Tailscale account on all of them.
3. Use the server's Tailscale address, for example `http://100.x.y.z:8095`.

Want a normal web address (`https://media.example.com`) for invited family? See [ACCESS.md](../../ACCESS.md);
put it in **Settings › Setup › Web address** so invite links use it.
