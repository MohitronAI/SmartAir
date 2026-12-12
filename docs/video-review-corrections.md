# Video Review Corrections

## Modal fixes

- Root cause: Bootstrap's global `.modal` selector sets `display: none`; the app rendered that class without using Bootstrap's modal plugin, so only the backdrop showed.
- Replaced Bootstrap-conflicting modal, backdrop, header, and footer classes with namespaced SmartAir classes.
- Module and location dialogs now render through a React portal outside page stacking contexts.
- Dialog z-index and viewport positioning are fixed.
- Dialogs close with the close button, backdrop click, and Escape.
- Dialog bodies scroll on short screens and the footer remains reachable.
- Visible field errors are shown for missing names, duplicate module IDs, locations and invalid coordinates.
- Browser verification opened Add Location, displayed the form, submitted `Location A`, closed the dialog, and showed the new location card.

## Analytics fixes

- The chart renders only the selected parameter.
- Summary cards use the selected parameter and unit.
- Chart and statistics update for 24-hour, 7-day, 30-day and custom ranges.
- Empty and reversed custom date ranges show helpful messages.
- The selected location or module scope is displayed in the chart subtitle.

## Report fixes

- Real AI mode immediately reports that no AI endpoint is configured.
- Demo report generation uses a bounded local timeout and always resets loading.
- Future real API requests use an AbortController 12-second timeout.
- Demo reports are explicitly marked as not AI-generated.

## Live monitoring fixes

- Demo readings remain visibly labelled as demo data.
- Live mode no longer generates fake readings.
- Live mode shows never-connected data states, module status and last received time.
- Missing sensors remain unavailable rather than zero.

## Firebase data mode

- The previous blocker was that module and location pages still read and wrote directly through `demoService`; the sidebar was also hard-coded to Demo. The configured `REACT_APP_DATA_MODE=firebase` value alone did not connect those pages to Firestore.
- Added an authenticated data provider that selects Firebase or Demo mode, subscribes to the current user's module and location collections, and routes create, edit, archive, assignment, and reactivation operations to the active service.
- Firebase documents are scoped by the signed-in user's `uid`. Firestore rules also prevent changing document ownership and require modules to reference an active location owned by the same user.
- The sidebar now reports Connecting, Firebase Connected, Firebase Error, or Demo Mode. Firebase configuration/auth/read/write errors are displayed, with no silent substitution of demo records. The selector permits explicitly returning to Demo mode; the choice is stored as `smartair_data_mode`.
- Firebase-mode dashboards and analytics do not render simulated sensor readings. Live monitoring starts in Live mode, shows module status and last received time, and reports empty states when real readings are absent.
- Firebase mode uses the Web SDK directly; no service-account credentials are placed in the frontend.

## Authentication and emulator verification

- Login and registration password fields include accessible Eye/EyeOff toggles; passwords start hidden and toggle without submitting the form.
- `npm run test:firebase:emulator` starts local Auth and Firestore emulators, loads the root `firestore.rules`, creates throwaway Auth accounts, signs in through Firebase Auth, obtains an emulator ID token, verifies owner CRUD and cross-user isolation, then removes test documents and accounts.
- Emulator tests use the reserved `demo-smartair` project ID and do not contact the production Firebase project. They do not use `demoService`, `localStorage`, Admin SDK writes, or service-account credentials.
- This local integration test verifies the checked-in rules, not rules deployed in Firebase Console. No live-project records were created; live Firebase Console verification still requires a shared authenticated browser session and deployed rules.
- No sensor readings or hardware integration are created by these tests.

## Production Firestore rules status

- Read-only inspection of the Firebase Rules API for `smartair-578a1` returned zero deployed rule releases. Firestore therefore has no deployed ruleset for the root `/locations/{id}` and `/modules/{id}` paths used by the client; this explains the production permission-denied response even though the checked-in rules allow authenticated owners.
- The shared browser currently shows Sign in, so the UID at the time of the reported click could not be independently confirmed. The client write path does pass the AuthContext UID as `userId` and writes to the root `locations` collection.
- `firestore.rules` now contains a stricter, emulator-verified proposal with owner-only access, required field/type/range checks, immutable ownership/creation timestamps, and same-owner active-location validation for modules. It has not been deployed.
