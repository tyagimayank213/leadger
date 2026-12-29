# FamilyFlow

Family and personal money in one app, for Android, iPhone and the web. Family money is shared. Personal money is private, even from admins.

## Open it on your phone with Expo Go

You need a computer with [Node.js](https://nodejs.org) 22.18 or newer, and the Expo Go app for SDK 58. Keep the phone and computer on the same Wi-Fi.

1. In this folder, run `npm install` once.
2. Run `npm start`. The first start takes a minute or two.
3. Scan the QR code: with the Camera app on iPhone, or inside Expo Go on Android. Press `w` to open it in a browser instead.

On iPhone, sign in to the same Expo account in Expo Go and on the computer (`npx expo login`). If Windows asks, allow Node.js on private networks. If the phone cannot connect, check that ports 8081 and 3000 are allowed.

To load existing records: create your account and family in the app, leave `npm start` running, and in a second window run `npm run import:data -- path/to/file.import.json`. It only works on an empty family.

Everything you enter is kept in `apps/api/.data` on that computer. **Back that folder up. Deleting it deletes your records.** It is never committed to git.

## How it is built

| Part | Where | What |
|---|---|---|
| Server | `apps/api` | NestJS, Prisma 7 and PostgreSQL. API documentation is at `http://localhost:3000/docs` while it runs. |
| App | `apps/mobile` | Expo SDK 58, Expo Router, TanStack Query |
| Database rules | `apps/api/prisma/migrations` | Written by hand, because they include the posting and privacy rules Prisma cannot express |

- Without `DATABASE_URL` the server uses PGlite, a PostgreSQL that runs inside Node.js. In production set `DATABASE_URL`, `JWT_SECRET` and `NODE_ENV=production`, and run `npx prisma migrate deploy`. The role that owns the database functions needs `BYPASSRLS`.
- Money is stored as decimals and sent as text. Every posted transaction balances and cannot be edited, only reversed.
- `Db.asUser()` is the normal way to reach data: PostgreSQL itself then refuses rows the person may not see. `db.system` skips that and is only for sign-in and joining a family.
- After changing a migration, load it into an empty PostgreSQL database and run `npx prisma db pull --force` in `apps/api` to update the schema file.

`npm test` runs the server tests. `npm run typecheck -w @familyflow/mobile` checks the app and that every screen is behind sign-in.

See [docs/PROGRESS.md](docs/PROGRESS.md) for what is done and what is not.
