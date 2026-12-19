# KOHFIT

A mobile-first full-stack gym progress tracker and squad leaderboard built for logging lifts, tracking nutrition, checking in daily, and installing straight to your phone as a PWA.

## Features
- **Daily Grind:** 70+ exercises grouped by muscle with a searchable inline picker, auto last-lift hints, barbell plate calculator (20 kg bar), PR confetti, 1RM estimator, bodyweight logger, and 7-day volume chart.
- **Fuel & Macros:** Daily calories, protein, carbs, and fats tracking with 1-tap meal presets and macro breakdown chart.
- **History:** Permanent workout and nutrition history grouped by Month and Day with filters (`30 Days`, `1 Year`, `All Time`), search, and **Shared / Private** profile toggle.
- **Scoreboard:** Streak- and activity-based ranking (`D — NPC` up to `S+ — Giga Chad`).
- **Physique Pics, Squad Chat & Reminders:** Compressed photo gallery (lazy-loaded), group chat with reactions, hydration tracker, and loud rest/alert buzzer.
- **Installable PWA:** Works full-screen on Android and iPhone via `manifest.json` and a service worker (`sw.js`).
- **Admin Panel:** Server-verified (`ADMIN_USERNAMES`) controls to ban/unban or delete users directly from Settings → Account.

## Tech Stack
- **Frontend:** HTML, precompiled static CSS (`public/styles.css`), vanilla JS, Chart.js, Lucide Icons
- **Backend:** Node.js, Express, JWT auth, `bcryptjs`
- **Database:** Neon PostgreSQL (`DATABASE_URL`) with local SQLite (`sql.js`) fallback
- **Hosting:** Vercel (`@vercel/node` + `@vercel/static`)

## Environment Variables
| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (optional locally; falls back to SQLite) |
| `JWT_SECRET` | Secret key used to sign session tokens |
| `ADMIN_USERNAMES` | Comma-separated lowercase usernames granted Admin Panel access |

## Local Development
```bash
npm install
node server.js
