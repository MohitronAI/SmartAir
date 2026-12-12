# SmartAir

SmartAir is a multi-location air-quality monitoring application. Firebase Authentication, Firestore, and the authenticated backend are the only application data sources; the client does not provide demo data or fall back to local sample records.

The React client uses Firebase Authentication and Firestore for user-owned modules, locations, reports, alerts, and preferences. The Express backend uses Firebase Admin for authenticated website APIs and device uploads. If Firebase is unavailable or unconfigured, the client displays an error instead of substituting sample data.

## Run locally

```powershell
cd D:\CR\client
npm install
npm start
```

Open `http://localhost:3000`.

## Firebase setup

1. Copy `client/.env.example` to `client/.env.local`.
2. Supply the Firebase Web app values.
3. Copy `server/.env.example` to `server/.env`.
4. Supply `FIREBASE_PROJECT_ID` and a service account JSON string if backend verification is enabled.
5. Deploy `firestore.rules` and `firestore.indexes.json` from the project root.

Firebase Web SDK configuration is required to sign in and use application data. Without valid Firebase values, the application displays a configuration error and no application data is available.

## Run backend

```powershell
cd D:\CR\server
npm start
```

The backend reads `FIREBASE_PROJECT_ID` and `FIREBASE_SERVICE_ACCOUNT_PATH` from `server/.env`. Keep the Admin service-account JSON on the server and out of source control.

## Device connectivity status

The backend derives connectivity only from `lastSeenAt`, which is updated with a Firestore server timestamp after an authenticated and valid device reading is stored. The default offline timeout is 60 seconds; set `DEVICE_OFFLINE_TIMEOUT_MS` in `server/.env` to a positive integer to change it. The authenticated client status configuration endpoint shares this timeout with the UI. Invalid uploads do not refresh it.

Status values are `online`, `offline`, `never_connected`, and `disabled`. Authenticated clients can read the timeout from `GET /api/device-status-config` and an owner-scoped module status from `GET /api/modules/:moduleId/status`. The backend periodically persists online-to-offline transitions; the client also schedules a local status refresh at the timeout so the display does not depend on a new upload or manual refresh. Status transitions are exposed through the backend `onDeviceStatusChange` service interface for a future alert consumer; this is an in-process event hook, not a durable notification queue.

The background status monitor queries modules by `status` and `lastSeenAt`, so the composite index in `firestore.indexes.json` must be deployed with the other indexes. Index deployment is separate from application startup and is not performed automatically.

## Device provisioning and readings

1. Sign in to SmartAir and use **Provision device** for a registered module.
2. Save the returned device secret securely. It is shown once; provisioning again rotates it. Firestore stores only its SHA-256 hash.
3. Configure the NodeMCU with the module's device ID and secret, then POST the sensor JSON to `/api/device/readings` using `X-Device-ID` and `X-Device-Secret` headers. Keep a local `device_secrets.h` out of source control; the root `.gitignore` excludes it.

The JSON body contains `deviceId`, `mq9Raw`, `mq9Voltage`, `mq7Raw`, `mq7Voltage`, `temperature`, and `humidity`. The current sketch also sends a `diagnostics` object; its schema and behavior are described below. The body device ID must match `X-Device-ID`.

The existing sketch at `D:\ArduinoProjects\CR\CR.ino` samples sensors every 2.5 seconds and attempts uploads every 10 seconds. Copy `D:\ArduinoProjects\CR\device_secrets.example.h` to `device_secrets.h` beside the sketch, then set the provisioned secret there. That local file is excluded by the firmware folder's `.gitignore`; do not paste the secret into the sketch or logs. Leave the configured local HTTP URL only for private-hotspot testing. For HTTPS, configure the trusted root CA in `SMARTAIR_ROOT_CA`; the firmware waits for synchronized system time and validates the server certificate. It never disables TLS verification.

The device endpoint accepts ADS1115 raw readings, voltages, DHT22 temperature, and humidity. MQ sensor values remain raw/voltage readings and are not verified ppm. Accepted readings are stored under `modules/{moduleDocumentId}/readings`; the parent module becomes online and receives a server-side last-seen timestamp. The authenticated website API reads those records for Live Monitoring.

## Sensor reliability and calibration (Phase 3)

The firmware preserves the existing 10-second upload interval and 2.5-second sensor sampling interval. Each upload includes raw sensor fields where available and a `diagnostics` object containing firmware uptime, per-sensor operating time, health/fault labels, MQ stabilization state, and separate MQ-7/MQ-9 calibration records. Missing measurements are sent as JSON `null`, never as zero. The backend stores valid sensor values independently, so one failed sensor does not discard other valid measurements. If no valid measurement remains, it stores diagnostics on the module and responds with HTTP 202 without creating a reading or refreshing device connectivity.

### Wiring assumptions and electrical checks

The existing sketch assumes a DHT22 data line on ESP8266 D4; I²C SDA on D2 and SCL on D1; an ADS1115 at address `0x48`; MQ-9 analog output on ADS1115 A0; MQ-7 analog output on A1; and an OLED at address `0x3C`. These are code assumptions, not proof of the installed wiring. Verify the actual board, sensor module, supply voltage, common ground, ADS1115 address, and channel mapping before powering or changing connections. The sketch uses ADS1115 `GAIN_ONE` and calculates voltage as `raw × 0.000125 V` (0.125 mV per count). Ensure each ADS1115 input stays within the ADC's permitted input range for its actual supply; the gain setting is not permission to apply a higher voltage. MQ breakout outputs may exceed the ADC/ESP8266-safe range, so verify their output and any required divider with a meter and the component documentation. Do not connect a 5 V analog output directly unless the complete circuit explicitly makes that safe.

### Stabilization and sensor health

The firmware records startup/operating time. MQ stabilization durations are independently configurable with `SMARTAIR_MQ7_STABILIZATION_MS` and `SMARTAIR_MQ9_STABILIZATION_MS`. Both default to `0`, which deliberately reports `unknown`; no universal warm-up duration is assumed. Choose and document values from the exact sensor datasheet and usage conditions. A `ready` state only means the configured software timer elapsed. It does not mean burn-in or calibration is complete, and raw readings remain identified as uncalibrated unless actual calibration metadata is supplied. No MQ-7 heater-cycling behavior is implemented.

DHT22 temperature is accepted only from -40 to 80 °C and humidity from 0 to 100%. Invalid/NaN values are unavailable, not zero. After three consecutive invalid samples the respective health state changes from `Warning` to `Fault`; a valid sample resets that counter. This threshold is configurable using `SMARTAIR_DHT_FAILURE_LIMIT`.

The ADS1115 is probed on startup and retried every 5 seconds by default (`SMARTAIR_ADC_RETRY_INTERVAL_MS`). Its absence does not prevent DHT readings or uploads. Three consecutive unavailable probes report an ADC fault (`SMARTAIR_ADC_FAILURE_LIMIT`). MQ values at zero or near-full-scale for 20 consecutive samples are reported as a possible disconnected sensor; 240 identical samples are reported as a possible stuck reading. These thresholds can be configured using `SMARTAIR_MQ_RAIL_FAILURE_LIMIT`, `SMARTAIR_MQ_FULL_SCALE_RAW`, and `SMARTAIR_MQ_IDENTICAL_READING_LIMIT`. They are conservative heuristics, not conclusive detection of physical faults; a stable sensor output can be legitimate. A reported ADC or sensor fault should be verified physically.

### MQ calibration

MQ-7 and MQ-9 use separate calibration records and must not share an assumed curve. Both are uncalibrated by default. `MQ7_CALIBRATION` and `MQ9_CALIBRATION` in the sketch require an explicit configured flag, calibration date, method, reference-gas name, positive reference concentration, reference temperature/humidity, and a non-empty parameter JSON object before the upload can report `calibrated`. Do not populate those fields until calibration has actually been completed and recorded for that individual sensor. The application stores/displays raw ADC counts and measured voltage only; it does not calculate or claim ppm.

A real calibration requires the exact sensor datasheet and a controlled, known reference condition using suitable certified reference gas equipment, safe gas handling, and any required flow/environment control. Follow the manufacturer's procedure for each sensor and its heater cycle. Record the sensor identity, reference gas/concentration, temperature/humidity, method, date, and model parameters. Use independent MQ-7 and MQ-9 data. Calibration constants and gas curves are intentionally not supplied because reference equipment and physical measurements are required. The installed heater circuit has not been verified, so do not enable or add heater cycling based on this software change.

### Hardware verification steps

1. With power disconnected, verify the actual pin mapping, sensor supply, common ground, ADS1115 address/channels, and OLED address against the wiring and datasheets. Measure/confirm MQ analog output safety before connecting it to the ADC.
2. Install the ESP8266 board support and existing sketch libraries in Arduino IDE. Keep the provisioned device secret in the excluded local `device_secrets.h`; do not put it in source, screenshots, or serial logs. Select the correct NodeMCU board and COM port, then compile and upload.
3. Open Serial Monitor at 115200 baud. Confirm unavailable sensors remain `Unavailable`/`ERROR`, and that no invalid DHT value appears as zero. Check the OLED for MQ `ADC FAULT`, `WARMING UP`, `CAL REQUIRED`, or `CALIBRATED` state as applicable.
4. Configure each stabilization duration from the exact sensor documentation; reboot and confirm `Stabilizing` changes to `Warm-up complete` only after that timer. This is not a calibration test.
5. Confirm the device continues its 10-second uploads. In the authenticated Live Monitoring/module view, check each sensor health, fault, stabilization, and calibration label, then compare raw counts/volts and valid DHT values against appropriate instruments. Confirm no ppm field is displayed.
6. Only with safe, controlled test conditions, disconnect/reconnect one sensor or the ADS1115 to check warning/fault, partial valid readings, recovery, and diagnostics-only handling. Do not disturb live production wiring or data. Check that a diagnostics-only HTTP 202 does not create a reading or refresh last-seen time.
7. Calibrate each MQ sensor only with the suitable physical reference equipment and its own datasheet procedure. Set that sensor's calibration metadata only after recording real results, then verify the UI reports the recorded date and parameters.

The firmware compiled with Arduino CLI 1.6.0, ESP8266 core 3.1.2 and the `esp8266:esp8266:nodemcuv2` target. This is a compile-only result; it has not been uploaded or physically tested on the NodeMCU. The pin assumptions, analog limits, sensor-specific stabilization periods, calibration data, and actual sensor health still require verification on the installed hardware.

For private-hotspot testing, the example target is `http://10.15.55.203:5000/api/device/readings`. Keep the address configurable. Local HTTP is not encrypted and is only suitable for a trusted private test network. Production deployment requires HTTPS with certificate validation and secure device-secret provisioning/storage; never use insecure TLS validation or commit a device secret.

The React client defaults to `http://localhost:5000` for its backend API. Set `REACT_APP_API_BASE_URL` in `client/.env.local` when the backend uses another address.

## Historical sensor readings

The authenticated dashboard and Analytics page use actual readings from `modules/{moduleDocumentId}/readings`. API calls use the Firestore module document ID, not the hardware `deviceId`. Raw readings are retained and are never replaced by rollups.

Device ingestion transactionally updates:

- `modules/{moduleDocumentId}/hourlyAggregates/{YYYY-MM-DDTHH}` for hourly summaries.
- `modules/{moduleDocumentId}/dailyAggregates/{YYYY-MM-DD}` for daily summaries.

Each aggregate stores its UTC `bucketStart` and separate `liveMetrics` and `backfillMetrics` maps. For each available sensor field, summaries contain `count`, `sum`, `min`, `max`, `average`, and the latest value and timestamp. Firestore transactions keep concurrent uploads to the same module/bucket consistent. MQ-7 and MQ-9 summaries represent raw ADC counts, not calibrated ppm; there are no PM summaries because no particulate sensor is installed.

`GET /api/modules/:moduleDocumentId/history` requires Firebase user authentication and verifies module ownership. Supply ISO `startAt`, `endAt`, and `resolution=hour|day`; ranges are start-inclusive/end-exclusive and limited to 10 years. Complete buckets come from rollups, while partial bucket edges are read from raw history using cursor pagination. The existing readings endpoint still caps each raw page at 100 and returns `hasMore`/`nextCursor`; callers must not treat one page as the full history.

Older modules may report `historyBackfillStatus: pending`. Their earlier raw readings are not represented in rollups until backfilled; the UI labels this limitation instead of claiming the available rollups are complete. Backfill is deliberately manual and does not run during app startup or deployment. First review the read-only count and cutoff:

```powershell
cd D:\CR\server
node scripts\backfillReadingAggregates.js --module-doc-id <Firestore-module-document-ID>
```

After confirming the target Firebase project, cutoff, and estimated reading count, explicitly apply:

```powershell
node scripts\backfillReadingAggregates.js --module-doc-id <Firestore-module-document-ID> --apply
```

The script preserves raw records and can be rerun safely; an interrupted run remains marked `running` until a successful rerun completes. It writes only hourly/daily aggregate subcollections and module backfill status. The history and pagination queries use single-field timestamp/bucket indexes, which Firestore creates automatically; no additional composite index is required.

## Test and build

```powershell
cd D:\CR\server
npm test
npm run test:emulator
cd D:\CR\client
npm test
npm run test:firebase:emulator
npm run build
```

## Main routes

- `/` - Dashboard
- `/modules` - Module registration and management
- `/locations` - Location management
- `/live` - Authenticated device readings and honest empty/error states
- `/analytics` - Authenticated historical sensor trends and statistics
- `/reports` - Saved Firestore reports (AI report generation is not configured)
- `/alerts` - Firestore alert records and user-configured rules
- `/settings` - Profile and preference settings
