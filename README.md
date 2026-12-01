# Ermald

A very green community store for Spring `.sapp` packages — like Cydia, but green.

```markdown
ermald/
├── spring-app/     The Ermald app itself (com.ermald.store) — pack with spring_pack.py
├── ermald.sapp     Ready-to-install build
├── server/         Standalone self-hostable repo server (Bun, zero deps)
└── uploads/        The hosted demo repo's packages (no longer includes the Ermald build itself)
```

## The app

- **Install** tab: browses the repo (`GET /api/ermald/catalog`) with each package's real icon pulled from the repo into `files/`, a **Refresh** button in the nav bar, and tap-through detail pages — **Get** opens the `.sapp` URL in Spring's Safari so you can install it from there, **Save** keeps a copy in Ermald's folder.
- **Library** tab: the `.sapp` files saved in Ermald's folder; tap one to upload it back to the repo or delete it.
- **About** tab: version, how installing works, and the current repo (view, change, reset).
- The bundled repo is `https://stellarman.zo.space/api/ermald`, editable in About.

## The server (self-hosting)

Two options:

**1. zo.space routes (already live here):** `/_api/ermald/` holds the three routes —
`/api/ermald/catalog`, `/api/ermald/upload`, `/api/ermald/app/:file`. Uploads land in
`Projects/ermald/uploads/` on the same server, so the repo is self-hosting already.

**2. Anywhere else:** `file server/server.ts` is a single-file Bun server with the same API:

```bash
bun server.ts [port] [uploads-dir]     # defaults: 8080, ./uploads
```

Then point the app's About screen at `http://your-host/api/ermald`
(HTTP works for plain fetch, but `files.download` needs https — put it behind TLS).

API surface (identical on both):

| Endpoint | What it does |
| --- | --- |
| `GET /api/ermald/catalog` | JSON list of every uploaded `.sapp`, with name/version/icon parsed from each package |
| `POST /api/ermald/upload?name=x.sapp` | Upload a package: the raw `.sapp` bytes, or the JSON the app sends (`{ name, data }` with the bytes base64-encoded in `data` — the app's `fetch` can only send strings), up to 100 MB. Rejects non-`.sapp` bodies, packages without `file app.json`, and overwriting an existing `id` at a lower or equal build unless `?force=1` |
| `GET /api/ermald/app/<file>.sapp` | The raw package (`?file=icon` extracts `file icon.png`) |
| `GET /api/ermald/app/<file>.sapp?file=icon&px=N` | The icon resized to N×N — the phone draws table-row art at its own size, so rows fetch `&px=60`; cached in `uploads/.icons/` |

## The seed app

`apps/` on the repo's disk holds **WeirdMM** (`weird.mm`) — the grouped-list +
alert demo from earlier in this project, re-uploaded as a legit package.