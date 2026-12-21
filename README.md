# Search Modifiers — Agency Client Reporting Portal

Single-tenant portal for one SEO / ORM / social-media agency: the team authors
monthly client reports; clients read published dashboards. No open signup —
every account originates from an admin invite.

**Stack:** React 19 · Vite 7 · Tailwind 4 · react-router-dom 7 · Supabase
(auth + Postgres) · Vercel serverless functions

## Roles

| Role | Scope |
|---|---|
| `super_admin` | Whole agency — clients, team, audit log, metric definitions, DevOp portal |
| `team_admin` | Assigned clients only — authors reports, sets targets/objectives, invites clients |
| `client` | Read-only dashboard of their own published reports |

## Architecture

- `src/` — React SPA. Signs in through Supabase (anon key only); every data
  call goes through the API with the session JWT as a Bearer token.
- `api/router.js` — **the only** Vercel serverless function. Vercel's Hobby
  plan caps a deployment at 12 functions and this app has 17 API routes, so
  `vercel.json` rewrites `/api/:route → /api/router?route=:route` and the
  router dispatches to the handlers in `server/`. Do not add files to `api/`.
- `server/` — API handlers. They run with the service-role Supabase key, so
  all real access control is the per-handler role checks; RLS on every table
  (migrations 0001/0004/0007) is defense-in-depth against direct anon-key
  PostgREST access.
- `supabase/migrations/` — authoritative schema, applied in numeric order
  (0001–0008) via the Supabase CLI or SQL editor.
- Client URLs use readable slugs (`/app/clients/acme-corp/dashboard`, editor
  at `/app/clients/acme-corp/reports/42/edit`). Slugs are the only URL
  identifier — numeric ids remain the internal key inside API bodies. Nothing
  redirects: no pre-slug links were ever shared (migration 0008).
- `scripts/copy-source.js` — runs as part of `npm run build`; copies the
  source into `dist/_source` so the super-admin-only DevOp portal (`/devop`)
  can browse and download it in production. The `/_source/* → /404` redirect
  in `vercel.json` is what keeps that copy from being served publicly — it is
  load-bearing, do not remove it.

## Local development

1. `npm install`
2. Copy `.env.example` to `.env.local` and fill in your Supabase values.
3. Run `vercel dev` — serves the SPA **and** the `/api/*` functions with the
   local env. `npm run dev` alone starts the Vite UI only; API calls will
   fail without a backend.

## Scripts

| Command | Does |
|---|---|
| `npm run dev` | Vite dev server (UI only) |
| `npm run build` | Production build + copies source to `dist/_source` |
| `npm run preview` | Preview the production build |
| `npm run lint` | ESLint over all js/jsx |

## Deployment (Vercel)

1. Set environment variables in **Vercel → Settings → Environment Variables**.
   Required: `SUPABASE_SERVICE_ROLE_KEY`. On a fresh database, also set
   `BOOTSTRAP_SUPER_ADMIN_EMAIL` once (then remove it). The public Supabase
   values also live in `vercel.json` because they are inlined into the client
   bundle by design.
2. Run migrations 0001–0008 against the Supabase project — immediately
   before deploying: 0008 makes `slug` NOT NULL, so client creation on the
   previous code version would fail in the gap between migration and deploy.
3. Create two **public storage buckets** (Supabase dashboard → Storage →
   New bucket → Public for each): `logos` (client company logos) and
   `report-images` (before/after page-work screenshots). No migration creates
   them; without them the respective uploads fail at runtime.
4. In the Supabase dashboard → **Authentication → URL Configuration**, set the
   Site URL to the production origin and add it to **Redirect URLs** (plus
   `http://localhost:5173` for development). Password-reset emails only carry
   a working link for allowed origins — reset flows silently break otherwise.
5. Deploy. The `vercel.json` rewrites (`/api/:route`, SPA fallback) and the
   `/_source` redirect must stay intact.

Email (invites, password resets, publish notices) goes through Resend when
`RESEND_API_KEY` is configured; without it the console shows temp passwords
on-screen for manual sharing. Note Resend's default `onboarding@resend.dev`
sender only delivers to addresses verified in your Resend account — set
`RESEND_FROM` to a verified-domain address for real traffic.

## Operator utilities

- `scripts/set-password.js <email> '<password>'` — sets a user's password
  directly (needs `SUPABASE_SERVICE_ROLE_KEY` in the environment). Use it for
  lockout recovery when no email service is configured. Super-admin passwords
  cannot be reset from the app console; this script and the sign-in page's
  "Forgot password?" link are the recovery paths.

## Further documentation

- `FEATURES.md` — role-based feature inventory and route access table.
- `BUGS.md` — the 2026-09 security/bug audit and its remediation status
  (historical artifact; kept for traceability).