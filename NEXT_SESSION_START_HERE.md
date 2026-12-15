# SmartAir - Start Here

Read SMARTAIR_HANDOVER.md completely. Then inspect the actual current project files and Git status. Compare the implementation against the handover document before changing anything. Do not assume that every item described as planned has been implemented.

## Project

SmartAir is a React/Firebase air-quality monitoring app backed by an Express API and ESP8266 sensor firmware.

## Completed

- Phase 1 Firebase-only data flow and removal of demo records/fallbacks.
- Phase 2 authenticated, owner-scoped online/offline/never-connected/disabled status with a 180-second default and automatic UI expiry.
- Phase 3 software diagnostics, partial invalid-reading handling, health display, and calibration/stabilization framework; current sketch also compiles for NodeMCU 1.0.

## Exact current status

Phase 3 is **partially complete and not ready for acceptance**. Automated client/backend/emulator tests, the React build and a CLI firmware compile passed for NodeMCU 1.0 (ESP-12E), ESP8266 core 3.1.2. No firmware upload, physical wiring/sensor validation, stabilization check or gas calibration was performed. MQ calibration remains required/unconfigured. CLI detected COM5 as an unknown USB serial device.

## Most important unfinished hardware task

Verify the physical wiring and ADS input limits safely, identify the actual NodeMCU serial port, and upload the already-compiled `D:\ArduinoProjects\CR\CR.ino`. Do not alter secret files or calibrate either MQ sensor without real reference equipment.

## Handover

Full architecture, file map, test commands/results, known limitations and next steps: `D:\CR\SMARTAIR_HANDOVER.md`.
Phase 3 implementation details: `D:\CR\PHASE3_IMPLEMENTATION_REPORT.md`.

## Alerts Phase 4 status

Phase 4 alert/rule APIs, Firestore-backed evaluation jobs, lifecycle UI, and emulator tests are implemented locally. The work is uncommitted and has not been pushed or deployed. Review `SMARTAIR_HANDOVER.md` and the current source before making follow-up changes. Do not deploy Firestore rules/indexes or backend resources without explicit approval.

## Safety restrictions

- Do not expose credentials or private environment values.
- Do not deploy production Firebase rules/indexes or modify production data without explicit approval.
- Preserve the existing Create React App, Firebase-only data model, device authentication, Wi-Fi provisioning and 60-second upload workflow.
- Do not add demo/fake data or claim physical calibration/testing.
- Phase 3 physical acceptance is still outstanding; do not claim hardware acceptance. Phase 4 software work was separately initiated by the owner and does not replace the required Phase 3 checks.
