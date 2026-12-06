<p align="center"><img src="static/logo.svg" alt="TFinder" height="56"></p>

# TFINDER — University Faculty Availability & Meeting Coordination

Full-stack Flask + SQLite web application for checking live faculty availability, booking office-hour slots, managing TA tasks, and handling outside visitor inquiries.

## Tech Stack
- **Frontend:** Vanilla HTML5, CSS3 (Inter, Material Symbols Rounded, WCAG 2.2 AA contrast), ES6+ JavaScript SPA
- **Backend:** Python 3.11 + Flask 3.0 (`app.py`)
- **Database:** SQLite3 (`db.py`, initialized into `tfinder.db`)

## Quick Start (Local)
```bash
pip install -r requirements.txt
# Optional: seed initial university faculty & sample data on first run
TFINDER_SEED_DEMO=1 python app.py
```
Open **http://127.0.0.1:5055** in your browser.

> No secrets are committed to the repository; a local session secret is generated automatically at runtime in `.env.local` (or read from the `TFINDER_SECRET` environment variable).

## Environment Variables
- `TFINDER_SECRET` — Session signing secret (auto-generated in `.env.local` locally or via `render.yaml` in production).
- `TFINDER_SEED_DEMO` — Set to `1` to pre-populate the campus faculty directory and sample records when the database is empty.
- `TFINDER_ALLOWED_DOMAINS` — Comma-separated university email domains allowed for sign-up (defaults to `nu.edu.pk`).
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` — Optional SMTP settings for password-reset emails.

## Key Features
- **Auth & Visitor Flow:** Workspace-aware Sign In (`Student`, `Faculty`, `TA`), Sign Up with Campus selection, Password Reset via 6-digit email code, and Outside Visitor Contact Request.
- **Student Flows:** Followed faculty live status, real-time search & department filters, Faculty Profile (`Follow`, `Notify me when free`, `I'm at your office` alert), free-slot-only Meeting Request Form, Edit/Cancel requests, and Accept/Decline faculty-suggested alternate slots.
- **Faculty Flows:** Live Status Update with Student View Preview & unsaved-changes guard, Pending/Accepted/Visitor request queue with Accept/Suggest Time/Decline + Undo, Timetable Slot CRUD, Privacy controls, and TA Task assignment/edit/delete.
- **TA Flows:** Supervising faculty live status, Task filtering (`All`, `Not completed`, `Done`), Completion Notes, status updates with Undo snackbar, and 1-tap Student/TA workspace switching.
- **Messaging & Profile:** Academic chat with Quick Message chips, notifications feed, profile editing, and profile photo upload.

## Deploy Live (Render — Recommended)
1. Push this directory as the root of a GitHub repository.
2. On [render.com](https://render.com), choose **New → Blueprint** and select the GitHub repository (`render.yaml` configures `gunicorn`, `/health`, `TFINDER_SECRET`, and `TFINDER_SEED_DEMO=1`).
3. Open the live `https://*.onrender.com` URL Render provides.

> Free Render instances sleep after ~15 min of inactivity and reset ephemeral SQLite storage on redeploy/restart. For persistent production storage across redeploys, attach a Render Disk (`TFINDER_DB_PATH`) or migrate to Postgres.
