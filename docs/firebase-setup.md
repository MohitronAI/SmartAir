# Firebase setup

## Frontend values

Create `client/.env.local` using `client/.env.example`.

Values come from Firebase Console → Project settings → Your apps → Web app:

- `REACT_APP_FIREBASE_API_KEY`
- `REACT_APP_FIREBASE_AUTH_DOMAIN`
- `REACT_APP_FIREBASE_PROJECT_ID`
- `REACT_APP_FIREBASE_STORAGE_BUCKET`
- `REACT_APP_FIREBASE_MESSAGING_SENDER_ID`
- `REACT_APP_FIREBASE_APP_ID`

## Backend values

Create `server/.env` using `server/.env.example`.

`FIREBASE_PROJECT_ID` is required. `FIREBASE_SERVICE_ACCOUNT_JSON` should contain the service account JSON on the server only. Never place it in the React application or commit it.

## Deploy rules and indexes

```powershell
firebase deploy --only firestore:rules,firestore:indexes
```

The repository also contains `firestore.rules` and `firestore.indexes.json` for review or deployment.

## SmartAir project configuration status

The local frontend environment is configured for project `smartair-578a1` in:

- `client/.env.local`

The backend environment is configured in:

- `server/.env`

Both environment files are excluded from source control by the repository `.gitignore`.

### Verified

- Firebase App SDK initialization
- Firebase Authentication SDK initialization
- Cloud Firestore SDK initialization for project `smartair-578a1`
- React development server restart
- React production build
- Existing React test suite

### Still required manually

1. Supply a Firebase service-account JSON to `FIREBASE_SERVICE_ACCOUNT_JSON` for verified backend Admin operations.
2. Deploy `firestore.rules` and `firestore.indexes.json`.
3. Add `http://localhost:3000` as an authorized domain in Firebase Authentication if needed.
4. Register or sign in through the UI to perform a real authentication smoke test.
5. Create or confirm test records to verify Firestore read/write permissions.
