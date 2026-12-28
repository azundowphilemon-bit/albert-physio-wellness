# Hostinger Deployment Guide (Albert Physiotherapy / ACOOR)

This Next.js 16 application is host-agnostic and uses server-side API routes (`src/app/api/*`) for bookings, Google Calendar/Sheets sync, email notifications, and staff authentication. It requires a **Node.js 20+** runtime.

---

## 1. Choose the Right Hostinger Plan
* **Recommended (Managed — No Linux Admin):** **Hostinger Business Web Hosting** or **Cloud Hosting** with **Node.js Web Apps** in hPanel.
* **Advanced (Full Server Control):** **Hostinger KVM VPS** (Ubuntu + Node.js 20+ + PM2 + Nginx).
* *Do **not** use basic PHP-only Single/Premium Shared Hosting—it cannot run Next.js API routes.*

---

## 2. Deploy via Hostinger hPanel (Node.js Web Apps)
1. Push your latest code to GitHub (`azundowphilemon-bit/albert-physio-wellness`).
2. Log in to **Hostinger hPanel** -> **Websites** -> **Add Website** -> **Node.js Web App** (or **Web App**).
3. Connect your **GitHub** account and select the repository and branch (`main`).
4. Verify build & runtime settings:
   * **Framework:** Next.js
   * **Node.js Version:** `20.x` or `22.x`
   * **Install Command:** `npm install`
   * **Build Command:** `npm run build`
   * **Start Command:** `npm run start`
5. Add all 12 environment variables listed in Section 3 below.
6. Click **Deploy**, connect your custom domain, and enable **Auto SSL (HTTPS)**.

---

## 3. Environment Variables to Set in Hostinger
Copy these keys and values into Hostinger's Environment Variables panel (see `SETUP_GUIDES/4-Environment-Variables.md` for details):

```env
NEXT_PUBLIC_SITE_URL="https://yourdomain.com"
NEXT_PUBLIC_SUPABASE_URL="https://your-project-id.supabase.co"
NEXT_PUBLIC_SUPABASE_ANON_KEY="your-supabase-anon-key"
GOOGLE_CLIENT_EMAIL="your-service-account@project.iam.gserviceaccount.com"
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
GOOGLE_CALENDAR_ID="your-calendar-id@group.calendar.google.com"
GOOGLE_SHEET_ID="your-google-sheet-id"
EMAIL_USER="your-email@gmail.com"
EMAIL_PASS="your-16-char-app-password"
ADMIN_PASSWORD="your-admin-password"
IT_ADMIN_PASSWORD="your-it-admin-password"
SESSION_SECRET="your-random-32-plus-char-secret"
```

> **Note:** Setting `NEXT_PUBLIC_SITE_URL` automatically updates canonical metadata, OpenGraph URLs, `robots.txt`, `sitemap.xml`, and password-reset redirect links with zero code changes.

---

## 4. Update Supabase Redirect URLs
In **Supabase Dashboard -> Authentication -> URL Configuration**:
* Set **Site URL** to `https://yourdomain.com`
* Add `https://yourdomain.com/reset-password` and `https://yourdomain.com/**` to **Redirect URLs**

---

## 5. Post-Deployment Verification
1. Confirm your site loads over **HTTPS** (`next.config.ts` enables HSTS and secure cookies in production).
2. Open `https://yourdomain.com/it-admin` and check that **Google Sheets**, **Google Calendar**, **Supabase**, **Email**, and **Session Secret** all report healthy.
3. Submit a test booking and confirm the Google Calendar event, Google Sheet row, and email confirmation all succeed.
