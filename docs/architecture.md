# Architecture, REST API & External Contract

> Task **M1.3** (M1 — Analysis & Design). Status: **draft for review**.
> Related: [`README.md`](../README.md) (topic sheet), [`../00-general-specifications.md`](../00-general-specifications.md), [`../01-architectural-challenges.md`](../01-architectural-challenges.md).
> Schema source of truth: [`backend/migrations/001-create-import-schema.js`](../backend/migrations/001-create-import-schema.js) (M1.2).

This document describes how the platform is put together, the HTTP API the SPA (and tests) use, and the contract with the external enrichment / notification service. Items marked **(planned)** do not exist in the code yet and name the task that will add them.

---

## 1. Architecture sketch

```mermaid
flowchart LR
    SPA["React + Vite SPA<br/>(frontend/)"] -- "HTTP/JSON<br/>Bearer token" --> API
    subgraph Node["Node.js process (backend/)"]
        API["Express API<br/>routes → controllers"]
        W["Import worker<br/>(polls import_jobs)"]
    end
    API -- "Sequelize" --> DB[("SQLite<br/>users, import_jobs,<br/>imported_records, row_errors")]
    W -- "Sequelize<br/>batches of 1,000 rows / tx" --> DB
    API -- "save upload" --> FS[["uploads/(sha256).csv"]]
    W -- "stream CSV" --> FS
    W -- "POST /v1/enrich" --> EXT["Enrichment service<br/>(local simulator)"]
    W -- "POST import.finished" --> HOOK["Notification webhook<br/>(optional)"]
```

| Component | Responsibility |
|---|---|
| **SPA** (`frontend/`) | Login/register, CSV upload, import history, job progress (polling), row-error inspector, dashboard and export. |
| **Express API** (`backend/routes`, `backend/controllers`) | Authentication, authorization, input validation, accepting uploads, read-only queries (paginated lists, aggregates, export). Never processes CSV rows inside an HTTP request. |
| **Import worker** (`backend/services/importWorker.js`, M2.4) | Runs in the same Node process but outside the request cycle. Claims `queued` jobs from the database, streams the CSV, calls the enrichment service, writes records in batches, and moves the job to a final state (see §1.2). Invalid rows are saved as per-row errors (§1.3, M2.5). |
| **SQLite via Sequelize** (`backend/models`, `backend/config/db.js`) | Persistent state, including the job queue itself (the `import_jobs` table). Integrity rules are enforced by constraints and triggers, not only in JavaScript. |
| **Upload storage** (`backend/middleware/csvUpload.js`, M2.2) | Uploaded files are streamed to `backend/uploads/<sha256>.csv` (`UPLOAD_DIR`), outside the database, so 100k-row files never sit in memory or in a DB column. Identical content always maps to the same file, which is never deleted by the API because an existing job may need it. |
| **Enrichment client** (`backend/services/enrichment.js`, M2.3) | `enrichBatch({ jobId, batchNumber, rows })`: calls the enrichment service with timeout and bounded retries. Called by the worker once per batch. |
| **Enrichment service** (`backend/simulator/`, M2.3) | External validation/enrichment API. A local deterministic simulator (`npm run simulator`) is used for development and tests (see §6). |

### 1.1 Main flow: upload → asynchronous processing → status

```mermaid
sequenceDiagram
    participant U as SPA
    participant A as Express API
    participant D as SQLite
    participant W as Worker
    U->>A: POST /api/imports (multipart CSV)
    A->>A: stream file to disk + compute SHA-256
    A->>D: INSERT import_jobs (userId, fileHash, status='queued')
    alt UNIQUE(userId, fileHash) violated
        A-->>U: 409 DUPLICATE_IMPORT (+ existing job id)
    else inserted
        A-->>U: 202 Accepted (job id, Location header)
    end
    loop every few seconds
        W->>D: claim oldest 'queued' job → 'processing'
        W->>W: stream CSV, validate, enrich (batches of 1,000)
        W->>D: one transaction per batch: records + row_errors + counters
        W->>D: final status: completed / partial / failed
    end
    loop until final state
        U->>A: GET /api/imports/:id
        A-->>U: status + counters (progress)
    end
```

The HTTP request returns as soon as the job row exists. It never waits for the import to finish (topic requirement: *"paginated reports without holding HTTP requests until completion"*).

### 1.2 Import worker (M2.4)

`backend/server.js` starts the worker once the API is listening. Every `WORKER_POLL_MS` it claims the oldest `queued` jobs until `WORKER_CONCURRENCY` jobs are running; a finished job frees its slot immediately. For each job (`backend/services/importProcessor.js`):

1. **Count:** stream the file once to check the header and the CSV syntax and to set `totalRows`. Progress needs the total, and the database CHECK does not allow more processed rows than `totalRows`.
2. **Import:** stream the file again. For every `WORKER_BATCH_SIZE` rows, check each row (§2.1), call the enrichment service with the valid ones, then save the records and row errors and increase `importedRowCount` and `errorRowCount` in one transaction.
3. **Finish:** set `completed`, `partial` (§1.3), or `failed` with a `failureReason` (§2.2). Batches saved before a failure stay in the database for diagnosis; reports ignore failed jobs (§4.4).

- **Memory:** only the current batch of each running job is in memory, never the whole file.
- **Write lock:** SQLite allows one writer at a time. In a prototype with five parallel 100k-row jobs, unsynchronized batch transactions made jobs fail with `SQLITE_BUSY`. `backend/utils/writeLock.js` therefore runs the worker's writes and the insert of new jobs one after another. Reading the CSV and calling the enrichment service stay outside the lock, so jobs still overlap. The lock works inside one Node process; between processes only the conditional claim (§5) protects a job.
- **Row numbers:** the header is row 1, so the first data row has `sourceRowNumber = 2`, as in a spreadsheet. Blank lines are skipped but counted in the numbering.
- **Crash recovery (M2.6):** every claim has a 60-second lease and a UUID fencing token. The worker heartbeats every 15 seconds. The poller requeues expired jobs while attempts remain; after three claims it marks them `failed` with `WORKER_CRASHED`.
- **Resume point:** each committed transaction stores `lastCommittedRow` with its records, row errors, and counters. Recovery streams the source again, skips committed rows, and resumes with the stable enrichment batch key. A batch that has not committed leaves no partial database effects.
- **Fencing:** heartbeat, batch commit, and terminal updates require the current token and an unexpired lease according to SQLite time. A stale worker cannot save a batch or overwrite a recovered job.
- **Legacy recovery:** a `processing` row without a lease cannot prove where its work stopped, so recovery marks it failed with `WORKER_CRASHED` instead of replaying rows that might already have been written before migration `005`.

### 1.3 Row validation and error policy (M2.5)

- **One outcome per row:** `backend/services/importRow.js` checks a row against §2.1. A valid row becomes a record; an invalid one becomes a single `row_errors` entry that lists all its problems. A row the enrichment service rejects is also a row error.
- **Threshold:** `MAX_ERROR_RATE` (default `0.10`) is the highest allowed `errorRowCount / totalRows`. No invalid rows gives `completed`, a rate up to and including the limit gives `partial`, and a higher rate gives `failed` with `ERROR_THRESHOLD_EXCEEDED`.
- **Early stop:** the rate is checked after every batch against the total from the counting pass. Once the limit is passed the result cannot change, so the job stops there. Its error list then covers only the rows read so far, and its progress stays below 1 unless that was the last batch.
- **Failed never becomes completed:** the worker only changes jobs that are `processing`, the CHECK allows `completed` only when every row was imported, and a trigger (migration `004`) rejects any status change of a `completed`, `partial` or `failed` job.

---

## 2. Domain model summary

Defined in M1.2. Repeated here only as far as the API depends on it.

| Table | Key columns | Integrity rules relevant to the API |
|---|---|---|
| `users` | `id`, `firstName`, `email`, `passwordHash`, `role` | `email` unique (case-insensitive); `role IN ('user','admin')`. |
| `import_jobs` | `id`, `userId`, `fileHash`, `status`, `totalRows`, `importedRowCount`, `errorRowCount` | `UNIQUE(userId, fileHash)` = **idempotency**; status CHECKs (see §5). |
| `imported_records` | `id`, `importJobId`, `sourceRowNumber`, `payload` (JSON object) | `UNIQUE(importJobId, sourceRowNumber)`; a row cannot be both a record and an error (triggers). |
| `row_errors` | `id`, `importJobId`, `sourceRowNumber`, `issues` (non-empty JSON array) | `UNIQUE(importJobId, sourceRowNumber)`. |

### 2.1 CSV row format (draft, to be finalized in M1.5)

Filtering and aggregation need known fields inside `payload`. Proposed CSV header:

| Column | Type | Rule (validated per row, §1.3) |
|---|---|---|
| `externalId` | string, 1–64 chars | required |
| `date` | `YYYY-MM-DD` | required, valid calendar date |
| `category` | string, 1–50 chars | required |
| `amount` | decimal | required, numeric |
| `currency` | ISO 4217, 3 letters | required |
| `description` | string, ≤ 255 chars | optional |

**Header rules:** the columns may be in any order and `description` may be left out. A missing required column, an unknown column or a repeated column fails the job with `INVALID_HEADER`. Spaces around values are removed. A single row may have at most 64 KB.

A valid row is stored as `imported_records.payload`, for example:
`{ "externalId": "TX-000001", "date": "2026-11-03", "category": "groceries", "amount": 42.5, "currency": "RON", "description": "...", "amountEur": 8.54 }`
(`amountEur` is added by the enrichment service, see §6).

Codes in `row_errors.issues`:

| Code | When |
|---|---|
| `MISSING_VALUE` | A required value is empty. |
| `TOO_LONG` | `externalId`, `category` or `description` is longer than allowed. |
| `INVALID_DATE` | `date` is not a real date written as `YYYY-MM-DD`. |
| `NOT_A_NUMBER` | `amount` is not a plain decimal number (`12,5` and `1e3` are not accepted). |
| `INVALID_CURRENCY` | `currency` is not three uppercase letters. |
| `WRONG_FIELD_COUNT` | The row does not have one field per header column. |
| `ENRICHMENT_REJECTED` | The enrichment service refused the row; `message` holds its reason. |

`field` is `null` for the last two, which are not tied to one column. `value` is the rejected text, cut to 100 characters, and is left out when there is none.

An invalid row is stored as `row_errors.issues`, for example:
`[{ "field": "amount", "code": "NOT_A_NUMBER", "message": "amount must be a number, such as 42.5", "value": "12.5x" }]`

### 2.2 Schema additions

The API and worker use the following lifecycle fields, added by incremental migrations after the initial schema:

| Column on `import_jobs` | Added by | Purpose |
|---|---|---|
| `originalFilename` | M2.2 (done, migration `002`) | Show the uploaded file's name in the history. Nullable, 1–255 chars. |
| `failureReason` | M2.4 (done, migration `003`) | Why a job ended `failed`; the database allows it only on failed jobs. Used now: `INVALID_HEADER`, `INVALID_CSV`, `NO_DATA_ROWS`, `SOURCE_FILE_MISSING`, `ENRICHMENT_UNAVAILABLE`, `ERROR_THRESHOLD_EXCEEDED` (M2.5), `INTERNAL_ERROR`, `WORKER_CRASHED` (M2.6). |
| `startedAt`, `finishedAt` | M2.4 (done, migration `003`) | Timing shown in the UI and used in capacity measurements. |
| `lockedBy`, `lockedUntil`, `heartbeatAt` | M2.6 (migration `005`) | Per-claim fencing token and lease timestamps. Lease comparisons use SQLite time. |
| `attemptCount` | M2.6 (migration `005`) | Number of claims; recovery fails the job once `WORKER_MAX_ATTEMPTS` is reached. |
| `lastCommittedRow` | M2.6 (migration `005`) | Source row number at the end of the last atomic batch commit; recovery skips through this checkpoint. |

---

## 3. API conventions

### 3.1 Base path and format

- All endpoints are under **`/api`** (mounted in `backend/server.js`).
- Requests and responses are JSON (`Content-Type: application/json`), except the upload (`multipart/form-data`) and CSV export (`text/csv`).
- Timestamps are ISO-8601 UTC strings. IDs are integers.
- Resource names are plural nouns (`/imports`, `/users`). The existing `GET /api/user` route from the scaffolding will be renamed to `/api/users` when M2.1 adds authentication.

### 3.2 Authentication and authorization (implemented in M2.1)

- `POST /api/auth/login` returns a signed **JWT** (`HS256`, secret from `JWT_SECRET`, expiry e.g. 1 h) with `{ sub: userId, role }`.
- Every other endpoint (except register/login) requires `Authorization: Bearer <token>`.
- Roles:
  - **`user`**: may upload and read **only their own** imports, records, errors, aggregates and exports.
  - **`admin`**: everything a user can do, plus read access to **all** users' imports and the user list.
- **Object-level checks:** every `/api/imports/:id/...` request loads the job and checks `job.userId === token.sub` (or role `admin`). For a job owned by someone else the API answers **404**, not 403, so it does not reveal that the job exists.
- Passwords are hashed (bcrypt/argon2, decided in M2.1); `passwordHash` is never returned in any response or log.
- **CORS:** only the SPA origin (`CORS_ORIGIN`, default `http://localhost:5173` for Vite dev) is allowed. Tokens travel in the `Authorization` header, not in cookies, so no CSRF token is needed.

### 3.3 Error format

Every error response has the same shape:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Request validation failed",
    "details": [{ "field": "pageSize", "message": "must be between 1 and 100" }]
  }
}
```

`details` is optional. Internal errors (500) never include stack traces or raw database errors in the response; they are logged on the server instead.

| HTTP | `code` examples | When |
|---|---|---|
| 400 | `VALIDATION_FAILED`, `INVALID_CURSOR` | Bad query/body parameters. |
| 401 | `UNAUTHENTICATED`, `TOKEN_EXPIRED` | Missing/invalid/expired token, wrong credentials. |
| 403 | `FORBIDDEN` | Authenticated, but the role is not allowed (e.g. user calling an admin endpoint). |
| 404 | `NOT_FOUND` | Unknown resource, or a job that belongs to another user. |
| 409 | `DUPLICATE_IMPORT`, `EMAIL_TAKEN`, `JOB_NOT_FINISHED` | Conflicts with existing state or a DB unique constraint. |
| 413 | `FILE_TOO_LARGE` | Upload exceeds `MAX_UPLOAD_MB`. |
| 415 | `UNSUPPORTED_FILE_TYPE` | Upload is not a `.csv` / `text/csv` file. |
| 500 | `INTERNAL_ERROR` | Unexpected server error. |
| 501 | `NOT_IMPLEMENTED` | Endpoint is routed but its task is not done yet; `details.task` names the task (temporary, see §4.1). |

### 3.4 Pagination, filtering and sorting

Two pagination styles are used, chosen per collection size (the trade-off is recorded in the DBP ADR, M1.4):

**Offset pagination**: for small collections (import history, users).

- Query: `page` (default `1`), `pageSize` (default `20`, max `100`).
- Response:
  ```json
  { "data": [ ... ], "pagination": { "page": 1, "pageSize": 20, "total": 57, "totalPages": 3 } }
  ```

**Cursor (keyset) pagination**: for large collections (records and row errors, up to 100k+ rows per job).

- Query: `limit` (default `50`, max `500`), `cursor` (opaque string from the previous response; omit for the first page).
- The cursor is base64url-encoded JSON holding the last row's sort value and `id`, e.g. `{"v":"2026-11-03","id":1234}`. The next page uses a keyset predicate and matching `ORDER BY` over the allowlisted sort field plus `id`: ascending uses `>` and descending uses `<` for the tuple comparison. Fetch `:limit + 1` rows to determine whether another page exists. This avoids walking past all earlier rows on deep pages.
- Response:
  ```json
  { "data": [ ... ], "pagination": { "limit": 50, "nextCursor": "eyJ2Ijo...", "hasMore": true } }
  ```
- No `total` is computed for these lists (a `COUNT(*)` over 100k rows on every page is wasteful); the job's counters (`importedRowCount`, `errorRowCount`) already give the totals.

**Sorting**: `sort=<field>` ascending, `sort=-<field>` descending. Only fields listed per endpoint are accepted; anything else returns 400. Sort and filter values are always passed as bound parameters, never concatenated into SQL.

---

## 4. Endpoints

Legend for **Access**: `public` = no token; `user` = any logged-in user, own data only; `admin` = admin only.

### 4.1 Overview

| Method | Path | Access | Purpose | Task |
|---|---|---|---|---|
| POST | `/api/auth/register` | public | Create a regular user account | M2.1 |
| POST | `/api/auth/login` | public | Get a JWT | M2.1 |
| GET | `/api/auth/me` | user | Current user profile | M2.1 |
| POST | `/api/imports` | user | Upload a CSV, create a job (**202**) | M2.2 |
| GET | `/api/imports` | user / admin | Import history (paginated, filterable) | M2.2 / M3.1 |
| GET | `/api/imports/:id` | user (owner) / admin | Job status and progress | M2.4 |
| GET | `/api/imports/:id/records` | user (owner) / admin | Imported rows (cursor pagination) | M3.1 |
| GET | `/api/imports/:id/errors` | user (owner) / admin | Per-row errors (cursor pagination) | M2.5 / M3.1 |
| GET | `/api/reports/aggregates` | user / admin | Grouped totals for charts | M3.2 |
| GET | `/api/reports/export` | user / admin | Streamed CSV/JSON export | M3.2 |
| GET | `/api/users` | admin | List users | M2.1 |

**Skeleton status:** every endpoint above except `/api/users` is already wired in `backend/routes` → `backend/controllers` (`auth`, `import`, `report`). `POST /api/imports` and a basic `GET /api/imports` (M2.2), `GET /api/imports/:id` (M2.4) and a basic `GET /api/imports/:id/errors` (M2.5) are implemented; the others answer `501 NOT_IMPLEMENTED` until their task replaces the controller body. `backend/tests/routes.test.js` checks the wiring. `/api/users` stays on the existing `/api/user` route until M2.1 renames it.

### 4.2 Auth

#### `POST /api/auth/register`

```json
// request
{ "firstName": "Ana", "email": "ana@example.com", "password": "at-least-8-chars" }
```

- `201 Created` → `{ "id": 7, "firstName": "Ana", "email": "ana@example.com", "role": "user" }`
- `400 VALIDATION_FAILED` (missing field, invalid email, password shorter than 8), `409 EMAIL_TAKEN`.
- The role is always `user`; it can never be set through this endpoint. A test admin comes from the seed script (`npm run seed:db`, see [`testing.md`](testing.md)).

#### `POST /api/auth/login`

```json
// request
{ "email": "ana@example.com", "password": "..." }
```

- `200 OK` → `{ "token": "<jwt>", "user": { "id": 7, "firstName": "Ana", "email": "ana@example.com", "role": "user" } }`
- `401 UNAUTHENTICATED` with the same message for an unknown email and a wrong password.

#### `GET /api/auth/me`

- `200 OK` → `{ "id": 7, "firstName": "Ana", "email": "ana@example.com", "role": "user" }`
- `401` if the token is missing, invalid or expired.

### 4.3 Imports

#### `POST /api/imports`: upload a CSV

- Request: `multipart/form-data` with one field **`file`** (the CSV).
- What the API does, inside the request:
  1. Streams the file to `uploads/` while computing its **SHA-256** (the file is never fully loaded into memory).
  2. Cheap checks only: non-empty, `.csv` extension with a CSV-like MIME type (`text/csv`, `application/csv`, `text/plain`, `application/vnd.ms-excel` or `application/octet-stream`, since browsers differ), size ≤ `MAX_UPLOAD_MB`. The response is sent only after the whole body has been read; a rejected upload leaves no file behind.
  3. Inserts an `import_jobs` row with `status = 'queued'`. The DB constraint `UNIQUE(userId, fileHash)` decides whether this is a duplicate, so two simultaneous uploads of the same file cannot both succeed.
- Row validation, header validation and counting happen later in the worker, not here.

Responses:

- `202 Accepted`, header `Location: /api/imports/42`
  ```json
  { "id": 42, "status": "queued", "fileHash": "9f86d0...0f00a08", "originalFilename": "november.csv", "createdAt": "2026-12-18T10:00:00.000Z" }
  ```
- `409 DUPLICATE_IMPORT`: the same user already uploaded a file with identical content. The existing job is returned so the SPA can link to it:
  ```json
  { "error": { "code": "DUPLICATE_IMPORT", "message": "This file was already imported", "details": { "existingJobId": 17, "status": "completed" } } }
  ```
- `400` (no `file` field / empty file), `401`, `413 FILE_TOO_LARGE`, `415 UNSUPPORTED_FILE_TYPE`.

Idempotency is **per user**: two different users may import the same file (the constraint is on `(userId, fileHash)`).

#### `GET /api/imports`: import history

> **Implemented so far (M2.2):** the caller's own jobs, `page`/`pageSize`, newest first (`createdAt` DESC, then `id` DESC). The filters, `sort`, and admin `userId` below are added in M3.1.

| Query param | Values | Notes |
|---|---|---|
| `page`, `pageSize` | see §3.4 | offset pagination |
| `status` | `queued` \| `processing` \| `completed` \| `partial` \| `failed` | optional; may repeat (`status=failed&status=partial`) |
| `from`, `to` | ISO date | filter on `createdAt` |
| `sort` | `createdAt` (default `-createdAt`), `status`, `totalRows`, `errorRowCount` | |
| `userId` | integer | **admin only**; regular users always get their own jobs and receive 403 if they send it |

`200 OK`:

```json
{
  "data": [
    {
      "id": 42, "userId": 7, "fileHash": "9f86d0...0f00a08", "originalFilename": "november.csv", "status": "partial",
      "totalRows": 100000, "importedRowCount": 99820, "errorRowCount": 180,
      "createdAt": "2026-12-18T10:00:00.000Z", "updatedAt": "2026-12-18T10:01:12.000Z"
    }
  ],
  "pagination": { "page": 1, "pageSize": 20, "total": 1, "totalPages": 1 }
}
```

#### `GET /api/imports/:id`: job status and progress

Polled by the SPA (e.g. every 2 s) until the status is final.

`200 OK`:

```json
{
  "id": 42, "userId": 7, "fileHash": "9f86d0...0f00a08", "originalFilename": "november.csv", "status": "processing",
  "totalRows": 100000, "importedRowCount": 35000, "errorRowCount": 61,
  "progress": 0.3506, "failureReason": null,
  "createdAt": "2026-12-18T10:00:00.000Z", "updatedAt": "2026-12-18T10:00:31.000Z",
  "startedAt": "2026-12-18T10:00:01.000Z", "finishedAt": null
}
```

- `progress = (importedRowCount + errorRowCount) / totalRows`, or `0` while `totalRows = 0` (still `queued`, or the worker has not finished counting rows yet). It is computed by the API, not stored, and rounded down to 4 decimals, so `1` always means every row.
- Counters only move forward when a batch transaction commits, so the progress shown always matches what is actually in the database.
- `404` for an unknown job or a job owned by another user.

#### `GET /api/imports/:id/records`: imported rows

| Query param | Values |
|---|---|
| `limit`, `cursor` | see §3.4 (cursor pagination) |
| `category` | exact match |
| `currency` | exact match |
| `dateFrom`, `dateTo` | `YYYY-MM-DD`, inclusive |
| `minAmount`, `maxAmount` | number |
| `q` | substring match on `externalId` / `description` |
| `sort` | `sourceRowNumber` (default), `date`, `amount`, `category` (each also with `-`) |

Filters on payload fields use `json_extract(payload, '$.<field>')`. Which of them get expression/composite indexes is decided by measurement in M3.3.

`200 OK`:

```json
{
  "data": [
    {
      "id": 90001, "sourceRowNumber": 2,
      "payload": { "externalId": "TX-000001", "date": "2026-11-03", "category": "groceries", "amount": 42.5, "currency": "RON", "amountEur": 8.54 }
    }
  ],
  "pagination": { "limit": 50, "nextCursor": "eyJ2IjoyLCJpZCI6OTAwMDF9", "hasMore": true }
}
```

Records can be read while the job is still `processing` (they show the batches committed so far).

#### `GET /api/imports/:id/errors`: per-row errors

> **Implemented so far (M2.5):** `limit` and `cursor`, ordered by `sourceRowNumber`. The `field` and `code` filters and the descending sort below are added in M3.1.

| Query param | Values |
|---|---|
| `limit`, `cursor` | see §3.4 |
| `field` | only errors that have an issue on this column |
| `code` | only errors that have an issue with this code (e.g. `NOT_A_NUMBER`, `MISSING_VALUE`, `INVALID_DATE`, `ENRICHMENT_REJECTED`) |
| `sort` | `sourceRowNumber` (default) or `-sourceRowNumber` |

`200 OK`:

```json
{
  "data": [
    {
      "id": 311, "sourceRowNumber": 1544,
      "issues": [{ "field": "amount", "code": "NOT_A_NUMBER", "message": "amount must be a number, such as 42.5", "value": "12.5x" }]
    }
  ],
  "pagination": { "limit": 50, "nextCursor": null, "hasMore": false }
}
```

### 4.4 Reports

Reports only use data from jobs whose status is **`completed` or `partial`**. Rows of `queued`, `processing` and `failed` jobs are always excluded, so a failed or unfinished import can never show up in a chart or export as if it were done.

#### `GET /api/reports/aggregates`

| Query param | Values |
|---|---|
| `groupBy` | **required**: `category` \| `currency` \| `day` \| `month` \| `status` |
| `importJobId` | optional, restrict to one job (must be visible to the caller) |
| `dateFrom`, `dateTo`, `category`, `currency` | same filters as records |
| `userId` | admin only |

- `groupBy=category|currency|day|month` groups **imported records** (`GROUP BY` in SQL, never in JavaScript) and returns `count`, `sumAmountEur`, `avgAmountEur`.
- `groupBy=status` groups **import jobs** and returns the number of jobs per status (dashboard "job health" chart). This one includes all statuses.

`200 OK` (`groupBy=category`):

```json
{
  "groupBy": "category",
  "data": [
    { "key": "groceries", "count": 25013, "sumAmountEur": 212480.33, "avgAmountEur": 8.49 },
    { "key": "transport", "count": 18200, "sumAmountEur": 90110.10, "avgAmountEur": 4.95 }
  ]
}
```

`400` for a missing or unknown `groupBy`.

#### `GET /api/reports/export`

- Same filters as `/api/reports/aggregates` (without `groupBy`), plus `format=csv` (default) or `format=json`.
- The response is **streamed**: rows are read from SQLite in chunks (keyset, e.g. 1,000 at a time) and written to the response, so the export of 100k rows never builds the whole file in memory.
- Headers: `Content-Type: text/csv; charset=utf-8` (or `application/json`) and `Content-Disposition: attachment; filename="report-2026-12-18.csv"`.
- `409 JOB_NOT_FINISHED` if `importJobId` points to a job that is not `completed`/`partial`.

### 4.5 Admin

#### `GET /api/users`

- `admin` only (`403 FORBIDDEN` for regular users).
- Offset pagination; `sort` = `createdAt` | `email`; optional `role` filter.
- Returns `id`, `firstName`, `email`, `role`, `createdAt`, never `passwordHash`.

Admins see all imports through `GET /api/imports?userId=...` and can open any job's detail, records and errors. There is no admin endpoint to edit or delete imported data.

---

## 5. Import job state machine

The status values are the ones enforced by the `import_jobs.status` CHECK constraint (lowercase). The Task Breakdown's `PENDING` is the same state as `queued`.

```mermaid
stateDiagram-v2
    [*] --> queued: POST /api/imports (202)
    queued --> processing: worker claims job
    processing --> completed: all rows valid
    processing --> partial: some invalid rows, error rate ≤ threshold
    processing --> failed: bad header, error rate > threshold, enrichment unavailable or unrecoverable crash
    processing --> queued: recovery after worker crash (M2.6, if resumable)
    completed --> [*]
    partial --> [*]
    failed --> [*]
```

| Transition | Actor | Condition | Enforced by |
|---|---|---|---|
| → `queued` | API (upload) | new `(userId, fileHash)` | `UNIQUE(userId, fileHash)` |
| `queued` → `processing` | worker | atomic claim sets a fresh token, increments attempts, and creates a lease | conditional update (no double claim) |
| `processing` → `completed` | worker | `errorRowCount = 0` and `importedRowCount = totalRows` | DB CHECK |
| `processing` → `partial` | worker | `errorRowCount > 0`, all rows accounted for, error rate ≤ `MAX_ERROR_RATE` | DB CHECK (counts) + worker (threshold, M2.5) |
| `processing` → `failed` | worker / recovery | any failure reason in §2.2 | worker; `failed` is never shown as `completed` because `completed` is only allowed by the CHECK when every row was imported |
| `processing` → `queued` | worker recovery poll | lease expired and attempts remain; resume from `lastCommittedRow` | migration `005`, `recoverExpiredJobs()` |
| `processing` → `failed` | worker recovery poll | lease expired and maximum attempts reached | migration `005`, `recoverExpiredJobs()` (`WORKER_CRASHED`) |

`completed`, `partial` and `failed` are final: no endpoint changes them, and the API has no endpoint to set a status directly. Clients only read the status.

---

## 6. External integration contract

The topic requires one external service integration (general spec §3.7). We use an **enrichment/validation service** called by the worker during import, plus an optional **notification webhook** called when a job finishes. In development and tests the enrichment service is a **local deterministic simulator** (M2.3), so failure scenarios are free and reproducible. The webhook is not implemented yet (see §6.2).

### 6.1 Enrichment service

Purpose: for each valid row, normalize the category name and convert `amount` to EUR (`amountEur`), which the reports aggregate on. The service may also reject a row (e.g. unknown currency).

**Request**: one call per batch (up to 1,000 rows):

```http
POST {ENRICHMENT_BASE_URL}/v1/enrich
Content-Type: application/json
Idempotency-Key: job-42-batch-7
```

```json
{
  "rows": [
    { "rowNumber": 7001, "category": "Groceries ", "amount": 42.5, "currency": "RON", "date": "2026-11-03" }
  ]
}
```

**Response** `200 OK`:

```json
{
  "results": [
    { "rowNumber": 7001, "status": "ok", "category": "groceries", "amountEur": 8.54, "rate": 0.201 },
    { "rowNumber": 7002, "status": "rejected", "reason": "UNKNOWN_CURRENCY" }
  ]
}
```

- A `rejected` row becomes a `row_errors` entry with code `ENRICHMENT_REJECTED` and counts toward `errorRowCount`.
- The same `Idempotency-Key` always gets the same answer, so retrying a batch is safe.

**Client rules (worker side):**

| Situation | Behaviour |
|---|---|
| Timeout | Each call has a timeout of `ENRICHMENT_TIMEOUT_MS` (default 2000 ms), using `AbortSignal.timeout` with native `fetch`. It also covers reading the response body. |
| `5xx`, timeout, network error | Retry up to `ENRICHMENT_MAX_RETRIES` (default 3) with exponential backoff (e.g. 200 ms, 400 ms, 800 ms + jitter). |
| `429 Too Many Requests` | Wait for `Retry-After` (seconds, capped at 5 s) if present, otherwise use the backoff above; counts as a retry. |
| Other `4xx` | Not retried; the batch fails (programming/contract error). |
| Duplicate or repeated results for the same `rowNumber` | The client keeps the first result per `rowNumber`. Even if a duplicate slipped through, `UNIQUE(importJobId, sourceRowNumber)` stops the row from being stored twice. |
| Missing `rowNumber`, malformed result or unreadable JSON in the response | Treated as a failed call and retried. |
| Retries exhausted | `enrichBatch` throws an `EnrichmentError` with `code = ENRICHMENT_UNAVAILABLE`. Nothing from the batch is stored and the job ends `failed` with that code as `failureReason`. Rows are never imported half-enriched. |

**Order of work in the worker (M2.4):** call `enrichBatch` **before** opening the batch transaction. With the default settings a batch that keeps timing out takes about 10 s to fail (4 calls × 2 s plus backoff), and up to about 23 s if the service also asks for the longest accepted `Retry-After`. SQLite allows one writer at a time, so waiting inside a transaction would block uploads and other jobs. The 60-second lease exceeds that timeout; the 15-second heartbeat extends it during longer processing.

**Simulator** (`ENRICHMENT_MODE`): `ok` (default) · `timeout` (never answers in time) · `error` (always 500) · `rate_limit` (429 with `Retry-After: 1`) · `duplicate` (repeats some results) · `flaky` (the first `ENRICHMENT_SEED` calls for each `Idempotency-Key` fail with 500, then calls succeed). Tests can also force a mode for one call with the header `X-Simulate: <mode>`. Exchange rates in the simulator are a fixed table (EUR, RON, USD, GBP, CHF, PLN, HUF), so results are reproducible; any other currency is rejected. The simulator accepts at most 1,000 rows per call, so `WORKER_BATCH_SIZE` must not exceed that.

### 6.2 Notification webhook (optional, planned)

> **Not implemented.** Left out of M2.3 and M2.4: it is optional, and the enrichment service already covers the required external integration. Also left out of M2.5.

When a job reaches a final state, the worker sends one event to `NOTIFY_WEBHOOK_URL` (if set). This is also the hook for the optional *scheduled recurring reports* extension.

```http
POST {NOTIFY_WEBHOOK_URL}
Content-Type: application/json
X-Event-Id: import-42-finished
X-Signature: sha256=<hex HMAC-SHA256 of the raw body using NOTIFY_WEBHOOK_SECRET>
```

```json
{
  "event": "import.finished",
  "eventId": "import-42-finished",
  "occurredAt": "2026-12-18T10:01:12.000Z",
  "job": { "id": 42, "userId": 7, "status": "partial", "totalRows": 100000, "importedRowCount": 99820, "errorRowCount": 180 }
}
```

- The receiver must answer `2xx`. The worker retries up to 3 times with backoff; after that it only logs the failure.
- `eventId` is stable, so receivers can ignore duplicates.
- The webhook is **best effort**: its success or failure never changes the job's status. No personal data beyond ids and counters is sent.

---

## 7. Configuration

Environment variables introduced by this design (added to `backend/.env.example` by the tasks that implement them; existing ones: `PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_STORAGE`):

| Variable | Default | Used by |
|---|---|---|
| `JWT_SECRET` | none (required) | auth (M2.1) |
| `JWT_EXPIRES_IN` | `1h` | auth (M2.1) |
| `CORS_ORIGIN` | `http://localhost:5173` | API |
| `UPLOAD_DIR` | `./uploads` (relative to `backend/`) | upload + worker (M2.2) |
| `MAX_UPLOAD_MB` | `50` | upload (M2.2) |
| `WORKER_POLL_MS` | `2000` | worker (M2.4) |
| `WORKER_BATCH_SIZE` | `1000` (also the maximum) | worker (M2.4) |
| `WORKER_CONCURRENCY` | `5` | worker (M2.4) |
| `WORKER_LEASE_MS` | `60000` | worker lease TTL (M2.6) |
| `WORKER_HEARTBEAT_MS` | `15000` | worker heartbeat interval; must be shorter than lease TTL (M2.6) |
| `WORKER_MAX_ATTEMPTS` | `3` | maximum claims before crash recovery marks the job failed (M2.6) |
| `MAX_ERROR_RATE` | `0.10` (0 to 1) | error policy (M2.5) |
| `ENRICHMENT_BASE_URL` | `http://127.0.0.1:4010` | enrichment client and simulator port (M2.3) |
| `ENRICHMENT_TIMEOUT_MS` | `2000` | enrichment client (M2.3) |
| `ENRICHMENT_MAX_RETRIES` | `3` | enrichment client (M2.3) |
| `ENRICHMENT_MODE`, `ENRICHMENT_SEED` | `ok`, `1` | simulator (M2.3) |
| `NOTIFY_WEBHOOK_URL`, `NOTIFY_WEBHOOK_SECRET` | unset (disabled) | webhook (planned) |

---

## 8. Open points for later tasks

- **M1.4 (ADRs):** in-process worker vs. persistent queue, resume vs. fail after a crash, offset vs. cursor pagination, which composite/expression indexes to add.
- **M1.5:** finalize the CSV columns in §2.1.
- **Manual retry after a final failure:** `UNIQUE(userId, fileHash)` blocks uploading the same file again, and final `failed` jobs cannot be reopened. M2.6 only retries jobs whose worker lease expires before the attempt limit. A user-facing/manual retry policy would need a separate design change.
