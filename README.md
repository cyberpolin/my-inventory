# myInv

Local-first warehouse inventory app with optional paid cross-device sync.

## Stack

- Next.js
- Express
- Tailwind CSS
- localStorage for persistence
- Cloudinary for image storage and sync file storage

## Commands

```bash
npm install
npm run dev
npm run dev:api
npm run dev:all
```

`npm run dev` starts the web app on port `3000`.

`npm run dev:api` starts the separate Express API on port `4000`.

`npm run dev:all` starts both services in parallel.

## Environment variables

For local development, create `apps/web/.env.local` with:

```bash
NEXT_PUBLIC_API_URL=http://localhost:4000
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
CLOUDINARY_API_FOLDER=
```

Create `apps/api/.env` or export the same variables before starting the API, plus:

```bash
API_PORT=4000
WEB_ORIGIN=http://localhost:3000
API_PUBLIC_URL=http://localhost:4000
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=http://localhost:4000/auth/google/callback
PAYPAL_ENV=sandbox
PAYPAL_CLIENT_ID=
PAYPAL_CLIENT_SECRET=
CLOUDINARY_SYNC_FOLDER=myinv-sync
```

For Google OAuth, create a Web application credential in Google Cloud and register:

```bash
Authorized redirect URI: http://localhost:4000/auth/google/callback
Authorized JavaScript origin: http://localhost:3000
```

In production, set `WEB_ORIGIN` and `GOOGLE_REDIRECT_URI` to the deployed domains and register those exact values in the Google OAuth client.

For PayPal, create a REST app in the PayPal developer dashboard and use the sandbox credentials locally. `API_PUBLIC_URL` must be the public API base URL that PayPal redirects back to after approval.

`WEB_ORIGIN` can be a comma-separated allowlist, for example:

```bash
WEB_ORIGIN=http://localhost:3000,https://myinv-web-production.up.railway.app
```

The web app uploads tool images through Next.js. The Express API stores per-user inventory database JSON snapshots in Cloudinary under:

```bash
<CLOUDINARY_SYNC_FOLDER>/<user-email-slug>/latest
<CLOUDINARY_SYNC_FOLDER>/<user-email-slug>/history
```

For Vercel, add the `CLOUDINARY_*` variables and `NEXT_PUBLIC_API_URL` in the project dashboard under `Settings > Environment Variables`.

## Vercel deployment

- Framework preset: `Next.js`
- Root directory: repo root `/`
- Install command: `npm install`
- Build command: `npm run build`
- Output directory: leave empty

If `CLOUDINARY_*` variables are missing in production, the app will render a full-screen misconfiguration message instead of a broken upload flow.

## Railway API deployment

Deploy `apps/api` as its own Railway service.

- Root directory: `apps/api`
- Builder: `Nixpacks`
- Start command: `npm start`
- Healthcheck path: `/health`

Set these Railway variables:

```bash
PORT=4000
WEB_ORIGIN=https://your-web-app-domain.com
API_PUBLIC_URL=https://your-api-domain.up.railway.app
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=https://your-api-domain.up.railway.app/auth/google/callback
PAYPAL_ENV=sandbox
PAYPAL_CLIENT_ID=
PAYPAL_CLIENT_SECRET=
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
CLOUDINARY_SYNC_FOLDER=myinv-sync
```

Notes:

- Railway provides `PORT`; the API now honors it automatically.
- If Railway provides `RAILWAY_PUBLIC_DOMAIN`, the API can derive `API_PUBLIC_URL`, but setting it explicitly is safer for OAuth and PayPal callbacks.
- The local `db.json` file is ephemeral on Railway unless you attach a volume or replace it with a real database. Current sessions/logs will reset on redeploy without persistent storage.

## Features

- Add tools with hobby, box, description, and image
- Search by tool name, hobby, description, or box
- Filter by hobby
- Export inventory as JSON
- Import inventory from JSON
- Local-first persistence via browser localStorage
- Visible trash flow with restore
- Visible app version badge
- Real Google OAuth login through the Express API
- Real PayPal checkout approval/capture for the annual $10 sync unlock
- Manual push/pull sync through the separate Express API
- User-scoped sync logs for auth, billing, and Cloudinary sync activity
