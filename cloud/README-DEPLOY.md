# E-Kabarangay on Vercel + Supabase

This folder is the cloud version of the XAMPP/PHP site in the parent folder.
Pages, CSS, layouts, wording and user flows are the same. What changed is
underneath:

| Before (XAMPP) | Now (cloud) |
|---|---|
| `*.php` pages rendered by Apache | Static `*.html` pages (same markup and CSS) that load their data with JavaScript |
| MySQL `bhps_db` | Supabase Postgres (`supabase/schema.sql`) |
| `$_SESSION` + `password_hash()` | Supabase Auth (people still log in with their **username**) |
| PHP session checks (`is_admin`) | Row Level Security policies in Postgres |
| Multi-step POST handlers (approve, archive, register, update profile, households) | Postgres functions (RPC) that run in one transaction, with the same audit-log and notification inserts |
| `Upload/` folder on disk | Supabase Storage bucket `uploads` (same sub-folders and file names) |
| `ai_handler.php`, `admin_ai_api.php` | Vercel functions `api/ai.js`, `api/admin-ai.js` (the Gemini key stays on the server) |
| `generate_pdf.php` (FPDF) | `generate_pdf.html` (jsPDF, same A4 layout) |
| `config.php` / `config.local.php` | Vercel environment variables |

Old links still work: `/dashboard.php?x=1` is rewritten to `/dashboard.html?x=1` (see `vercel.json`).

```
cloud/
├── *.html, *.css, *-script.js, BHPS logo.png   the site (same file names as before)
├── Upload/ordinance/                           ordinance scans (static, shipped with the site)
├── dist/react-login.js                         React login widget (built from ../frontend)
├── js/ek.js                                    shared helpers: Supabase client, session, PHP date() port
├── js/ai-widget.js                             floating AI button (was ai_widget.php)
├── api/                                        Vercel serverless functions
│   ├── config.js          public Supabase URL + anon key for the pages
│   ├── login.js           username login (port of login.php)
│   ├── register-upload.js signed upload URL for the ID picture (registration step 1)
│   ├── register.js        account creation (port of create_account.php)
│   ├── ai.js              resident AI assistant (port of ai_handler.php)
│   └── admin-ai.js        admin AI assistant (port of admin_ai_api.php)
├── supabase/
│   ├── schema.sql         tables, RLS policies, RPC functions
│   ├── storage.sql        storage bucket + upload policies
│   └── data.sql           your existing MySQL data, converted
└── scripts/
    ├── convert-mysql-dump.mjs   regenerates data.sql from ../bhps_db.sql
    └── upload-files.mjs         copies ../Upload/id_pictures and ../Upload/announcement to Storage
```

---

## 1. Create and configure Supabase

1. Go to <https://supabase.com>, create a project, and pick a region close to the Philippines (for example Singapore).
2. Open **SQL Editor**, then run these three files in order. Paste each one and click **Run**:
   1. `supabase/schema.sql`: tables, security policies, functions
   2. `supabase/storage.sql`: the public `uploads` bucket and its upload rules
   3. `supabase/data.sql`: your current data from `bhps_db.sql` (48 accounts, 47 residents, announcements, comments, requests, notifications)

   Then run `supabase/fix-004-archives.sql`. It creates the archive tables
   (Resident, Announcement, Admin Request and Resident Request Archive) and moves any
   announcements already marked archived into the Announcement Archive. On an
   existing database, run only this file. It is safe to re-run.
   After that, run `supabase/fix-005-audit-tracking.sql`. It adds field-level resident audit
   logging and the document activity log (`document_logs`) used by the Tracking page.

   If you export a newer MySQL dump later, regenerate the data file with
   `node scripts/convert-mysql-dump.mjs ../bhps_db.sql supabase/data.sql`.
   Run it on an **empty** database only. It keeps the original ids.
3. Open **Project Settings → API** and copy three values:
   - Project URL → `SUPABASE_URL`
   - `anon` `public` key → `SUPABASE_ANON_KEY`
   - `service_role` key → `SUPABASE_SERVICE_ROLE_KEY`. This key is secret: it goes only into Vercel, never into a page.
4. Under **Authentication → Providers → Email**:
   - Keep Email enabled.
   - "Confirm email" can stay on or off. Accounts are created already confirmed, the same as before, when nobody had to verify an email.
   - Leave "Secure password change" **off**. The Change Password page already asks for the old password.
5. Under **Authentication → URL Configuration**, set **Site URL** to your Vercel URL once you have it (for example `https://e-kabarangay.vercel.app`).

### Copy the existing uploaded files

From this `cloud/` folder (PowerShell):

```powershell
npm install
$env:SUPABASE_URL="https://YOUR-REF.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY="YOUR-SERVICE-ROLE-KEY"
node scripts/upload-files.mjs ../Upload
```

This uploads every ID picture and announcement image to the `uploads` bucket
under the same names. The database already stores those names, so nothing else has to change.

### How existing passwords move over

You don't need to do anything for this. The old bcrypt hashes are imported into `accounts.password_hash`.
The first time each person logs in on the cloud site, `api/login.js`:

1. checks their password against the old hash,
2. creates their Supabase Auth user with that same password,
3. clears the old hash.

After that, Supabase Auth handles their login. Nobody has to reset a password.

The `admin` / `admin123` shortcut from `login.php` is **kept**, because you asked for no behavior changes.
On a public website anyone can try that password, so turn it off once you have a real admin password:
set `LEGACY_ADMIN_BYPASS=false` in Vercel. To give the admin a real password, log in once with the
shortcut and use Supabase **Authentication → Users → admin@example.com → Send password recovery**,
or set one there directly.

---

## 2. Deploy to Vercel

1. Push the repository to GitHub (the `cloud/` folder must be included).
2. At <https://vercel.com>, go to **Add New → Project** and import the repository.
3. In the import screen:
   - **Root Directory:** `cloud`
   - **Framework Preset:** `Other`
   - **Build Command:** leave empty. **Output Directory:** leave empty. The site is already built.
4. Under **Environment Variables**, add the variables from `.env.example`:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | Supabase project URL |
   | `SUPABASE_ANON_KEY` | Supabase anon public key |
   | `SUPABASE_SERVICE_ROLE_KEY` | Supabase service_role key (secret) |
   | `GEMINI_API_KEY` | your Google AI Studio key |
   | `LEGACY_ADMIN_BYPASS` | `true` to keep admin/admin123, `false` to disable |

5. Click **Deploy**. Open `https://<your-project>.vercel.app/`. It redirects to `login.html`.
6. Go back to Supabase step 1.5 and set the Site URL to this address.

Every later `git push` redeploys the site automatically.

### Command-line alternative

```powershell
npm i -g vercel
cd cloud
vercel            # first time: link or create the project, then answer "Other" / no build
vercel env add SUPABASE_URL        # repeat for each variable
vercel --prod
```

To test on your own machine without XAMPP, copy `.env.example` to `.env.local`, fill it in, and run `vercel dev`.

---

## 3. Making changes later

- **Login form (React):** edit `../frontend/src`, then run `npm run build:login` from `cloud/`.
  That writes `cloud/dist/react-login.js`. The same React source still works on the PHP site:
  it posts to `login.php` when `window.ekLogin` doesn't exist.
- **Ordinances:** the scans are in `Upload/ordinance/` and the list is in `ordinance.html`.
  Update the AI prompt text in `api/ai.js` too, as before.
- **Schema changes:** edit `supabase/schema.sql` for new installs and run an `ALTER` in the
  SQL Editor for the live database.
- **New state-changing actions:** keep the audit-trail pattern. Insert into `audit_logs` inside a
  `security definer` function, as `admin_set_request_status` does, so tracking keeps working.

---

## Database backups (barangay PC)

Backups are saved on the barangay PC, not on Vercel. Run this once on that PC, from `cloud/` (it is safe to re-run):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup\setup-backup.ps1
```

| What | Where it saves | When it runs |
|---|---|---|
| Full backup (admin **Backup** button, under Log out) | `C:\E-kabarangay_Backup\Full Backup` | When an admin clicks the button |
| Incremental backup (rows added, changed or deleted since the last backup) | `C:\E-kabarangay_Backup\Incremental Backup` | Task Scheduler, Monday to Saturday at 5:00 PM. If the PC was off at 5:00 PM, it runs as soon as the PC is on again. |

- The button calls a small local service (`scripts/backup/backup-agent.mjs`, `127.0.0.1:47615`).
  It starts when Windows logs on, and it accepts requests only from a logged-in admin.
  If the service isn't running, the button tells you how to start it.
- Manual runs: `node scripts/backup/backup.mjs full` or `node scripts/backup/backup.mjs incremental`.
- Each run is logged in `C:\E-kabarangay_Backup\backup.log`. The service reads its keys from `cloud/.env.local`.
- Requires `supabase/fix-006-backup-catalog.sql`.

---

## 4. Differences from the PHP site

Everything a user sees and does is the same. These are the places where the behavior differs:

- **Security fixes I kept on purpose.**
  - Comment text and usernames are now HTML-escaped. Before, a comment containing HTML was
    run as code in other people's browsers.
  - `view_resident` and the archive-resident action had no login check in PHP. The database now
    allows only admins, and residents can see only their own record.
- **Registration step 1:** if the form has errors, the chosen ID picture stays selected.
  PHP lost the file when it re-rendered the page.
- **Admin announcements:** PHP hid the media box when the file was missing on disk. Now the box
  removes itself if the image or video fails to load.
- **Printing a document:** the certificate is drawn by jsPDF with FPDF's positions (A4, the same
  margins, Helvetica = FPDF's Arial). It opens in the tab the same way. The browser's download
  name comes from the tab, not from `Clearance_LastName.pdf`.
- **Dates** are shown in Philippine time no matter where the viewer is. Old MySQL timestamps
  were imported as Manila time.
- **Large lists:** Supabase returns at most 1,000 rows per request by default. That is plenty for
  one barangay. If the resident count ever gets near it, raise **Settings → API → Max Rows**.
