# PollRoom MVP

PollRoom is a responsive audience-engagement MVP. The public homepage is served at `/`; presenters sign in with Google, create a poll or import a document, and start a live session. Participants join without an account using a display name and six-digit code or QR link. Results and presenter controls update over Socket.IO.

## Stack

- React 18, TypeScript, Vite, Tailwind CSS
- Node.js, Express, PostgreSQL, Socket.IO
- Google Identity Services / Google ID-token verification
- PDF.js document rendering and LibreOffice conversion for office documents, presentations, and spreadsheets

## Local setup (Windows PowerShell)

1. Create a PostgreSQL database and make sure its login role can connect to it.
2. In pgAdmin, open the target database's Query Tool and execute `database/schema.sql`, followed by `database/001_proposals_subscriptions.sql`. The numbered migration is additive and safe to rerun; it preserves existing Reviews data.
3. Copy `.env.example` to `.env`. Set `DATABASE_URL` to your PostgreSQL role, password, host, port, and database name. URL-encode special characters in the password. Set a persistent, randomly generated `SESSION_SECRET` (for example, generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`).
4. Create an OAuth 2.0 **Web application** client in Google Cloud Console. Add both `http://localhost:5173` (Vite development) and `http://localhost:3001` (the API serving the built app) under **Authorized JavaScript origins**, then put its client ID in `GOOGLE_CLIENT_ID`. Google checks the origin of the page currently open in your browser, so register any other host/port you use as well. This is separate from **Authorized redirect URIs**.
5. To upload Office/OpenDocument files and spreadsheets, install LibreOffice on the machine running the API. PDF, image, and text/code uploads do not need LibreOffice. On Windows, PollRoom automatically checks the standard Program Files locations; if LibreOffice is installed elsewhere, set `LIBREOFFICE_PATH` in `.env` to its `soffice.exe`.
6. From the project folder run:

   ```powershell
   npm install
   npm run dev
   ```

7. Open <http://localhost:5173>. Use **Continue with Google** to create or open your workspace. The API listens on port 3001; `GET /api/health` checks its database connection.

## Proposals, trials and Razorpay

- After sign-in, users without an active plan see a choice of a 30-day free trial or the ₹499/month Premium plan. Starting the trial creates a PostgreSQL `trialing` subscription without payment details; choosing Subscribe Now opens Razorpay checkout. Trial or subscription access is granted only after server-side status validation and verified provider webhooks. Successful activation proceeds to dashboard selection.
- Dashboard selection sends Reviews to the new `/reviews` feedback overview and Proposals Dashboard to `/proposals/home`. The Reviews overview reads existing polls, quizzes, sessions and responses; `/app` (Polls & Quizzes) and `/presentations` remain available and unchanged. Settings lets an eligible account switch the selected dashboard without moving or deleting existing data.
- Proposal drafts, categories, questions, recipients, answers, response decisions, comments and in-app notifications are stored in PostgreSQL. Proposals support a public share URL or per-recipient invite links, question types (single/multiple choice, yes/no, short/long answer, 1–5 rating and date), response editing controls, QR codes, CSV export and response analytics.
- The migration seeds PollRoom Premium with Reviews + Proposals at INR 499/month (49,900 paise). The backend enforces this amount and currency for trial and paid subscription setup. Razorpay provisions its remote monthly plan when the user explicitly chooses Subscribe Now or purchases after trial expiry, and stores the provider price snapshot.
- Add Razorpay **test-mode** values to `.env` before accepting payments: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET`. Configure the Razorpay webhook URL as `https://<your-public-host>/api/billing/razorpay/webhook` and subscribe to the subscription authorization/activation/charge/halt/cancel/completion events and payment captured/failed events. Webhook delivery requires a public URL; Razorpay does not deliver directly to localhost. The endpoint verifies the HMAC over the raw request body and de-duplicates event IDs. Subscription access is activated only from a verified provider webhook, not a browser success callback.
- A first-time trial requires no payment method, does not create a Razorpay subscription and does not charge the user. It is recorded once in `trial_history` with a 30-day end date. After the trial expires, access is gated until the user explicitly purchases the monthly plan through Razorpay's hosted payment details form. Users may also choose the paid plan immediately instead of taking a trial. Failed payments retain the user's data and can be retried through Razorpay. Current billing-period dates are recorded from verified subscription events.
- Email invitations currently open the user's configured email application with the recipient-specific link prefilled; this repository has no SMTP/email provider configured. Proposal and subscription notifications are in-app. Trial-ending and proposal-expiry reminders are generated when an authenticated dashboard/status request occurs; this MVP does not run a background notification scheduler.
- Plan amounts or currencies must not be changed after Razorpay provisioned a remote plan. To change price, create a new plan row or clear the old row's `razorpay_plan_id`, `razorpay_plan_amount_minor` and `razorpay_plan_currency` so the next authorization provisions a new Razorpay plan. Existing subscriptions remain linked to the original Razorpay plan.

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
- Uploads are limited to 20 MB and checked against file signatures/package contents. Supported documents: PDF, DOC/DOCX, RTF, ODT. Presentations: PPT/PPTX, ODP. Spreadsheets: XLS/XLSX, ODS, CSV. Images: PNG, JPG/JPEG, GIF, WEBP, SVG. Text/source: TXT, Markdown, HTML/HTM, XML, JSON, and the source extensions exposed by the upload picker.
- PDF files render with PDF.js. Word files are converted to PDF by LibreOffice, rendered as one image per page in a generated PowerPoint deck, then converted to a PDF rendition of that deck for the existing viewer. The original Word file and generated PowerPoint are retained; the toolbar provides downloads for both. PowerPoint, OpenDocument, and spreadsheet formats are converted by LibreOffice and rendered with PDF.js. Spreadsheets export one large PDF page per worksheet, with worksheet names selectable in the presenter toolbar and synchronized to participants.
- Images render from the uploaded original and preserve their aspect ratio; GIF animation is retained. Text, code, HTML, XML, JSON, and Markdown are shown as safe, monospace source (HTML is not executed). PDF/document/spreadsheet pages have zoom, fit, fullscreen, page navigation, and download controls; Word presentations also provide the generated PowerPoint and original Word file. Images and text have zoom, fullscreen, and original download controls.
- Presenter page/sheet navigation updates the shared session slide through Socket.IO. Participants follow the presenter and have independent local zoom/fullscreen controls.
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
- Install LibreOffice on the API host for DOC/DOCX, RTF, ODT, PPT/PPTX, ODP, XLS/XLSX, ODS, and CSV conversion. Without it, those uploads return an actionable installation error rather than presenting a text-only approximation.
- Word-to-PowerPoint page rendering uses PDF.js and `@napi-rs/canvas`; these dependencies install with npm. Word documents are limited to 250 pages per generated deck and 100 MB per resulting PowerPoint file.
- Apply `database/schema.sql` to add original-file retention and render metadata to `presentation_files`. Existing uploads remain viewable from their saved PDFs; original downloads are only available for files uploaded after this migration.
- LibreOffice conversion is static and can differ from Microsoft Office when fonts, linked assets, or unsupported features are missing. Animations, macros, and interactive embedded media are not preserved. Generated Word PowerPoint slides use lossless PNG page images to preserve the Word page appearance; slide text is not editable, and image resolution is capped at 2x page scale. Spreadsheets are read-only PDF renderings: formulas are shown as calculated by LibreOffice, and very large worksheets may be slow or reduced in raster sharpness when zoomed. Text/code/Markdown are displayed as source, without syntax highlighting or Markdown preview. SVG files are displayed as images; HTML is deliberately not executed.
- The editor manages multiple poll or quiz questions in one contest, including reorder/delete and presentation-wide font, text-size, and color-palette settings.
- The proposal subscription integration requires live Razorpay credentials, a configured price row and a publicly reachable webhook endpoint; no live payment or end-to-end Razorpay sandbox authorization was possible without account credentials. Email delivery, background notification scheduling, SSO, tenant-admin tooling, broad file sanitization, content moderation, data-export/deletion workflows, PDF/Excel exports, and high-scale load testing are not included. Do not treat this MVP as production-compliant until these are addressed.
# PollRoom
