# DeSlop Studio

An audio workflow for reducing harshness and sibilance in AI-generated music, followed by browser-based speed, independent pitch, room reverb, EQ, 8D/stereo, texture and trimming. Export to WAV or MP3 at a chosen bitrate. Six interface languages: English, Turkish, Russian, German, French and Lithuanian.

The treatment is an independently implemented browser de-esser and EQ chain inspired by the public descriptions of InstaSong Desunofier and Reverbify. It does not claim to reproduce either product's proprietary algorithm. It may affect instruments as well as vocals. Speed raises pitch by default, while the preserve-pitch option keeps the key stable; the pitch control adds an independent shift. SoundTouchJS is used for time stretching (see `vendor/NOTICE.txt`).

## What it does

A DJ-booth style audio tool that runs entirely in the browser (no account, nothing uploaded):

1. **Load** a song, or drop Suno **stems** (vocal + instrumental) into *Vocal drift fix*. It finds timbre/formant drift in the vocal and pulls it back automatically.
2. **Desuno** runs on its own: gentle de-esser and EQ to take the glassy AI sheen off. Compare Original vs Treated on the crossfader.
3. **Level** normalizes loudness to a LUFS target (-14, -16, -23, -10 or any value from -30 to -6) with peaks held under -1.5 dBTP. 24-bit / 48 kHz WAV download.
4. **Remix**: Nightcore, Slowed + reverb, Sped up, Lo-fi, Vaporwave and Slow down pads, plus live speed, pitch, reverb and 3-band EQ, loop trim.
5. **Export** a 24-bit WAV.

Static files only: `index.html`, `styles.css`, `app.js`, `audio.js`, `drift.js`. `node build.mjs` copies them to `dist/` for Cloudflare Pages.

## Trial mode

The UI currently processes audio in the browser without accounts or credit checks. Setting `TRIAL_MODE=0` enables the backend's account endpoints, but **does not gate browser-side treatment or enforce a free-trial limit**. FFmpeg is only used for MP3 export; without the backend the app saves a WAV instead.

## Local development

Requires Python 3.11+, FFmpeg and ffprobe on PATH. The development server binds only to localhost. Example on Windows:

```bat
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
set APP_ENV=development
set DEV_SHOW_VERIFY_LINK=1
.venv\Scripts\python server.py
```

Open http://127.0.0.1:8766. Treatment, effects and WAV rendering run in the browser. MP3 export sends the rendered WAV to the backend and uses temporary files cleaned up after each request. Input files are limited to 63 MB; browser memory and backend limits also apply.

Run `python -m unittest -v test_app` in the same environment to exercise signup, verification, processing, credit enforcement, refund, MP3 conversion and CSRF rejection.

## Payments and deployment

This repository is a **prototype, not a production-ready payments service**. Stripe checkout and signed invoice webhook handlers are implemented but inactive until the operator configures a Stripe account, a recurring monthly Price, and a webhook. The browser never supplies the price or credit quantity. Set `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` and `MONTHLY_CREDITS` (default 30); route `invoice.paid` events to `/api/stripe/webhook`. Credits are added once per verified paid invoice ID. Confirm the price, currency and offer terms in Stripe before advertising them. No discount is enabled by this repository.

For an internet-facing deployment, set `APP_URL` to the exact HTTPS origin, a high-entropy `SECRET_KEY`, SMTP_HOST, SMTP_PORT, SMTP_FROM and (if needed) SMTP_USER and SMTP_PASSWORD. Use an actual SMTP provider for verification messages, durable persistent storage for `ANTISLOPY_DB`, a production WSGI server such as Waitress, TLS at a reverse proxy, real monitoring and backups. Never use development flags in production. Launch with `waitress-serve --listen=127.0.0.1:8766 server:app` behind HTTPS.

Before accepting real money, independent security and payment review, Stripe test-mode end-to-end testing, anti-abuse controls, legal/privacy policies, password reset and production infrastructure are still required. Rate limiting is currently in-memory and per process; email verification and per-account credits cannot stop all repeat-account abuse. Browser scripts cannot be trusted to enforce quotas: the backend endpoint checks credits, but the current client does not call it for treatment. An operator must implement reliable recovery for jobs interrupted by a server crash and comprehensive subscription lifecycle/refund handling before launch. The app is not deployed merely by pushing this repository.
