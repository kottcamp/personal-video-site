# Instructions for AI agents

You are setting up a private video site on this person's own Cloudflare account, from their Mac.
Work through the steps in order. `node setup.mjs status` shows what is done and what is next.

## Rules

1. **Stop for money, accounts, sign-ins, secrets and permissions.** The person does those, using CLOUDFLARE.md.
2. **Never ask for a password or key in chat, and never read one.** Do not open `helper/.env` or `worker/.dev.vars`.
   `password` and `keys` must be run by the person, in their own terminal. They refuse to run without one.
3. **Never delete or overwrite videos, buckets or `catalog.json`.** If a bucket or Worker with the chosen name
   already exists, `cloudflare` stops. Only use `--adopt` after the person says it is this same site.
4. **Ask before the site goes online.** Show the address and account, and wait for a yes before `cloudflare`.
5. **Do not weaken anything to get past an error:** no public bucket, no `DEV_ADMIN` on a deployed site, no wider key.
6. **Report what you saw.** A step is done when its check passes, not when the command ended.

## Steps

Ask first for: the site's name, its address (for example `videos.example.com`), and the admin's email.

| # | Who | Do | Check |
| --- | --- | --- | --- |
| 1 | Agent | `brew install ffmpeg node` if missing (ask first), then `node setup.mjs install` | It prints `Installed.` |
| 2 | Agent | `node setup.mjs configure --title "Smith Family Videos" --host videos.example.com --email me@example.com` | It prints `Settings saved` |
| 3 | Person | CLOUDFLARE.md steps 1 and 2 | They say the domain is Active and R2 is on |
| 4 | Agent, then person | `node setup.mjs login` opens a browser, and the person approves | It prints `Signed in.` |
| 5 | Agent | Confirm the account and address with the person, then `node setup.mjs cloudflare` | It prints `Deployed to` |
| 6 | Person | `node setup.mjs password` in their own terminal | `status` shows `done  password` |
| 7 | Person | CLOUDFLARE.md step 4, then `node setup.mjs keys` in their own terminal | `status` shows `done  keys` |
| 8 | Person | CLOUDFLARE.md step 5, up to creating the application | They say it is created |
| 9 | Agent | `node setup.mjs admin` | It prints `Admin login connected` |
| 10 | Agent | `node setup.mjs check` | `Everything passes.` |
| 11 | Both | `npm run upload`, then the person adds a short video and plays it in a browser and on a phone | They saw it play |

Step 11 needs a person's eyes. A command-line tool reading the video does not prove that a browser plays it.

## When something goes wrong

| What you see | Likely cause |
| --- | --- |
| `Which account?` | The sign-in covers several accounts. Ask which, then `configure` again with `--account <id>` |
| `Could not list R2 buckets` | R2 is not turned on yet |
| Deploy refused, mentions the domain or a DNS record | The domain is not Active on this account, or the address is already in use. Ask before removing any record |
| The address does not answer | New addresses take a few minutes. Wait, then run `check` |
| `admin` says it is not set up | The Access application is missing, or its path is not `admin` |
| No sign-in code arrives | One-time PIN is not on (CLOUDFLARE.md, step 5) |
| `Operation not permitted` reading a video | macOS is protecting that folder. Ask the person to copy the video elsewhere. Do not ask for Full Disk Access |
| Upload page shows `Failed` | Run `check` first: usually the keys |

## Adding a whole library

Write a manifest (README.md), show the person the titles and years, and wait for a yes. Run
`node helper/bulk.js manifest.json` so that it outlives your session, and check its log for `FAILED`.
Videos that were private or password-protected elsewhere become visible to everyone with the site
password. List those and ask before uploading them.

## Changing the code

`npm test` must pass. `worker/` is the Cloudflare Worker, `helper/` runs on the Mac. To try it locally,
create `worker/wrangler.toml` with `configure`, put test values for `SECRET`, `SITE_PASSWORD_HASH` and
`DEV_ADMIN=1` in `worker/.dev.vars`, run `npx wrangler dev` in `worker/`, and add videos with
`STORE=local node helper/add.js ...`. Check player changes with real clicks in a browser.
