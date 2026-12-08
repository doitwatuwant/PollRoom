# PollRoom MVP

PollRoom is a responsive audience-engagement MVP. The public homepage is served at `/`; presenters sign in with Google, create a poll or import a document, and start a live session. Participants join without an account using a display name and six-digit code or QR link. Results and presenter controls update over Socket.IO.

## Stack

- React 18, TypeScript, Vite, Tailwind CSS
- Node.js, Express, PostgreSQL, Socket.IO
- Google Identity Services / Google ID-token verification
- PDF import and layout-preserving Office-to-PDF conversion with LibreOffice

## Local setup (Windows PowerShell)

1. Create a PostgreSQL database and make sure its login role can connect to it.
2. In pgAdmin, open the target database's Query Tool and execute `database/schema.sql`. It creates or updates the MVP schema and inserts a sample presentation. It is safe to rerun for the current schema changes.
3. Copy `.env.example` to `.env`. Set `DATABASE_URL` to your PostgreSQL role, password, host, port, and database name. URL-encode special characters in the password. Set a persistent, randomly generated `SESSION_SECRET` (for example, generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`).
4. Create an OAuth 2.0 **Web application** client in Google Cloud Console. Add `http://localhost:5173` under Authorized JavaScript origins and put its client ID in `GOOGLE_CLIENT_ID`.
5. To upload Word or PowerPoint files with their layout, install LibreOffice on the machine running the API. PDF upload works directly; Office imports return an installation error rather than silently importing text only when LibreOffice is missing. On Windows, PollRoom automatically checks the standard Program Files locations; if LibreOffice is installed elsewhere, set `LIBREOFFICE_PATH` in `.env` to its `soffice.exe`.
6. From the project folder run:

   ```powershell
   npm install
   npm run dev
   ```

7. Open <http://localhost:5173>. Use **Continue with Google** to create or open your workspace. The API listens on port 3001; `GET /api/health` checks its database connection.

For QR-code joining from phones on the same Wi-Fi, Vite listens on the local network and PollRoom selects a LAN address automatically. If that address is not reachable, set `PUBLIC_APP_URL` in `.env` to the machine's reachable URL (for example `http://192.168.1.25:5173`). Allow the development server through Windows Firewall. For production, set this to the public HTTPS application URL.

## Deploy on a public domain

- Point your domain to a host that runs this Node app and has a reachable PostgreSQL database.
- Set production environment variables for `DATABASE_URL`, `DATABASE_SSL`, `PORT`, `CLIENT_ORIGIN` (your exact HTTPS origin), `PUBLIC_APP_URL` (the public HTTPS app URL), `GOOGLE_CLIENT_ID`, `LIBREOFFICE_PATH` if needed, and a persistent secret `SESSION_SECRET`.
- Add the production HTTPS origin to the Google OAuth client's Authorized JavaScript origins.
- Build and start the app with `npm run build` and `npm start`. The API serves the built public homepage and frontend from the same origin. Configure HTTPS at your hosting provider/reverse proxy.
- Do not publish `.env` or use development credentials. Review privacy, abuse controls, backups, rate limits, file retention, and production authentication settings before opening access publicly.

## Supported MVP workflows

- Public landing page and Google sign-in.
- Dashboard with separate Poll/Survey and Quiz collections. Polls and surveys use the same question flow; deleting an item archives it while preserving its session history and results.
- Results history is split into Poll/Survey and Quiz tabs. The global Results navigation button is removed; ended sessions open their own report from Recent sessions.
- Import PDF, PowerPoint, and Word files (20 MB maximum). PDFs are presented page-for-page. LibreOffice converts Office formats into PDF pages for the viewer; it is required for all Office extensions. Animations and interactive embedded media are not preserved, and conversion can vary if fonts or linked assets are unavailable on the server.
- Live document slides use the existing PDF.js viewer with zoom, fit-width/fit-page, fullscreen, and page status controls. Presenter page navigation updates the shared session slide through Socket.IO; participant viewers follow that page and their zoom/fullscreen settings remain local.
- The dashboard keeps Poll/Survey, Quiz, and Presentation libraries separate. The Presentations area supports PDF, Word, and PowerPoint upload, editing, and live launch.
- Configure multiple-choice quizzes with a correct answer, timer, and maximum points. Correct answers score more when answered faster; answers are accepted once per participant per question.
- Bulk-create one poll/quiz contest containing up to 100 questions by pasting one pipe-separated question per line or uploading a CSV. The dashboard provides downloadable sample CSV files; quiz rows must include a correct answer matching an option.
- Session reports show each participant's answer for every poll/quiz question. Quiz reports highlight the configured correct answer and mark each participant response as correct or incorrect.
- Join by QR code or six-digit code without sign-in; participants must enter a display name.
- Session navigation, pause/resume, lock/unlock, end-session, and results.

## Before launch

- The testimonial cards on the landing page are explicitly marked sample placeholders. Replace them with approved, accurate customer quotes before making endorsement claims.
- Google sign-in requires a Google OAuth client ID. The demo database seed is not a production account.
- Apply the latest `database/schema.sql` to the same database named in `DATABASE_URL` after updating this version. It adds the PDF storage, participant names, quiz timing, score columns, presentation themes, and item categories. An authentication failure usually means that the PostgreSQL role/password in the connection string does not match the role used by the database.
- Install LibreOffice on the API host for all Word/PowerPoint imports. Without it, Office uploads return an actionable install error instead of presenting a text-only approximation.
- The editor manages multiple poll or quiz questions in one contest, including reorder/delete and presentation-wide font, text-size, and color-palette settings.
- The MVP does not include billing, trials, SSO, tenant-admin tooling, broad file sanitization, content moderation, data-export/deletion workflows, PDF/Excel exports, or high-scale load testing. Do not treat it as production-compliant until these are addressed.
