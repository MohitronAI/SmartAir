# Phase 3 Implementation Report

Date: 2026-12-12\
Software implementation and firmware compile: **COMPLETE as implemented and covered by the reported tests**\
Overall Phase 3: **PARTIALLY COMPLETE - NOT READY FOR ACCEPTANCE**

## Objectives

Improve sensor reliability diagnostics, stabilization tracking, MQ calibration support, invalid sensor handling and frontend health reporting without changing device authentication, Firebase data source, Wi-Fi provisioning or the 10-second upload interval.

## Implementation completed

### Firmware

Changed `D:\ArduinoProjects\CR\CR.ino`:

- Tracks startup uptime and DHT/MQ sensor operating durations.
- Samples every 2.5 seconds and retains 10-second upload attempts.
- Probes ADS1115 at address `0x48`, retries it in the background, and continues DHT operation when the ADC is unavailable.
- Reads MQ-9 from ADS1115 A0 and MQ-7 from A1, retaining raw counts and voltage at 0.000125 V/count. No ppm conversion was added.
- Validates DHT22 finite temperature/humidity bounds and tracks consecutive failures.
- Adds configurable independent MQ stabilization timers. Their default is zero, which reports `unknown`; it does not assert stabilization.
- Adds independent MQ-7/MQ-9 calibration metadata structures, both unconfigured by default.
- Adds ADS failure, near-rail/disconnected, and repeated-identical-reading warning heuristics.
- Sends nullable values and a diagnostics object. OLED MQ screens show ADC, warm-up, calibration-required or configured-calibration status.
- No heater-cycling circuit or calibration constants were added.
- Compiled successfully for `esp8266:esp8266:nodemcuv2` with ESP8266 core 3.1.2. This was compile-only; no physical board upload was performed.
- The first build warned that comparisons of signed `int16_t` ADC values against 32767 were always false. Removed only those two redundant comparisons; final build has no warnings.

### Backend

Changed `D:\CR\server\services\deviceSecurity.js` and `D:\CR\server\routes\device.js`:

- Validates diagnostic schema and calibration metadata. A calibrated status requires a valid date, method, reference conditions and nonempty numeric parameters.
- Accepts raw ADC values only in 0..32767; voltage in 0..4.096 V; DHT temperature in -40..80 C; humidity in 0..100%.
- Normalizes invalid/unavailable independent fields to null instead of rejecting other valid sensor measurements.
- Persists diagnostics on stored readings and the module record; rollups include only finite numeric values.
- Diagnostics-only uploads update module diagnostics and return HTTP 202 without creating a reading or refreshing `lastSeenAt`.
- Existing device authentication remains `X-Device-ID` plus `X-Device-Secret`; no secret values were changed.

### Frontend

Changed `D:\CR\client\src\App.js`, `D:\CR\client\src\App.css` and `D:\CR\client\src\App.test.js`:

- Added a reusable sensor-health panel for DHT22 temperature/humidity, MQ-7, MQ-9 and ADS1115.
- Shows health/fault explanations, stabilization and calibration state on Dashboard/module views and Live Monitoring.
- Missing readings remain unavailable; UI does not create ppm values.

### Tests and docs

- Updated `D:\CR\server\test\deviceSecurity.test.js` with DHT range, partial sensor, missing sensor, ADC rail/full-scale, stabilization and calibration metadata cases.
- Updated `D:\CR\server\test\deviceApi.integration.test.js` for partial valid readings and diagnostics-only status/reading behavior.
- Updated `D:\CR\README.md` with wiring assumptions, diagnostic thresholds, calibration constraints, and suggested physical test steps.

## Sensor validation and default behavior

- DHT22: temperature -40..80 C; humidity 0..100%; three consecutive failures before health becomes `fault`; valid sample resets the counter.
- ADS1115: probes/retries every 5 seconds by default; three consecutive unavailable probes before ADC fault.
- MQ rail heuristic: 20 consecutive zero or raw >= 32400 values produce a possible-disconnection warning.
- MQ repeated-value heuristic: 240 consecutive identical raw samples produce a possible-stuck warning.
- Stabilization macros `SMARTAIR_MQ7_STABILIZATION_MS` and `SMARTAIR_MQ9_STABILIZATION_MS` default to zero/unknown.
- Calibration records default to status `required`. Raw ADC and voltage remain available; neither is calibrated concentration.

These thresholds are configurable heuristics and cannot conclusively diagnose every hardware fault.

## Calibration status

No physical calibration was performed. MQ-7 and MQ-9 calibration entries remain unconfigured. Calibration requires separate, sensor-appropriate reference procedures and certified reference equipment, with actual date, conditions, method and fitted parameters. No universal warm-up duration or ppm curve was invented. The installed heater circuit has not been verified; no heater cycling was implemented.

## Verification results

- `cd D:\CR\server; npm test` - 17 passed, 1 emulator-gated integration test skipped, 0 failed.
- `cd D:\CR\server; npm run test:emulator` - 21 passed, 0 failed.
- `cd D:\CR\client; npm test -- --watchAll=false` - 9 suites / 43 tests passed, 0 failed.
- `cd D:\CR\client; npm run test:firebase:emulator` - 15 passed, 0 failed.
- `cd D:\CR\client; npm run build` - successful production build.
- `D:\ArduinoIDE\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe compile --fqbn esp8266:esp8266:nodemcuv2 --warnings all D:\ArduinoProjects\CR` - successful; final compile had no warnings.
- Firmware memory: globals/static RAM 33,456/80,192 bytes (41%); instruction RAM 61,103/65,536 bytes (93%); flash 349,800/1,048,576 bytes (33%).
- Board profile: NodeMCU 1.0 (ESP-12E Module), default 4 MB flash (FS 2 MB / OTA about 1019 KB), 80 MHz CPU, upload 115200 baud, lwIP v2 lower-memory, balanced 32 KB cache + 32 KB IRAM.
- Installed core/libraries: ESP8266 core 3.1.2; WiFiManager 2.0.17; Adafruit ADS1X15 2.6.2; Adafruit GFX 2.0.1; Adafruit SSD1306 2.5.18; DHT sensor library 1.4.7; Adafruit Unified Sensor 1.2.0; Adafruit BusIO 1.17.4.
- CLI detected COM5 as an unknown USB serial device. No upload or Serial Monitor hardware test was performed.

The React test run included React Router future-flag warnings; the build included a Node `fs.F_OK` deprecation warning. Emulator negative permission tests print expected permission-denied logs. No production Firebase rules/indexes or data were changed.

## Remaining physical work and outstanding concerns

1. Compilation is verified for the documented FQBN; identify the actual NodeMCU serial port and upload the sketch. CLI currently reports COM5 as an unknown USB serial device.
2. Establish that `CR.ino` is the authoritative sketch; another `sketch_dec5a` sketch exists.
3. Verify actual sensor/module supplies, shared ground, DHT pin, I2C lines/address, MQ channels, OLED address, ADS input limits and any analog divider with physical wiring/datasheets.
4. Select independent stabilization periods from the exact sensor datasheets; verify timer behavior on the installed hardware.
5. Test ADC loss, disconnected sensors, valid partial readings, recovery, diagnostics-only HTTP 202 and connectivity behavior safely.
6. Calibrate each MQ sensor independently with appropriate real reference equipment before changing required calibration metadata.
7. Firmware has a static setup access-point password constant. Its value is intentionally omitted here; review securely before production.
8. The `docs/firebase-setup.md` Admin credential variable name is stale relative to `server/.env.example` and backend code.
9. The project directory has no Git metadata, so modified/untracked/tracked status cannot be independently enumerated.

## Acceptance decision

**The Phase 3 software implementation and compile are complete as reported, but Phase 3 as a whole is not complete and is not ready for acceptance.** Physical electrical verification, sensor stabilization validation, hardware upload and actual MQ-7/MQ-9 calibration remain outstanding.
