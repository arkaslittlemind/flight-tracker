# Flight Tracker (ORD → AUH → CCU)

Tracks Etihad Airways flights **`EY10`** (Chicago → Abu Dhabi) and **`EY220`** (Abu Dhabi → Kolkata) in **IST** with both:
1. A **visual installable PWA** (`docs/`) served via GitHub Pages (route map, progress bar, Kolkata countdown, layover duration, terminals/gates/delays, live altitude & speed).
2. Optional **Telegram updates** every 2 hours via GitHub Actions.

Uses **AirLabs** as primary (better live coordinates & ~1,000 req/month free tier), with **Aviationstack** as automatic per-flight backup and keyless **adsb.lol** fallback for airborne telemetry. The scheduled GitHub Action only runs between **11 Dec 2026, 8:00 PM IST** and **13 Dec 2026, 8:00 AM IST**, keeping total usage minimal.

## Setup

1. **API Keys**
   - Add your **AirLabs** API key (`AIRLABS_API_KEY`) as primary.
   - Optionally add your **Aviationstack** API key (`AVIATIONSTACK_API_KEY`) as automatic backup.

2. **(Optional) Create a Telegram bot**
   - Message `@BotFather` in Telegram → `/newbot` → copy the bot token.
   - Send any message (e.g. `hi`) to your bot, then open `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates` to copy `"chat": {"id": ...}`.
   - If you only want the PWA dashboard, you can skip the Telegram secrets.

3. **Push to GitHub & configure Secrets**
   - Push this folder to a GitHub repository. *(Note: GitHub Free only serves GitHub Pages from **public** repos unless you have GitHub Pro; keep your keys strictly in **Repository Secrets**, never in code.)*
   - Under **Settings → Secrets and variables → Actions → New repository secret**, add:
     - `AIRLABS_API_KEY` (primary)
     - `AVIATIONSTACK_API_KEY` (optional backup)
     - `TELEGRAM_BOT_TOKEN` (optional)
     - `TELEGRAM_CHAT_ID` (optional)

4. **Enable the PWA on GitHub Pages**
   - Go to **Settings → Pages**
   - Source: **Deploy from a branch** → Branch: `main` → Folder: `/docs` → **Save**.
   - Open your GitHub Pages URL on your phone and tap **Install** (Android/Chrome) or **Share → Add to Home Screen** (iPhone Safari).

5. **Test immediately**
   - Go to **Actions → Flight Tracker → Run workflow** (with `force_send` checked) to fetch live data into `docs/data/status.json` and send a test Telegram update (if configured).

## Local Preview & Tests

```powershell
# Run unit tests
python -m unittest discover -s tests -v

# Preview the PWA locally
python -m http.server 8080 --directory docs
```
