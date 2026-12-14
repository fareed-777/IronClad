# IRONCLAD — Full-Stack Gym Squad App

This package contains both the **Express backend** (`server.js`) and the **connected frontend** (`public/index.html`). It supports **local SQLite** on your PC and **free permanent PostgreSQL** (Neon or Supabase) when deployed online.

## 1. Run Locally on Your PC

1. Install **Node.js** (v18+) from https://nodejs.org
2. Open a terminal in this folder and run:
   - Windows PowerShell: `npm.cmd install`
   - Mac/Linux: `npm install`
3. Copy `.env.example` to `.env`:
   - Windows PowerShell: `copy .env.example .env`
   - Mac/Linux: `cp .env.example .env`
4. Start the server:
   - Windows PowerShell: `npm.cmd start`
   - Mac/Linux: `npm start`
5. Open `http://localhost:4000` in your browser.

---

## 2. Deploy Permanently for Free (GitHub + Render + Neon)

1. **Create a Free Cloud Database on Neon:**
   - Sign up at https://neon.tech and create a free project (e.g. `ironclad`).
   - Copy the **Connection String** (it starts with `postgresql://...`).
2. **Push Code to GitHub:**
   - Upload this folder to a GitHub repository (do not upload `node_modules/`, `.env`, or `data/`).
3. **Deploy on Render:**
   - Go to https://render.com -> **New + -> Web Service** -> select your GitHub repo.
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - Under **Environment Variables**, add:
     - `JWT_SECRET` = `(any long random 32+ character string)`
     - `DATABASE_URL` = `(paste your Neon postgresql://... connection string)`
   - Click **Deploy Web Service**.

All user accounts, passwords, workouts, meals, history, photos, and chat messages will now be saved permanently in Neon PostgreSQL!
