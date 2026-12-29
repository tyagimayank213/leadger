# FamilyFlow

Family and personal money in one app, for Android, iPhone and the web. Family money is shared. Personal money is private, even from admins.

## Open it on your phone with Expo Go

You need a computer with [Node.js](https://nodejs.org) 22.24 or newer, and the Expo Go app for SDK 58. Keep the phone and computer on the same Wi-Fi.

1. In this folder, run `npm install` once.
2. Run `npm start`. The first start takes a minute or two.
3. Scan the QR code: with the Camera app on iPhone, or inside Expo Go on Android. Press `w` to open it in a browser instead.

On iPhone, sign in to the same Expo account in Expo Go and on the computer (`npx expo login`). If Windows asks, allow Node.js on private networks. If the phone cannot connect, check that ports 8081 and 3000 are allowed.

To load existing records: create your account and family in the app, leave `npm start` running, and in a second window run `npm run import:data -- path/to/file.import.json`. It only works on an empty family.

With no settings, a private MongoDB starts on that computer and keeps everything in `apps/api/.data`. **Back that folder up. Deleting it deletes your records.** To use a MongoDB of your own, copy `apps/api/.env.example` to `apps/api/.env` and put its address there. Neither is ever committed to git.

## Put it online

`render.yaml` describes one free [Render](https://render.com) web service that serves the app and its data from the same address.

1. In Render choose **New > Blueprint** and pick this repository. Render asks for `MONGODB_URI`. Type it there and nowhere else. It creates `JWT_SECRET` itself.
2. In MongoDB Atlas, under **Network Access**, allow the outbound addresses that Render lists for the service under **Connect > Outbound**.
3. From then on, every push to `main` runs the checks in `.github/workflows/checks.yml`, and Render deploys only if they pass.

The free service sleeps after 15 minutes without visitors, and the next visit takes about a minute. To use the online data from Expo Go, start with `EXPO_PUBLIC_API_URL=https://your-address npm start`.

## How it is built

| Part | Where | What |
|---|---|---|
| Server | `apps/api` | NestJS and the MongoDB driver. API documentation is at `http://localhost:3000/docs` while it runs locally. |
| App | `apps/mobile` | Expo SDK 58, Expo Router, TanStack Query |
| Database rules | `apps/api/src/schema.ts` | Every collection, its rules and indexes. Applied when the server starts. |

- **Money** is stored as Decimal128 and sent as text. Every movement runs in a database transaction. MongoDB itself refuses an entry that does not balance, an amount that is not an exact decimal, and a zero amount.
- **History** cannot be edited or deleted through the server, only reversed. `GET /spaces/:id/check` adds up all entries again and compares them with the balances.
- **Privacy:** MongoDB has no row-level security, so the server is the only lock. Financial records are reachable only through a `Book` (`src/db.ts`), which opens after the person's access is checked and limits every query to that one space. `Db.raw` skips that and is only for sign-in and for creating or joining a family. Anyone with the database password can read everything, so guard it.
- The server needs a MongoDB replica set, because transactions do. Atlas always is one. It refuses to start on a database that already holds another app's collections.

`npm test` runs the server tests on a throwaway MongoDB, or on the one in `TEST_MONGODB_URI`. `npm run typecheck -w @familyflow/mobile` checks the app and that every screen is behind sign-in.

See [docs/PROGRESS.md](docs/PROGRESS.md) for what is done and what is not.
