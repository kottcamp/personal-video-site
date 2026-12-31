# Cloudflare setup, for people

These are the steps only you can do, because they involve money, sign-ins or secrets.
Checked against Cloudflare's documentation on 2026-11-29. Menus move, so labels may differ.

## 1. Account and domain

1. Create an account at [dash.cloudflare.com](https://dash.cloudflare.com).
2. Add your domain and follow the instructions to point it at Cloudflare. Skip this if you bought it there.
3. Wait until the domain shows as **Active**.

## 2. Turn on R2 (the storage)

1. Go to **Storage & databases > R2 > Overview**.
2. Complete the checkout to add R2 to your account. Have a card ready. The first 10 GB are free.

You don't need to create a bucket. The setup does that.

## 3. Approve the sign-in

When `node setup.mjs login` runs, a browser window opens. Check that it shows the right account, then approve.

## 4. Create the upload key

Do this after `node setup.mjs cloudflare`, which creates the bucket.

1. Go to **Storage & databases > R2 > Overview**. Under **Account Details**, select **Manage** next to **API Tokens**.
2. Select **Create Account API token**.
3. Permissions: **Object Read & Write**. Limit it to your one bucket (`personal-videos` unless you changed it).
4. Create it. The next page shows an **Access Key ID** and a **Secret Access Key**, once only.
5. In Terminal, in this folder, run `node setup.mjs keys` and paste each one. Nothing shows as you paste.

Do not paste keys into an AI chat, an email or a file you share.

## 5. Turn on the admin login

1. Open **Zero Trust**. The first time, choose a team name and the **Free** plan. Cloudflare asks for
   payment details even for Free, and says you will not be charged.
2. Go to **Access controls > Applications** and select **Create new application**.
3. Choose **Self-hosted and private**, then add a **public hostname**:
   - Subdomain and domain: the address of your site
   - Path: `admin`
4. Under **Access policies**, create a policy: action **Allow**, include **Emails**, your own email only.
5. Leave the rest and create the application.
6. Run `node setup.mjs admin`.

**Getting a code by email:** newer accounts may not have it on. To add it, go to
**Zero Trust > Integrations > Identity providers > Add new identity provider > One-time PIN**.

## 6. Try it

1. Open your address and enter the site password.
2. Open `/admin` on your address and sign in with your email. Then open a private window and check that `/admin` asks you to sign in.
3. Add a short video, and play it on a phone and a computer.
