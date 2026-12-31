# Personal video site

A small, private video site for your own videos and the people you share them with, hosted on
your own Cloudflare account for about the price of the storage. No database, no viewer accounts, no monthly plan.

- **One shared password**, remembered on each device for a year
- **Videos by year**, with thumbnails
- **Adaptive playback** up to 4K
- **Locked videos:** any video can also have its own password
- **Embedding**, off by default and switched on per video
- **Admin pages** protected by an emailed code or your Cloudflare sign-in
- **Upload from a Mac**, one at a time or a whole library

![Videos in a year](docs/year.png)

More: [home](docs/home.png), [a video](docs/video.png), [admin](docs/admin.png). The videos shown are computer-generated.

## What it costs

You pay Cloudflare for storage: $0.0185 per GB a month after the first 10 GB, with no charge for
viewing. As an example, 172 videos (992 minutes, about 100 GB) cost about $1.67 a month. The
free Worker plan allows 100,000 requests a day, and one is used for each piece of video played.
Prices checked 2026-12-30 (this is the storage price for anyone signing up from January 1, 2027):
[R2](https://developers.cloudflare.com/r2/pricing/),
[Workers](https://developers.cloudflare.com/workers/platform/pricing/).

## What you need

- A Mac, with [Homebrew](https://brew.sh), `ffmpeg` and Node.js 22 or newer
- A Cloudflare account with a payment card
- A domain managed by Cloudflare

## Set it up with an AI agent

Download this project (**Code > Download ZIP**), open the folder with an AI agent that can run commands on your Mac, and paste:

> Read AGENTS.md in this folder and set this site up for me. Stop whenever a step needs me.

You do the parts that involve money, sign-ins and secrets. [CLOUDFLARE.md](CLOUDFLARE.md) shows
where to click. Never paste a password or key into the chat.

## Set it up yourself

```bash
brew install ffmpeg node
node setup.mjs install
node setup.mjs configure     # site name, address, your email
node setup.mjs login         # after CLOUDFLARE.md steps 1 to 3
node setup.mjs cloudflare    # creates the storage and puts the site online
node setup.mjs password      # choose the site password
node setup.mjs keys          # after CLOUDFLARE.md step 4
node setup.mjs admin         # after CLOUDFLARE.md step 5
node setup.mjs check
```

Lost your place? `node setup.mjs status` says what is next. Every step is safe to run again.

## Using it

- **Add a video:** `npm run upload`, then open http://localhost:4321
- **Add from the command line:** `node helper/add.js movie.mov --title "Beach day" --year 2024`
- **Add many:** `node helper/bulk.js manifest.json`, where the manifest is a list such as
  `[{"file": "/path/a.mov", "source": "a", "title": "Beach day", "year": 2024}]`. Stop and restart it
  freely: a `source` already on the site is skipped.
- **Edit, lock, embed or remove:** `https://<your address>/admin`
- **Change the site password:** `node setup.mjs password`
- **Back up:** keep your original videos, and download the catalog from the admin page now and then.

Conversion takes roughly 1.2 to 1.5 minutes per minute of 4K video at 60 frames a second on an M2 Max.

## How it works

| Part | Job |
| --- | --- |
| `helper/` on the Mac | Converts each video to HLS (4K, 1080p, 720p, 480p) and uploads it |
| Cloudflare R2 | Private storage: `catalog.json`, and one folder per video |
| `worker/` | Serves the pages, checks passwords, hands out video through signed links |
| Cloudflare Access | Guards the admin pages |

## Know the limits

- **Password guesses are not limited**, because there is no database to count them. Use a long password.
- **Password hashes use 20,000 PBKDF2 rounds**, which is low, to suit the free Worker plan.
- **A playback link keeps working for up to 8 hours**, unless that video's password changes.
- **Locked videos still show** their title, length and thumbnail to anyone with the site password.
- **Embedded videos skip the site password.** Anyone with the link can watch.
- **The converter is Mac only.**
- **Setup has not yet been run on a brand-new Cloudflare account.** If a step doesn't match what you
  see, please open an issue.
- There is a small test suite (`npm test`) but **no independent security review**. It suits home
  videos, not sensitive material.

Most of the code was written by Claude, Anthropic's AI assistant.

## Licence

[MIT](LICENSE)
