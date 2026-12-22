# Project context (handoff log)

Read this first in a new session. Append a dated entry under **Log** after each work session.

## Project
- LMS for Aadi Technology. Express + TypeScript server (`server/`), React + Vite client (`client/src/`), Postgres via Drizzle (`shared/schema.ts`).
- Run: `npm run dev` (port 5000). Second launch entry `lms-dev-5001` in `.claude/launch.json` runs on 5001 (`PORT=5001`).
- Server is `tsx` without watch: restart it after server edits.
- `.env` holds DB, session secret, Razorpay **test** keys (`rzp_test_`), `WHATSAPP_GROUP_LINK`. Never commit `.env`.

## Feature in progress: paid packages (Razorpay)
- Flow: `/checkout/:slug` → sign up / log in → `POST /api/checkout/orders` (price from DB) → Razorpay pop-up → `POST /api/checkout/orders/verify` (signature + payment fetched server-side, auto-capture) → order `paid`, courses enrolled → `/checkout/success/:id` with WhatsApp link.
- Files: `server/payments.ts`, `client/src/pages/checkout.tsx`, schema tables `packages`, `package_courses`, `orders`; routes wired in `server/routes.ts` + `client/src/App.tsx`.
- Access expiry: `enrollments.access_expires_at` (null = no expiry, e.g. admin-assigned). `storage.getEnrollmentsByUser` hides expired. Re-buying extends expiry and keeps progress. Admin re-assigning an expired course clears the expiry.
- Scripts: `npx tsx scripts/seed-packages.ts` (5 sample packages + placeholder courses), `npx tsx scripts/migrate-checkout.ts` (does all column/table changes; already applied locally, run once on any other DB; replaced the two old migrate-*.ts scripts, deleted).
- Test buyer login is in the header comment of `scripts/seed-packages.ts`; its mobile was changed to `9000090000` (Razorpay rejects `9876543210`).
- Testing payments: Test Mode QR can't be paid by real UPI apps. Use Netbanking → any bank → **Success** in the pop-up, or UPI ID `success@razorpay`.

## Status
- Done and tested: package APIs, validation, 401/404/400 checks, forged signature rejected, expiry hide/403, full test payment via netbanking (order paid, course enrolled with 30-day expiry).
- Admin page **Packages & Transactions** at `/admin/packages` (sidebar link): `client/src/pages/admin/packages.tsx`. Packages tab: list with status/sales, create/edit dialog (price in ₹, original price, access days, sale dates, highlights, courses, on/off), copy/open checkout link. One package = one course (agreed with colleague): form starts with a Course dropdown that fills name/link/description; API takes `courseId` (single), admin list returns `courseId`; `package_courses` table kept (one row). Courses themselves are created in Academics → Courses (colleague's feature). Required fields: course, name, link, price, original price (> price), video hours, course duration days. Description max 250 words (counter in form, enforced by API). Sale start/end = window when buyers can pay. Transactions tab (was Orders): month + status filter, search, paid totals for selected month. Video hours + course days also shown on checkout page. API in `server/payments.ts`: `GET/POST /api/admin/packages`, `PUT /api/admin/packages/:id`, `GET /api/admin/orders` (admin only, own tenant). No delete: switch a package off instead. Tested (API + browser). Not committed yet.
- Local test admin: `npx tsx scripts/seed-test-admin.ts` (login in its header). Local only.
- Checkout work merged into local main (12db57c). Not pushed to origin (colleague repo Codewithash27/LMS-AADI).

## Next steps (in order)
1. Webhook done and tested (commit pending). Push / PR only when the user says so (origin is a colleague's repo).
2. Go-live checklist: colleague merges + deploys; run ONE script on live DB: `npx tsx scripts/migrate-checkout.ts` (creates packages/package_courses/orders + indexes, adds the 3 new columns, checks enrollments unique index; one transaction, safe to re-run; do NOT use db:push) (NEVER run seed-packages.ts on live: live LMS already has real courses with modules/videos; create packages via admin page picking real courses); Razorpay account already exists (check Live Mode keys + website domain registered); live keys + live webhook on server .env only; ₹1 real test then refund.
3. Real courses/modules/videos already exist on the live LMS (local ones are placeholders). On live: create packages in admin page, set real `WHATSAPP_GROUP_LINK`.
4. DONE (pop-up): Landing page "Buy" buttons → `/checkout/<slug>` (packages list API: `GET /api/checkout/packages`).
5. DONE: My Courses shows access end date (amber + Renew in last 7 days) and an "Access ended" section with Renew -> /checkout/<slug>. API `GET /api/checkout/my-access` (time-limited enrollments only; renewSlug = package they bought if on sale, else any on-sale package with the course).
6. Before going live: switch to `rzp_live_` keys in production `.env` only.
7. **REMIND USER before go-live / before submitting lms.aaditechnology.com to Razorpay:** fill `LANDING_URL` in `client/src/pages/checkout.tsx` (footer policy links, anchors #terms #privacy #refund; landing page sections need those ids), commit, deploy. Footer code is added but uncommitted and hidden while LANDING_URL is empty. Optional: add support email/phone line to the footer.

## Razorpay webhook (built 2026-12-17)
- Endpoint: `POST /api/payments/razorpay-webhook` (server/payments.ts, `handleWebhookEvent`). Signature checked with `RAZORPAY_WEBHOOK_SECRET` (in .env; local test value already generated) over the raw body (`server/index.ts` keeps rawBody only for this path).
- Events used: `payment.captured`, `order.paid` -> mark paid + unlock; `payment.authorized` -> capture then unlock (if auto-capture off); `payment.failed` -> mark failed; `refund.processed` -> full refund marks order refunded and expires access (unless another paid order covers the course); partial refund keeps access. Everything idempotent.
- Tested locally with signed fake events (11 checks) AND with real Razorpay test-mode events via ngrok on 2026-12-17: tab closed before success -> order 14 Paid by webhook; dashboard full refund -> Refunded + access locked (refund.processed arrives ~30s after refund). Razorpay test webhook currently points at a temporary ngrok URL (changes each ngrok restart; update it in dashboard).
- Setup to test for real (test mode):
  1. Install ngrok (`winget install ngrok.ngrok`), sign up free at ngrok.com, run `ngrok config add-authtoken <token>`.
  2. With server on 5001: `ngrok http 5001` -> copy the https forwarding URL.
  3. Razorpay dashboard, Test Mode ON -> Account & Settings -> Webhooks -> Add: URL `<ngrok-url>/api/payments/razorpay-webhook`, secret = RAZORPAY_WEBHOOK_SECRET from .env, events: payment.authorized, payment.captured, payment.failed, order.paid, refund.processed.
  4. Pay with UPI `success@razorpay`, close tab before success page -> order should still become Paid. Refund it in dashboard -> order Refunded, course gone.
- Live later: add a second webhook in Live Mode pointing to the real https domain, with its own secret in the live server's .env.

## Known quirks
- `enrolled_at` (DB `now()`) and JS-set timestamps (`paid_at`) differ by the timezone offset (timestamps without time zone). Pre-existing app-wide. Visible in admin Orders: unpaid orders' times (from `created_at`) show ~5.5 h ahead; paid times are correct.
- Another chat's server may hold port 5000; use 5001.

## Log
- 2026-12-17: Reviewed checkout code; added enrollment access expiry + migration; fixed Razorpay phone prefill (+91); tested API and a full test-mode netbanking payment end to end. Wrote this file.
- 2026-12-17: Committed checkout work as 7184bb6 on feature/razorpay-checkout.
- 2026-12-17: Fast-forwarded local main to 12db57c. Not pushed.
- 2026-12-17: Built admin Packages & Orders page + admin API; added scripts/seed-test-admin.ts; tested API (11 checks) and UI. Uncommitted.
- 2026-12-17: Added packages.video_hours + course_duration_days (migration run), required-field validation, 250-word description limit, renamed Orders→Transactions with month filter. Tested API (7 checks) + UI. Uncommitted.
- 2026-12-17: Package form now picks ONE course from a dropdown (was checkboxes); API courseIds→courseId. Tested API (no/bad course rejected, create/update) + UI. Uncommitted.
- 2026-12-17: Committed admin page (a56389d). Built Razorpay webhook (paid/failed/refund), tested with signed local events. Uncommitted. Next: user sets up ngrok + test-mode webhook to test with real events.
- 2026-12-17: Real test-mode webhook test passed (paid with tab closed; refund locks access).
- 2026-12-17: Student side: access end dates + Renew on My Courses (grid + list), tested as test buyer. Uncommitted.
- 2026-12-17: Go-live facts: user doesn't know where live LMS is hosted (asking colleague, colleague deploys). Razorpay can likely generate live keys; LMS site NOT yet registered in Razorpay. Landing page not hosted yet -> will be on Hostinger; Buy -> our pop-up -> LMS /checkout/<slug>. WhatsApp link pending from mentor. Proposed next: embeddable pop-up snippet (needs CORS for landing domain on GET /api/checkout/packages), deployment note, PR.
- 2026-12-17: Landing page Buy pop-up built: `client/public/embed/checkout-popup.js` (served at `<LMS>/embed/checkout-popup.js`), example for Hostinger in `docs/landing-popup-example.html`. Usage: script tag with data-lms + `data-aadi-buy="<slug>"` on buttons (or `window.AadiCheckout.open(slug)`). Loads live package from `GET /api/checkout/packages/:slug`; CORS only for origins in `CHECKOUT_ALLOWED_ORIGINS` (.env; local = http://localhost:5500). Pay now -> `<LMS>/checkout/<slug>`. Shadow DOM so landing page styles don't clash; bottom sheet on phones. Tested cross-origin (desktop + mobile, missing package, Esc, disallowed origin gets no CORS). Uncommitted.
- 2026-12-17: Pop-up DESIGN is placeholder; user will decide final design later (all styles are in the `css` string at top of checkout-popup.js; data/behaviour stay).
- 2026-12-17: Fixed package form autofill: choosing/switching course replaces name/description if empty or still auto-filled (hand-typed kept); link follows the name for new packages, never auto-changes for saved ones. Uncommitted (with pop-up).
- 2026-12-17: Added scripts/migrate-checkout.ts (replaces db:push + the 2 migrate-*.ts for deploy). Tested on fresh DB like origin/main: run twice OK, structure identical to local (57 columns/indexes), existing rows kept, duplicate enrollments -> stops and changes nothing. Uncommitted.
- 2026-12-17: Transactions filter is now Year (years with data + current) and Month (all 12, enabled after a year is picked); totals follow the period. Uncommitted.
- 2026-12-17: Year dropdown: no 'All years'; lists 2 years back (or oldest transaction) to next year, defaults to current year; Month always enabled. Uncommitted.
- 2026-12-17: Added 'All years' back at top of Year dropdown (default stays current year; Month disabled with All years). Uncommitted.
- 2026-12-17: Year dropdown now All years + oldest (2024) up to 10 years ahead (2036), oldest first. Type-checked; not re-checked in browser (page was reloading). Uncommitted.
- 2026-12-18: Pop-up restyled to match the real landing page (navy header, teal-green CTA, Space Grotesk/Inter, fact tiles for hours/duration/access, steps, Razorpay trust line, optional data-whatsapp link). Wired copy of landing page: docs/landing-page/aadi-technology.html (SLUG array + data-aadi-buy on both Enroll Now buttons, WhatsApp href kept as fallback, script tag with YOUR-LMS-DOMAIN placeholder). Original landing file: Downloads/aadi-technology 1.html. Local SQL package filled with landing data (24h, 10 days). Tested desktop + mobile. Uncommitted.
- 2026-12-18: Year filter is now a YearPicker (‹ › arrows + type any 4-digit year, no limit) plus an 'All years' button; replaces fixed 2024-2036 dropdown. Tested. Uncommitted.
- 2026-12-18: Live LMS = https://lms.aaditechnology.com (hosted on Coolify). Filled into docs/landing-page/aadi-technology.html script tag. Checked live: /embed/checkout-popup.js and /api/checkout/* return the app HTML, i.e. live LMS does NOT have our code yet (needs PR merge + deploy + migrate-checkout.ts + .env incl CHECKOUT_ALLOWED_ORIGINS=<landing https address>). Landing page address still unknown. Uncommitted.
- 2026-12-18: Transactions Year filter is now a plain dropdown (All years, 2025-2030, default current year; Month disabled with All years), old YearPicker removed. Landing page copy: pop-up removed, Enroll Now = direct links to `<LMS>/checkout/<slug>` (CHECKOUT_ALLOWED_ORIGINS no longer needed; checkout-popup.js kept in repo). Added docs/STAGING-SETUP-AND-TESTING.md (env vars, webhook, test steps). Staging address not known yet.
- 2026-12-18: Pushed branch feature/razorpay-checkout-v2 to origin (repo now aadiTechnology/LMS-AADI). Deleted old migrate-enrollment-expiry.ts and migrate-package-details.ts (superseded by migrate-checkout.ts). Word guide docs/Paid-Packages-Guide.docx made for Teams (untracked). PR not opened yet.
- 2026-12-18 to 12-21: Merged all to main (latest 043e617): checkout, Aadi logo in checkout header, mixed-case username login fix. Staging = https://lmsstage.aaditechnology.com (Coolify), migrate-checkout.ts run there, packages created. Webhook added in Razorpay Test Mode. Switched to NEW Razorpay account: only env vars change (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, all 3 from same account, redeploy after). Mismatched keys show 502 "Could not reach the payment gateway" (real reason only in server log). Full staging test with new test keys passed (user confirmed 2026-12-21). Added requirements.md (root + docs/), written from code only. Live LMS (lms.aaditechnology.com) does NOT have the code yet (checked 12-21). Razorpay: only www.aaditechnology.com approved; add lms.aaditechnology.com after live deploy (24-48h). Live keys not generated yet (skip IP whitelist at first). Don't commit docs/staging.env.example (holds old test keys).
- 2026-12-22: Added Excel/CSV Export on Transactions tab (6ef2812). Built checkout email magic-link sign-up (30723f5): `server/mailer.ts`, routes `/api/checkout/email-link` (POST, GET /:token) + `/api/checkout/register` (needs token), table `email_verifications` (rerun `migrate-checkout.ts`), 30 min single-use hashed tokens, rate limits. Env (same names as aadiTechnology/identity repo): SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, APP_BASE_URL (required in prod). Dev with no SMTP_HOST prints the link in the server console. Plan: reuse Identity's Brevo SMTP (values only in its Coolify env; colleague copies them, ideally a new SMTP key). Not yet tested with real Brevo. Staging TODO: colleague sets 5 SMTP vars + APP_BASE_URL, runs migrate, redeploys.
