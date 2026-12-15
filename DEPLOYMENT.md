# SmartAir Deployment

SmartAir uses a React/Create React App frontend on Firebase Hosting and a Node.js/Express backend on Render. Firebase project: `smartair-578a1`.

- Production website: `https://smartair-578a1.web.app`
- Production backend: `https://smartair-backend-ivxv.onrender.com`

These are deployment notes only. They do not deploy services or modify Firebase resources.

## Render backend

Configure the Render service with the `server` directory as its Root Directory and use its Dockerfile. The Docker image uses Node.js 24 and listens on the `PORT` supplied by Render. The backend health endpoint is `GET /healthz` and returns only `{"status":"ok"}`.

Set these Render environment variables using the deployment's approved values:

- `FIREBASE_PROJECT_ID=smartair-578a1`
- `FIREBASE_SERVICE_ACCOUNT_PATH` to the mounted path of a Render Secret File containing the Firebase Admin service account
- `CLIENT_ORIGIN=https://smartair-578a1.web.app` (or `CLIENT_ORIGINS` with an explicit list of allowed origins)
- `DEVICE_OFFLINE_TIMEOUT_MS`
- `ALERT_WORKER_ENABLED=false`
- `SMARTAIR_AI_PROVIDER`
- `SMARTAIR_AI_MODEL`
- `SMARTAIR_AI_API_KEY` as a Render secret environment value
- `SMARTAIR_REPORT_MAX_DATE_RANGE_DAYS`
- `SMARTAIR_REPORT_MAX_READINGS`
- `SMARTAIR_REPORT_DAILY_LIMIT`
- `SMARTAIR_REPORT_COOLDOWN_MS`
- `SMARTAIR_REPORT_RESERVATION_TTL_MS`

Never commit the service-account file, its contents, or the AI key. Firebase Admin loads the Secret File through `FIREBASE_SERVICE_ACCOUNT_PATH`; do not place credentials in the Docker image or frontend build variables. The container defaults `ALERT_WORKER_ENABLED` to false; keep it explicitly false.

Report daily usage is bucketed by UTC day when a reservation is acquired. Successful-generation cooldowns are measured from commit time and remain active across midnight. Limits and active reservations are enforced transactionally across instances; expired reservations are reclaimed after the configured reservation TTL.

## Firebase Hosting frontend

`firebase.json` serves `client/build` and rewrites SPA routes to `/index.html`. Build with Create React App from the `client` directory:

```powershell
cd D:\CR\client
npm run build
```

Set the following CRA build-time variables in the build environment:

- `REACT_APP_API_BASE_URL=https://smartair-backend-ivxv.onrender.com` (HTTPS required for production)
- `REACT_APP_API_TIMEOUT_MS`
- `REACT_APP_FIREBASE_API_KEY`
- `REACT_APP_FIREBASE_AUTH_DOMAIN`
- `REACT_APP_FIREBASE_PROJECT_ID=smartair-578a1`
- `REACT_APP_FIREBASE_STORAGE_BUCKET`
- `REACT_APP_FIREBASE_MESSAGING_SENDER_ID`
- `REACT_APP_FIREBASE_APP_ID`

Firebase Web SDK settings are public client configuration. Do not include Firebase Admin credentials or `SMARTAIR_AI_API_KEY` in the frontend bundle. An empty API URL may use localhost during development; production builds require the explicit HTTPS backend URL.

After review, Firebase Hosting can be deployed from the repository root with:

```powershell
firebase deploy --only hosting --project smartair-578a1
```

This command is provided for reference only and was not run.

## Firestore configuration

The main `firestore.indexes.json` contains the sensor-reading, module, alert, and reports-history indexes, plus the alert-evaluation TTL override. The reports composite index has been deployed and verified in production. Index deployment is separate from application startup.

The repository's current `firestore.rules` change denies direct client reads/writes for `alerts` and `alertRules`; the client uses authenticated backend APIs for those resources. Rules are not deployed by these instructions and require separate approval before production changes.

## Device firmware status

The firmware samples sensors every 2.5 seconds and schedules uploads every 120 seconds. Device authentication uses the existing `X-Device-ID` and `X-Device-Secret` headers; never document or commit a device secret.

The repository sketch and the inspected Arduino sketch do not currently have a verified Render HTTPS endpoint and trusted root CA configured; their local configuration targets private HTTP. Do not flash or use this configuration for production uploads. HTTPS-only endpoint and certificate configuration must be established and verified before firmware release. Never add an HTTP fallback or disable certificate validation.

## Release safety

Before a release, verify Render environment/Secret File configuration, the exact CORS origin, Firebase Hosting build variables, Firestore indexes/rules, and firmware TLS configuration. A Git push may trigger a Render deployment depending on the service's auto-deploy setting. No Firebase Hosting or Render deployment, Firestore rule/index change, production data change, or firmware upload is performed by these notes.
