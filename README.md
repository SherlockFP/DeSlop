# DeSlop Studio

An audio workflow for reducing harshness and sibilance in AI-generated music, followed by browser-based speed, pitch, reverb, EQ and trimming. Export to WAV or MP3 at a chosen bitrate. Six interface languages: English, Turkish, Russian, German, French and Lithuanian.

The treatment is an independently implemented FFmpeg de-esser and EQ chain inspired by the public descriptions of InstaSong Desunofier and Reverbify. It does not claim to reproduce either product's proprietary algorithm. It may affect instruments as well as vocals. Pitch and speed use varispeed and are linked.

## Trial mode

By default (`TRIAL_MODE=1`) there are no accounts or credits: anyone can treat and export, rate limited per IP. Set `TRIAL_MODE=0` to restore accounts and metering (the test suite does this). De-essing runs in the browser, so no FFmpeg is needed for treatment. FFmpeg is only used for MP3 export; without it the app saves a WAV instead.

## Local development

Requires Python 3.11+, FFmpeg and ffprobe on PATH. The development server binds only to localhost. Example on Windows:

```bat
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
set APP_ENV=development
set DEV_SHOW_VERIFY_LINK=1
.venv\Scripts\python server.py
```

Open http://127.0.0.1:8766. A development-only verification link appears after registration. Use a throwaway account. Each verified account receives two treatment credits; a failed treatment refunds its reservation. WAV rendering is in the browser; treatment and MP3 conversion upload audio to the server and use temporary files that are cleaned up after each request. Files are limited to 63 MB and 15 minutes. MP3 export also sends the resulting WAV to the server.

Run `python -m unittest -v test_app` in the same environment to exercise signup, verification, processing, credit enforcement, refund, MP3 conversion and CSRF rejection.

## Payments and deployment

This repository is a **prototype, not a production-ready payments service**. Stripe checkout and signed invoice webhook handlers are implemented but inactive until the operator configures a Stripe account, a recurring monthly Price, and a webhook. The browser never supplies the price or credit quantity. Set `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` and `MONTHLY_CREDITS` (default 30); route `invoice.paid` events to `/api/stripe/webhook`. Credits are added once per verified paid invoice ID. Confirm the price, currency and offer terms in Stripe before advertising them. No discount is enabled by this repository.

For an internet-facing deployment, set `APP_URL` to the exact HTTPS origin, a high-entropy `SECRET_KEY`, SMTP_HOST, SMTP_PORT, SMTP_FROM and (if needed) SMTP_USER and SMTP_PASSWORD. Use an actual SMTP provider for verification messages, durable persistent storage for `ANTISLOPY_DB`, a production WSGI server such as Waitress, TLS at a reverse proxy, real monitoring and backups. Never use development flags in production. Launch with `waitress-serve --listen=127.0.0.1:8766 server:app` behind HTTPS.

Before accepting real money, independent security and payment review, Stripe test-mode end-to-end testing, anti-abuse controls, legal/privacy policies, password reset and production infrastructure are still required. Rate limiting is currently in-memory and per process; email verification and per-account credits cannot stop all repeat-account abuse. Browser scripts cannot be trusted to enforce quotas: the service checks and decrements credits on the server. An operator must implement reliable recovery for jobs interrupted by a server crash and comprehensive subscription lifecycle/refund handling before launch. The app is not deployed merely by pushing this repository.
