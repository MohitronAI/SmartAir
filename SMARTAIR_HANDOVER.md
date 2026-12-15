# SmartAir Project Handover

Prepared: 2026-12-12\
Project root: `D:\CR`\
Firmware sketch directory: `D:\ArduinoProjects\CR`

## 1. Project Overview

SmartAir is an authenticated, multi-location indoor air-quality monitoring application. ESP8266 NodeMCU modules read a DHT22 and MQ-7/MQ-9 gas sensors through an ADS1115, then send readings to an Express API. The API authenticates devices and users with separate credentials and persists application data in Cloud Firestore through Firebase Admin. The Create React App frontend uses Firebase Authentication, Firestore subscriptions for user-owned records, and authenticated backend endpoints for device readings and history.

The configured example module is `SMARTAIR-001` (`SmartAir Module 001`) at Kundan Nagar. This is project context, not evidence that the hardware or live Firestore data was verified during this handover.

## 2. Project Directory Structure

### Project root: `D:\CR`

- `README.md` - setup, API, history, status and sensor diagnostic notes.
- `.gitignore` - ignores environment files, private credential JSON patterns, build output, dependencies, logs and device secret header.
- `firestore.rules` - Firestore client access rules.
- `firestore.indexes.json` - sensor-reading, module-status and alert queue/query indexes, plus alert job TTL configuration.
- `firebase-emulator.json` - local emulator ports and rules path; Auth uses port 9199 and Firestore uses port 8788.
- `docs\firebase-setup.md` - Firebase setup notes; some service-account variable guidance is stale (see Known Bugs).
- `docs\phase-1.md`, `docs\phase-1-corrections.md`, `docs\video-review-corrections.md` - prior project notes; check against current implementation before treating them as authoritative.

### Frontend: `D:\CR\client`

- `package.json`, `package-lock.json` - Create React App scripts and locked frontend dependencies.
- `src\index.js` - application entry point and providers.
- `src\App.js` - navigation, Dashboard, Modules, Locations, Live Monitoring, Analytics, Reports, Alerts, Settings and shared UI.
- `src\App.css`, `src\Alerts.css` - application layout and alert-specific responsive styling.
- `src\context\AuthContext.js` - Firebase email/password auth, profile updates and sign-out.
- `src\context\DataContext.js` - owner-scoped module/location data, status normalization, and status-expiry timer.
- `src\services\firebase.js` - Firebase Web SDK initialization from environment variables.
- `src\services\firestoreService.js` - client Firestore reads/subscriptions and writes for locations, modules, reports and preferences.
- `src\services\backendApi.js` - authenticated backend requests, module history/raw-reading APIs, and alert/rule lifecycle APIs.
- `src\services\deviceStatus.js` - client-side status and timestamp helpers.
- `src\services\readingAnalytics.js` - date filtering, raw chart series and history transformations.
- `src\components\DeviceProvisioning.js` - owner-authenticated device provisioning UI.
- `src\*.test.js`, `src\context\*.test.js`, `src\services\*.test.js`, `src\components\*.test.js` - frontend tests.
- `src\data` currently has no files. The Phase 1 demo service was intentionally removed.

### Backend: `D:\CR\server`

- `server.js` - Express setup, middleware, rate limits, routes, status monitor and alert-worker startup.
- `config\firebase.js` - Firebase Admin initialization.
- `middleware\auth.js` - Firebase ID-token verification for user APIs.
- `routes\api.js` - authenticated user, module, location, provisioning, status, history and reading APIs.
- `routes\alerts.js` - owner-scoped alert/rule APIs and alert lifecycle actions.
- `routes\device.js` - authenticated device ingestion and Firestore transactions.
- `services\deviceSecurity.js` - device-secret hashing/verification, payload validation and sensor normalization.
- `services\alertRules.js`, `services\alertEngine.js` - canonical alert-rule validation, transactional evaluation jobs and alert lifecycle worker.
- `services\deviceStatus.js`, `services\deviceStatusMonitor.js` - status calculation, status events and offline reconciliation.
- `services\readingAggregates.js`, `services\readingHistory.js` - rollups, range parsing and history retrieval.
- `scripts\backfillReadingAggregates.js` - explicit/manual historical aggregate backfill.
- `test\alertRules.test.js`, `test\alertsApi.integration.test.js`, `test\deviceSecurity.test.js`, `test\deviceStatus.test.js`, `test\readingAggregates.test.js`, `test\deviceApi.integration.test.js` - unit and emulator integration coverage.
- `.env.example`, `.gitignore`, `package.json`, `package-lock.json` - safe variable names, ignore rules and backend dependencies.

### Firmware: `D:\ArduinoProjects\CR`

- `CR.ino` - repository ESP8266 sketch. It is not currently a complete mirror of the Arduino sketch at `D:\ArduinoProjects\CR\CR.ino`; do not assume this file matches the latest flashed firmware.
- `sketch_dec5a\sketch_dec5a.ino` - another sketch is present; determine whether it is historical before editing or compiling it.
- `.gitignore` - excludes `device_secrets.h`.
- A local `device_secrets.h` is present and excluded from source control. Secret values were not output or copied; only non-secret endpoint/TLS configuration metadata was checked. Never copy device credentials into source or documentation.

## 3. Technology Stack

Versions reported by the installed project manifests/runtime at handover:

- Frontend: React 18.3.1, Create React App / `react-scripts` 5.0.1, React Router 6.28.1, Firebase Web SDK 13.4.0, Recharts 2.15.0, Bootstrap 5.3.3 and Lucide React 0.468.0.
- Backend: Node.js v24.18.0, npm 11.16.0, Express 5.3.0, Firebase Admin 14.6.0, dotenv 18.0.10, Helmet 9.0.0, CORS 2.8.6 and express-rate-limit 8.7.5.
- Firebase CLI: 14.16.0.
- Firmware tools: Arduino IDE 2.3.11 and bundled Arduino CLI 1.6.0 are installed. Arduino AVR Boards 1.8.8 and ESP8266 core 3.1.2 are installed. The current sketch compiled on 2026-12-12 for `esp8266:esp8266:nodemcuv2`; it has not been uploaded or physically tested. The tested board profile defaults to 4 MB flash (FS 2 MB / OTA about 1019 KB), 80 MHz CPU, 115200 upload baud, lwIP v2 lower-memory, and balanced 32 KB cache + 32 KB IRAM.
- The React app uses Create React App. Do not migrate it to Vite.

Manifest ranges are not all exact installed transitive versions; use the lockfiles for those.

## 4. Hardware Details

Project hardware context identifies an ESP8266 NodeMCU ESP-12E, DHT22, MQ-7, MQ-9, ADS1115 and SSD1306 OLED.

Pin/address assumptions in `CR.ino`:

| Component | Sketch assumption |
|---|---|
| DHT22 data | ESP8266 D4 |
| I2C SDA/SCL | D2 / D1 |
| ADS1115 | I2C address `0x48`; MQ-9 on A0 and MQ-7 on A1 |
| SSD1306 OLED | I2C address `0x3C` |

These are firmware assumptions, not confirmed physical wiring. The sketch does not establish the installed sensor-module supply voltages or analog conditioning. The ADS1115 is configured with `GAIN_ONE`, and code converts ADC counts at 0.000125 V/count. Verify the ADS1115 supply, permitted input range, common ground, module analog-output range, any divider, NodeMCU logic limits, and pin mapping against the actual board and datasheets before connecting power. Do not assume a 5 V MQ breakout output is safe for the ADS1115/ESP8266 circuit.

No physical wiring inspection, electrical measurement, sensor warm-up validation, or gas calibration was performed in this session.

## 5. Firmware Implementation

- Uses WiFiManager to try saved Wi-Fi settings and create a captive setup portal if settings are unavailable. It reconnects using saved credentials on a timed loop.
- The compile-time default module ID is `SMARTAIR-001`; API URL, device secret and root CA can be configured through firmware macros/local header. Never put actual secret values in documentation or commit them.
- Uses `X-Device-ID` and `X-Device-Secret` for device authentication. The endpoint is `POST /api/device/readings`.
- Samples sensors every 2.5 seconds and attempts uploads every 120 seconds.
- Reads ADS1115 single-ended channels A0/A1, retains raw signed ADC counts, and derives voltage using the configured 0.125 mV/count scale. It does not derive ppm.
- Reads DHT22 temperature and humidity; invalid/non-finite/out-of-range values are made unavailable rather than replaced with zero.
- Shows MQ voltage/raw values and status summaries on the three-page SSD1306 display. DHT errors are shown as errors.
- The HTTPS code requires an explicit root CA and synchronized time; it does not disable TLS validation. The inspected repository and Arduino configurations currently target private HTTP and do not contain a verified Render endpoint/root CA. Do not flash or use them for production until HTTPS-only configuration is verified.
- WiFiManager retry/reconnection behavior is software-defined; sustained network, captive portal, TLS and long-duration behavior need hardware testing.
- Firmware has a fixed setup-AP password constant in source. Its value is intentionally omitted from this handover; review/configure it securely before production without changing the existing provisioning flow without approval.

### Current payload

Required identity plus nullable measurements:

- `deviceId`
- `mq9Raw`, `mq9Voltage`
- `mq7Raw`, `mq7Voltage`
- `temperature`, `humidity`
- `diagnostics` with uptime, sensor operating durations, health/fault labels, stabilization states, and separate MQ-7/MQ-9 calibration records.

No calibration is configured by default. A diagnostics-only payload receives HTTP 202 and does not create a reading or refresh connectivity. A payload containing at least one valid measurement is stored with invalid/missing independent fields as `null`.

### Pending upload recovery

- The active sketch persists each pending payload with checksums and stores upload sequence state in two verified slots. After restart, it selects the newest valid pending record and preserves its canonical `deviceId-generation-sequence` upload ID.
- HTTP 429, 5xx and 408 responses retain the pending payload for retry on the normal upload schedule. Other 3xx/4xx responses are quarantined. Automatic 409 sequence reconciliation is enabled only for TLS-validated responses; plain HTTP response data is never trusted for sequence changes.
- Serial recovery commands are newline-terminated: `RETRY_PENDING` retries the same saved payload and ID after correcting the cause; `RESYNC_UPLOAD_SEQUENCE <generation> <sequence>` loads values obtained through a trusted administrative channel; `DISCARD_PENDING` then discards the saved payload and applies the maximum of local and supplied sequence state; `FACTORY_RESET_UPLOAD_STATE` clears pending data and local sequence state, but preserves Wi-Fi and device credentials. After a reset, reconcile from the trusted backend state before discarding if the active endpoint is HTTP.
- The active sketch configuration inspected for this handover still targets private HTTP. The production backend is `https://smartair-backend-ivxv.onrender.com`, but no verified HTTPS endpoint/root CA is configured in the firmware source/config. Do not send device credentials/readings over an untrusted network or flash until this is resolved.

## 6. Backend Architecture

Production website: `https://smartair-578a1.web.app` (Firebase Hosting). Production backend: `https://smartair-backend-ivxv.onrender.com` (Render). The Render service uses the `server` directory and Dockerfile; Render supplies `PORT`. Firebase Admin on Render loads a service-account Secret File using `FIREBASE_SERVICE_ACCOUNT_PATH`. The credential contents are not documented or committed. Keep `ALERT_WORKER_ENABLED=false`.

- Express server runs on `PORT` (default 5000); Helmet, CORS, JSON body limits and per-route rate limits are configured.
- Firebase Admin initializes from `FIREBASE_PROJECT_ID` and, on Render, the mounted service-account file selected by `FIREBASE_SERVICE_ACCOUNT_PATH`. It does not read a service-account JSON value from source. Keep private credential files outside source control.
- User routes require a Firebase ID token (`Authorization: Bearer ...`) and verify module/location ownership before returning or mutating user data. Module responses omit device secret/hash fields.
- Device uploads authenticate against the unique module `deviceId` and a timing-safe comparison with its stored secret hash.
- `POST /api/device/readings` validates supported fields and diagnostics; invalid measurement fields normalize to null. Valid sensor values are retained independently. Device readings and hourly/daily metric rollups are written transactionally.
- Diagnostics are stored on the reading and the module. Diagnostics-only payloads update module diagnostics but not `lastSeenAt`.
- User APIs include module/location CRUD, one-time secret provisioning/rotation, owner-scoped raw reading pagination, history summaries and status endpoints.
- Status monitor periodically reconciles expired online modules and writes status-change evaluation jobs transactionally; status events remain available in-process as well.
- Valid device readings and diagnostics-only uploads enqueue evaluation work in the ingestion transaction without changing the existing 201/202 response contract.
- `alerts` and `alertRules` are server-managed. Authenticated owner-scoped API routes provide list/filter/summary/detail, acknowledge/read/resolve, and create/update/archive operations. Direct client Firestore access is denied.
- `alertEvaluationJobs`, `alertEvaluationStates`, and `alertActiveKeys` are server-only collections. The worker leases and retries jobs, deduplicates active alerts by rule/module, and expires completed job documents under the configured TTL policy.
- Firestore document structure currently used:
  - `locations/{locationId}`
  - `modules/{moduleDocumentId}` with owner, device, status, last-seen and diagnostics metadata
  - `modules/{moduleDocumentId}/readings/{readingId}` with sensor values, timestamp and optional diagnostics
  - `modules/{moduleDocumentId}/hourlyAggregates/{UTC-hour}` and `dailyAggregates/{UTC-day}`
  - `reports/{reportId}`, `alerts/{alertId}`, `alertRules/{ruleId}`, `userPreferences/{userId}`
  - `alertEvaluationJobs/{jobId}`, `alertEvaluationStates/{ruleModuleKey}`, `alertActiveKeys/{ruleModuleKey}` (server-only)
- Older root-level `sensorReadings` rules/index entries remain in config and may be legacy; current device ingestion uses module subcollections.

## 7. Frontend Architecture

- CRA app uses Firebase Auth for email/password sign-up, login, reset and sign-out. Authentication gates user-owned records.
- `DataContext` subscribes to owner-filtered module/location Firestore data and derives module connectivity status.
- Modules are registered/updated/provisioned through the authenticated backend; locations, reports and preferences use Firestore client APIs.
- Dashboard shows owned modules and actual latest readings; unavailable values remain unavailable.
- Modules and Locations provide registration/edit/archive and location assignment.
- Live Monitoring gets latest raw readings from the authenticated backend and labels non-online readings as historical; polling is every 30 seconds.
- Analytics uses real raw readings for chart detail, preserves timestamps, filters module/location/date/parameter and breaks lines over long gaps. Existing aggregate APIs support history summaries/backfill.
- Reports page lists saved Firestore reports; real AI generation is not configured.
- Alerts page uses authenticated APIs, shows account summary counts and an unread badge, and supports status/severity/module/location filters, rule creation/edit/enable/archive, and alert acknowledge/read/resolve actions.
- Threshold rules support temperature, humidity, MQ raw ADC counts and measured voltage only. Sensor-health rules consume firmware diagnostics; offline rules use the authoritative existing device-status timeout. Threshold and health alerts require consecutive evidence; no MQ ppm is inferred.
- Settings uses Firebase Auth profile and Firestore preferences.
- Dark/light theme preference is browser-local presentation state; application records are not persisted to localStorage as demo data.

## 8. Firebase Configuration

- The repository setup note identifies `smartair-578a1` as the expected Firebase project ID. The local private `.env` files were not opened; confirm the active value in the user's configuration and Firebase Console before accessing live data.
- Firestore region is not recorded in checked-in configuration or verified here. Confirm it in Firebase Console; do not infer a region.
- Auth method implemented in the client: Firebase email/password.
- Variable names only:
  - Client `client/.env.local`: `REACT_APP_FIREBASE_API_KEY`, `REACT_APP_FIREBASE_AUTH_DOMAIN`, `REACT_APP_FIREBASE_PROJECT_ID`, `REACT_APP_FIREBASE_STORAGE_BUCKET`, `REACT_APP_FIREBASE_MESSAGING_SENDER_ID`, `REACT_APP_FIREBASE_APP_ID`, `REACT_APP_API_BASE_URL`.
  - Backend `server/.env`: `PORT`, `CLIENT_ORIGIN`, `DEVICE_OFFLINE_TIMEOUT_MS`, `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_PATH`.
- Configure values locally from Firebase Console and the backend deployment environment. Never copy private values into this file, tickets, logs or source control. The Admin service-account path must point to a protected local/server file.
- Emulator config is `firebase-emulator.json`: Auth port 9199, Firestore port 8788, rules from `firestore.rules`. Emulator-only project ID `demo-smartair` is not the application project.
- `firestore.indexes.json` contains indexes needed by the status monitor, alert worker/API and older `sensorReadings` queries. Index/rules deployment status is **not verified**. No production rules/indexes were deployed in this work. Do not deploy without explicit approval.
- Ignore patterns cover `.env`, `.env.local`, device secret headers and credential/service-account JSON patterns. A local Firebase Admin credential JSON exists under the server tree; its name/value were not included here.
- Documentation drift: `docs/firebase-setup.md` references `FIREBASE_SERVICE_ACCOUNT_JSON`, but current `server/.env.example` and `server/config/firebase.js` use `FIREBASE_SERVICE_ACCOUNT_PATH`. Prefer the code and `.env.example`; correct the stale docs after review.

## 9. Completed Phase 1 - Firebase-only migration

**Status: COMPLETE in the current implementation; live production smoke testing remains unverified.**

The client uses Firebase/backend records only, with loading/empty/error states and no automatic sample-data fallback. The old demo service was intentionally removed; the current source search found only test assertions checking that demo content is absent and an example form placeholder, not a seeded application data source. User-owned Firestore subscriptions and writes cover modules, locations, reports and preferences; alerts and rules are managed through authenticated backend APIs.

Known Phase 1 files from project history include `client/src/App.js`, `App.css`, `App.test.js`, `context/DataContext.js` and tests, `context/AuthContext.js`, `services/firestoreService.js`, `.env.example`, and `README.md`; `client/src/data/demoService.js` was intentionally deleted. The historical Phase 1 diff is not retained in this handover.

Historical verification recorded in the prior Phase 1 checkpoint: frontend 7 suites / 37 tests passed; backend 7 passed with 1 emulator-gated skip; backend emulator 17 passed; client emulator 15 passed; CRA production build succeeded. These are historical results, not rerun in this handover turn.

## 10. Completed Phase 2 - Device online/offline status

**Status: COMPLETE in software; real device timing/connection behavior has not been hardware-verified.**

- `Online`: authenticated valid reading with `lastSeenAt` no older than 180,000 ms (inclusive).
- `Offline`: no successful reading for more than 180 seconds; missing/invalid timestamps fail closed as offline.
- `Never connected`: no successful reading timestamp.
- `Disabled`: owner-disabled state takes precedence.
- Every valid reading stores server timestamps for `lastSeenAt`/`updatedAt`; rejected uploads do not refresh last-seen.
- Backend timeout comes from `DEVICE_OFFLINE_TIMEOUT_MS`, validated as a positive integer with a 180-second default. The authenticated config endpoint shares it with the UI.
- Backend monitor periodically reconciles expired modules, writes alert evaluation jobs transactionally, and emits one in-process status-change event on transition; client timer/focus/visibility refresh handles expiry without waiting for another upload.
- Owner-scoped APIs prevent cross-user module status/history access. Device secrets are not returned in module listings.
- `firestore.indexes.json` includes the monitor composite index. **Deployment status unknown/unverified**; no production deployment occurred.
- Emulator/unit coverage exists for boundaries, never-connected, disabled, owner access, invalid timestamps, transitions, upload and status behavior. See current test results below.

## 11. Phase 3 Progress - Calibration and sensor reliability

The Phase 3 software changes, automated test coverage, and firmware compilation are complete for the tested configuration. The overall phase remains **PARTIALLY COMPLETE / NOT ACCEPTED** because hardware upload, wiring, electrical safety, stabilization, and calibration checks require physical verification.

| Feature | Status | Current implementation / remaining work |
|---|---|---|
| Startup and per-sensor operating time | COMPLETE | Firmware tracks uptime and sensor run durations in diagnostics. |
| MQ-7/MQ-9 stabilization | PARTIALLY COMPLETE | Independent configurable durations; defaults are 0 and report `unknown`. Durations must be chosen from exact sensor documentation and then physically verified. |
| MQ calibration framework | COMPLETE (software support only) | Independent records support date, method, reference gas conditions and numeric parameters. Defaults are unconfigured/required. No ppm conversion, calibration data or heater cycling is supplied. |
| DHT22 input validation | COMPLETE (software) | -40..80 C and 0..100% RH; failed values are not zero; three consecutive failures before `Fault`. Physical sensor behavior is untested. |
| ADS1115 availability/health | PARTIALLY COMPLETE | Address probing/retry and configurable consecutive failures; sensor rail/stuck heuristics. These heuristics cannot prove a physical fault. Electrical input limits and actual channels need measurement. |
| MQ fault heuristics | COMPLETE (software heuristic) | Zero/near-full-scale after 20 samples and identical values after 240 samples produce warnings. Not conclusive fault diagnoses. |
| Partial sensor failure ingestion | COMPLETE (software) | Valid independent values are retained; invalid values become null; diagnostics-only upload returns 202 without reading/last-seen update. |
| Frontend health display | COMPLETE (software) | Dashboard/modules/live health panel shows temperature, humidity, MQ-7/MQ-9, ADS1115, stabilization, calibration and fault labels. |
| Backend schema/storage | COMPLETE (software) | Diagnostic schema validated and written alongside readings/module; calibration cannot be marked complete without metadata. |
| Firmware compile | COMPLETE (compile only) | `CR.ino` compiled for `esp8266:esp8266:nodemcuv2` using ESP8266 core 3.1.2; no upload or physical run was performed. |
| Physical wiring, stabilization and calibration | REQUIRES PHYSICAL HARDWARE VERIFICATION | No NodeMCU, meter, controlled reference gas, or physical calibration was used. |

Phase 3 software implementation and firmware compilation are complete for the tested configuration. Phase 3 as a whole is **not ready for acceptance** until the physical installation, electrical limits, stabilization behavior and independent MQ calibration procedures are verified.

## Phase 4 Progress - Alerts and notifications

**Status: SOFTWARE IMPLEMENTATION COMPLETE; NOT DEPLOYED.** The alert/rule API, persistent evaluation queue, lifecycle UI, local Firestore rules/index definitions, and emulator tests are in the working tree. These changes remain uncommitted and have not been pushed.

- Reading and diagnostics jobs are created in the existing authenticated device-ingestion transaction. Status jobs are created when the authoritative module status changes; the 180-second default/status calculation and device upload response contract are unchanged.
- Rules support bounded temperature, humidity, MQ raw-count and voltage thresholds; sensor-health rules use firmware diagnostics, and offline rules use `calculateDeviceStatus`. No ppm inference or sample alert data is added.
- Alert APIs verify Firebase user ownership for rules, modules, locations, alert details and all lifecycle mutations. Client Firestore reads/writes for `alerts` and `alertRules` are denied.
- Worker evaluation is durable and leased/retried, with active-alert deduplication, persistence counts, cooldowns, acknowledgement/read/resolve actions, and a 30-second unread-count refresh in the client.
- Remaining limitations: no production deployment or live-user smoke test was performed; email/push delivery is not implemented; the offline monitor may persist the transition up to its existing polling interval after the exact timeout; operational monitoring and queue-cost review remain deployment tasks.

## 12. Testing Results

Commands/results from the current Phase 3 and Phase 4 implementation:

| Command | Result |
|---|---|
| `cd D:\CR\server; npm test` | 23 passed; 2 emulator-only integration tests skipped by the default runner; 0 failed. |
| `cd D:\CR\server; npm run test:emulator` | Final Phase 4 run: 27 passed, 0 failed. It uses Firebase Auth/Firestore emulators and only the `demo-smartair` test project. |
| `cd D:\CR\client; npm test -- --watchAll=false --runInBand` | 9 suites passed; 44 tests passed, 0 failed. |
| `cd D:\CR\client; npm run test:firebase:emulator` | 16 passed, 0 failed. Permission-denied log messages are expected assertions in negative security tests. |
| `cd D:\CR\client; npm run build` | CRA production build succeeded. |
| `D:\ArduinoIDE\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe compile --fqbn esp8266:esp8266:nodemcuv2 --warnings all D:\ArduinoProjects\CR` | Succeeded; final compile had 0 warnings. Global/static RAM: 33,456 / 80,192 bytes (41%); instruction RAM: 61,103 / 65,536 bytes (93%); flash: 349,800 / 1,048,576 bytes (33%). |
| `arduino-cli board details --fqbn esp8266:esp8266:nodemcuv2` | Target is NodeMCU 1.0 (ESP-12E Module); the command-line compile used the board profile defaults noted above. |
| `arduino-cli core list` after approved installation | `esp8266:esp8266` 3.1.2 and existing `arduino:avr` 1.8.8 installed. |
| `arduino-cli lib list` after approved installation | WiFiManager 2.0.17; Adafruit ADS1X15 2.6.2; Adafruit GFX Library 2.0.1; Adafruit SSD1306 2.5.18; DHT sensor library 1.4.7; Adafruit Unified Sensor 1.2.0; Adafruit BusIO 1.17.4. |

Emulator startup initially encountered a leftover Firestore emulator process on port 8788; the verified local emulator process was stopped by its PID and emulator suites then passed. No production Firebase service was targeted. Frontend tests/build emitted existing React Router future-flag and Node `fs.F_OK` deprecation warnings; there were no final test/build failures.

The first firmware build exposed two `-Wtype-limits` warnings from comparing signed `int16_t` ADC values against 32767. The redundant upper-bound comparisons were removed; the final build completed with no warnings. Current CLI scan reports COM5 as an unknown USB serial device, so the NodeMCU is not confirmed or upload-ready.

Historical Phase 1 results are recorded in Section 9. Phase 2 passed its frontend/backend/emulator tests and CRA build per the preceding session report; detailed counts were not retained in the current checkpoint.

## 13. Known Bugs and Limitations

1. `D:\CR` is initialized on `main` and has the stable backup commit `574306559ad9f28aae4c4e4c88dbc90089fe381f` tracking `origin/main`. Phase 4 changes are currently uncommitted and have not been pushed.
2. Firmware compilation succeeds for the tested NodeMCU FQBN, but CLI did not identify a board on serial: COM5 appears as an unknown USB serial device. Upload remains outstanding.
3. Final compile uses 93% of reported instruction RAM (61,103 / 65,536 bytes); monitor headroom and runtime stability on the target board.
4. No physical wiring, voltage, sensor, offline/reconnect, stabilization or MQ calibration verification was performed.
5. Sensor rail/stuck diagnostics are heuristics; they can warn on legitimate stable output and cannot conclusively detect all faults.
6. Stabilization defaults are zero/unknown until configured from the correct module datasheet. Calibration remains required for both MQ sensors.
7. A static setup access-point password exists in firmware source; its value is intentionally not repeated here. Review it securely before production.
8. Firestore region, live active project configuration and deployed production index/rule status were not verified. Do not assume a local config or emulator result proves production readiness.
9. `docs/firebase-setup.md` has stale Admin service-account variable guidance (`FIREBASE_SERVICE_ACCOUNT_JSON` versus code's `FIREBASE_SERVICE_ACCOUNT_PATH`).
10. Reports are saved-record display only; AI generation is not configured. Alert evaluation and lifecycle management are implemented in software; client unread-count refresh is periodic and no email/push delivery is configured.
11. The frontend module selector labels example text such as “Office Monitoring Device”; this is a form placeholder, not seeded sample data.
12. VS Code showed no unsaved/dirty marker on visible editor tabs or the window title during inspection. The editor text accessibility was unavailable, so hidden tabs or buffers in other windows cannot be independently ruled out. Changes made through the agent's file tools are saved to disk.
13. A local Firebase Admin credential JSON is present under `server`; its contents were not read. Keep it out of source control and verify tracked paths whenever changing ignore rules; ignore patterns alone do not prove a file is untracked.

## 14. Remaining Project Roadmap

| Phase | Status |
|---|---|
| Phase 1 - Firebase-only migration/demo removal | COMPLETE; live production smoke test not verified here. |
| Phase 2 - reliable online/offline status | COMPLETE in software; hardware verification outstanding. |
| Phase 3 - hardware calibration/sensor reliability | PARTIALLY COMPLETE; software framework and firmware compile complete, physical validation/calibration pending. |
| Phase 4 - alerts and notifications | SOFTWARE IMPLEMENTATION COMPLETE; emulator tests pass. Production deployment, live smoke testing and operational monitoring remain pending. |
| Phase 5 - analytics | PARTIALLY PRESENT: raw-history charts, filters and summaries exist. Any further product-scope analytics work remains to be specified. |
| Phase 6 - AI reports and predictions | NOT STARTED for real AI; saved reports can be displayed, but generation is not configured. |
| Phase 7 - frontend/backend finalization | PENDING integration review, documentation consistency and acceptance. |
| Phase 8 - multi-device testing and security | PENDING; emulator tests do not replace multi-device/security review. |
| Phase 9 - production deployment | PENDING owner approval, region/index/rules verification, deployment plan and operational readiness. |

## 15. Exact Next Steps

1. Read this file and `NEXT_SESSION_START_HERE.md`; inspect actual files and Git status before changing code.
2. Inspect `D:\ArduinoProjects\CR\CR.ino` from setup through upload/loop, and compare it with `sketch_dec5a\sketch_dec5a.ino` to establish which sketch is authoritative. Do not open or print private credential contents.
3. The current sketch already compiles for `esp8266:esp8266:nodemcuv2` with ESP8266 core 3.1.2; do not repeat installation or alter the saved environment unnecessarily. If source changes, rerun the documented compile and check IRAM headroom.
4. Before powering hardware, verify D4/D2/D1, ADS1115 address/channels, OLED address, ADS supply, external MQ supply, common ground, voltage divider ratios and safe analog levels against the physical circuit and datasheets.
5. Identify the correct board/COM port and upload only after electrical checks; the prior CLI scan saw COM5 as an unknown USB serial device.
6. Set separate MQ stabilization durations from the exact sensor datasheets; confirm “unknown” at zero, timed “stabilizing”, then “ready” without claiming calibrated.
7. Test DHT/ADS/MQ missing/invalid and recovery cases safely. Confirm partial readings remain valid and diagnostics-only HTTP 202 neither creates readings nor refreshes `lastSeenAt`.
8. Calibrate MQ-7 and MQ-9 independently only with suitable certified reference equipment; record actual conditions/parameters before changing either calibration config from its required default.
9. Run relevant tests after changes; do not deploy production rules/indexes or modify production readings.
10. Review and correct stale Firebase setup docs, and verify Firestore region, active project, index deployment and the static setup AP credential with the owner before production.
11. Phase 4 software work was initiated at the owner's direction while Phase 3 physical acceptance remains outstanding. Do not claim Phase 3 hardware acceptance or production readiness based on this software work.

## 16. Instructions for the Next AI Agent

- Preserve the current code and local configuration. Do not reset, revert, overwrite or delete work that predates your changes.
- Use Create React App; do not migrate to Vite. Prefer the installed Bootstrap ecosystem over introducing Tailwind.
- Firebase/Firestore is the only application data source. Do not add demo data, fake readings, simulated reports or silent fallback.
- Preserve device ID/secret authentication, Wi-Fi provisioning, the Firebase project, collection structure and the 120-second upload cycle.
- Never display or copy service-account credentials, Firebase private keys, device secrets, API key values, Wi-Fi passwords or private `.env` values.
- Do not expose or copy secrets merely to prepare documentation. Only approved non-secret endpoint/TLS metadata may be inspected; never print device-secret values.
- Do not deploy Firestore rules/indexes, write production data, change credentials, or deploy services without explicit owner approval.
- Do not claim ppm calibration, physical testing, production verification or hardware compilation unless actually performed.
- Do not repeat Phase 1 or Phase 2 implementation. Review current actual source because some older notes may be stale.
- Phase 3 physical verification remains outstanding. Phase 4 software is implemented and tested locally, but do not deploy its rules/indexes or backend without explicit owner approval.
