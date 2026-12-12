# Phase 1 Corrections Audit

## Route and interaction audit

| Area | Existing behavior | Correction |
|---|---|---|
| Dashboard | Counts were derived from loaded demo arrays rather than real readings, but status labels were incomplete | Calculate online, offline, never-connected and disabled states; clearly label demo mode |
| Modules | Add modal existed, but there was no edit/archive workflow or shared state with dashboard | Add validation, duplicate-device checks, edit/archive, location assignment and immediate demo persistence |
| Locations | Create-only placeholder was functional, but edit, archive and assignment protection were absent | Add complete CRUD, assignment controls and archive blocking |
| Live | One demo-only view; no real/live mode separation or missing-reading empty state | Add DEMO/LIVE selector, visible demo indicator and real-data empty state |
| Analytics | One combined chart and only one module-independent parameter filter | Add location/module/sensor/date filters and separate parameter summaries |
| AI Reports | Preview state made it appear as if report generation completed | Separate clearly labelled demo preview from real-AI-unconfigured behavior |
| Alerts | Static demo rows and toggles; no rule CRUD or filters | Add demo rule management, severity/module/location filters and read actions |
| Settings | Theme state was isolated from header theme state | Use one persisted theme state shared across both controls |
| Header | Bell and profile did not have working destinations | Route bell to Alerts and profile menu to Settings |

## Known incomplete features

- Authentication was not implemented.
- Firebase SDK/Admin SDK integration was not present.
- Hardware communication and real AI generation are intentionally out of scope.
- PDF export was only browser print preview.
