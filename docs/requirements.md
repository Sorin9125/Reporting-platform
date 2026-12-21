# Product Requirements and Domain Rules

> Task **M1.1** (M1 — Analysis & Design). Status: **approved baseline**.
> Related: [`README.md`](../README.md), [`../00-general-specifications.md`](../00-general-specifications.md), [`../01-architectural-challenges.md`](../01-architectural-challenges.md), and [`architecture.md`](architecture.md).

## 1. Goal

The platform lets users upload CSV data, validate and process it asynchronously, inspect import results, and generate aggregated reports and exports. It must handle the topic workload of files with at least 100,000 rows and five concurrent jobs without keeping an HTTP request open for the duration of processing.

## 2. Roles and access rules

Authentication and authorization are enforced by the backend on every protected operation. Hiding controls in the frontend is not an authorization boundary.

| Capability | Regular User (`user`) | Admin (`admin`) |
|---|---|---|
| Register/sign in and view own profile | Yes | Yes |
| Upload CSV and view own import history, status, records, and row errors | Own data | Own and all users' data |
| Generate reports and exports | Own data | Own and all users' data |
| List user accounts | No | Yes, read-only |
| Change roles, disable accounts, or edit/delete imports and records | No | No |

Every import detail, records, errors, aggregate, and export request must enforce ownership at the resource level. A regular user requesting another user's job receives `404 NOT_FOUND`, so the response does not disclose whether that job exists. Admin cross-user access is read-only. Registration always creates a regular user; callers cannot assign or elevate their own role. Responses and logs must never expose password hashes, passwords, bearer tokens, or other authentication secrets.

## 3. User flows and acceptance criteria

### Flow 1 — Create an account and sign in

1. A visitor submits first name, email, and password.
2. The system validates the fields, creates a regular-user account, and allows the user to sign in.
3. The user can retrieve their profile while authenticated.

**Acceptance criteria:** valid registration creates a `user`; duplicate email and invalid fields return documented client errors; a caller cannot choose `admin`; invalid credentials return the same generic authentication failure; protected operations reject missing, invalid, or expired credentials.

### Flow 2 — Upload a CSV and follow processing

1. An authenticated user submits one CSV file.
2. The system performs upload-level checks, creates an import job, and responds without waiting for row processing.
3. The user sees the job in their history and can follow its status and counters until it reaches a final state.

**Acceptance criteria:** valid new content returns `202 Accepted` with a job identifier and initial `queued` status; a repeat upload by the same user returns `409 DUPLICATE_IMPORT` and identifies the existing job; empty, oversized, or unsupported uploads are rejected without leaving an orphan upload; progress and counters reflect committed work; another user cannot view the job.

### Flow 3 — Inspect errors and use import results

1. A user opens a completed or partial import.
2. The user reviews accepted records and field-level errors, then views filtered aggregates or exports reportable data.

**Acceptance criteria:** each invalid row is represented by its source row number and one or more actionable issue codes; valid rows in a partial job remain available; completed and partial jobs may contribute to reports; queued, processing, and failed jobs never contribute to record aggregates or exports; report collections support the documented filtering, sorting, and pagination; another user's data remains inaccessible to a regular user.

### Flow 4 — Admin reviews users and cross-user imports

1. An admin opens the user list and selects a user's import history.
2. The admin may inspect that user's import status, records, row errors, reports, and exports.
3. The admin cannot change account roles or mutate/delete imports or imported data.

**Acceptance criteria:** an admin can list users without receiving password hashes and can read cross-user import data; a regular user receives `403 FORBIDDEN` for the user list and cannot use admin-only cross-user filters; admin access does not expose secrets and all mutations remain unavailable.

## 4. Import job state machine

The ticket's `PENDING` state maps to the existing API and database value `queued`. Status values are lowercase in storage and responses.

```mermaid
stateDiagram-v2
    [*] --> queued: API accepts a new import
    queued --> processing: worker atomically claims job
    processing --> completed: all data rows are valid
    processing --> partial: invalid-row rate is greater than 0% and at most 10%
    processing --> failed: invalid-row rate exceeds 10% or processing cannot complete
    processing --> queued: recovery when job is resumable
    completed --> [*]
    partial --> [*]
    failed --> [*]
```

| Transition | Actor | Rule |
|---|---|---|
| New → `queued` | API | Upload passes file-level validation and `(userId, fileHash)` is new. The database uniqueness constraint is the final duplicate guard. |
| `queued` → `processing` | Worker | An atomic conditional claim succeeds; only one worker may claim the job. |
| `processing` → `completed` | Worker | All data rows are valid and accounted for; `errorRowCount = 0`. |
| `processing` → `partial` | Worker | All rows are accounted for; at least one row is invalid and the invalid-row rate is at most 10%. |
| `processing` → `failed` | Worker/recovery | The invalid-row rate exceeds 10%, the header is invalid, enrichment remains unavailable after retries, or an unrecoverable processing failure occurs. |
| `processing` → `queued` | Recovery worker | Only when the job can safely resume after a worker interruption. |

The API is read-only with respect to job status. `completed`, `partial`, and `failed` are final and cannot transition again. Repeated upload attempts do not create or apply a second import. A failed job is never presented as completed.

## 5. Partially invalid data policy

- The invalid-row rate is `errorRowCount / totalRows`, where `totalRows` counts data rows and excludes the header. The threshold is inclusive at **10%**: exactly 10% is `partial`; any rate above 10% is `failed`.
- At 0% invalid rows, the job is `completed`. At a rate greater than 0% and at most 10%, valid rows are retained and reportable; invalid rows are retained as row errors and excluded from reports.
- Above 10%, the job is `failed`. Any valid rows already persisted remain associated with the failed job for diagnosis, but are excluded from user reports and exports. They must not be presented as a completed or partial result.
- A structurally invalid or missing required CSV header fails the whole job because row interpretation cannot be trusted. A row with invalid field values is recorded as an error while other rows continue, subject to the threshold.
- Enrichment rejection is a row error and counts toward the threshold. A service outage or invalid service contract that persists after configured retries is a job-level failure; the affected batch must not be stored half-enriched.
- For every processed data row, persist exactly one outcome: an imported record or a row-error entry. Counters advance with committed batches and must agree with persisted outcomes. An invalid row is not silently dropped or partially imported.
- Error details identify the source row and issue field/code/message. Do not include secrets or sensitive internal diagnostics in user-facing errors.

## 6. Security and validation requirements

- Validate and normalize all request parameters, uploaded metadata, CSV headers, and row values on the server. Use allowlisted sort/filter fields and parameterized database queries.
- Enforce authentication, role checks, and object ownership on each protected API operation. Database constraints must back critical invariants such as role/status values, unique imports, and one outcome per source row.
- Apply upload size/type checks and stream large uploads and exports; never trust the submitted filename or MIME type as the only evidence of content.
- Return consistent error shapes without stack traces or raw database errors. Keep secrets and credentials out of responses and logs.

## 7. Verification scenarios

Automated verification must cover at least:

- Each allowed status transition and rejected transition, including repeated claims, attempts to change final states, and resumable versus unrecoverable worker interruption.
- User registration cannot set an admin role; regular-user and admin authorization for user lists, cross-user histories, job details, records, errors, aggregates, and exports.
- Unknown and foreign-owned job IDs do not disclose the existence of another user's job; authentication failures do not reveal whether an email account exists.
- Duplicate uploads from the same user are idempotent, including simultaneous submissions; different users may upload identical content independently.
- Zero invalid rows → `completed`; a nonzero rate at or below 10% → `partial`; a rate over 10% → `failed`; invalid header → `failed`; enrichment row rejection counts as an invalid row.
- Failed and unfinished jobs are excluded from reports and exports, while valid rows from partial jobs remain reportable and row errors remain inspectable by authorized users.
- Large-file processing and export remain asynchronous/streamed, and row/counter invariants hold across batch commits and failures.
