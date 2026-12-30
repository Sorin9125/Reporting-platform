# Testing Plan

This plan turns the platform requirements into a repeatable test matrix. Tests use an isolated database and the deterministic enrichment simulator; they must not depend on paid services or uncontrolled external systems.

## Test levels and coverage

| Level | Focus | Required evidence |
|---|---|---|
| Unit | CSV field parsing, normalization, error-rate decisions, state transitions, and report calculations | Automated results for valid and invalid inputs and boundary conditions |
| Integration | API, SQLite constraints, worker, enrichment simulator, pagination, and exports | Automated tests against an isolated database and local simulator |
| End-to-end | A user uploads a CSV, follows job progress, inspects results, and views a report/export | At least one automated complete workflow |
| Load/capacity | Upload and processing workload, concurrent jobs, and report reads | Script/configuration, environment description, raw results, and summary in `capacity.md` |

Report backend statement coverage of at least **70%** and branch coverage of at least **60%**. These are project targets, not substitutes for scenario tests. Report the tool, command, report artifact, and measured percentages. Exclude generated code, dependencies, migrations, and configuration only when justified; list exclusions and identify important uncovered behavior and its risk.

### Initial M2 coverage

- **Tool:** Node.js built-in test runner coverage (`--experimental-test-coverage`), Node.js v24.22.1.
- **Command:** from `backend/`, run `npm run test:coverage`.
- **Artifact:** `backend/coverage/coverage-report.txt` (generated and ignored by Git; rerun the command to refresh it).
- **Result (2026-12-30):** 94.25% line coverage and 86.31% branch coverage across 124 passing tests. Node reports line coverage rather than per-statement coverage; line coverage is used as the available statement-coverage proxy for this initial report. Both reported metrics exceed the project targets of 70% and 60%.
- **Exclusions:** no project source exclusions are configured. The report includes migrations and configuration, while installed dependencies are not instrumented by the test runner.
- **Remaining gaps:** the aggregate clears both targets, but individual low-coverage areas include enrichment, upload, and worker configuration branches, plus placeholder report behavior. Those gaps do not replace the scenario-level requirements; report and export workflows remain planned for M3.

## Test matrix

| Area | Scenarios | Expected result |
|---|---|---|
| CSV upload | Valid file; empty file; unsupported type; size over configured limit; repeated identical upload by the same user; identical upload by a different user | Valid new file creates a queued job and returns `202`; rejected files leave no orphan upload; same-user duplicate returns the existing job as `409`; another user may import the same content independently |
| CSV structure | Exact required header; missing, unknown, duplicated, or reordered header; header-only file | Header policy is enforced consistently; structurally invalid input fails the job and is not interpreted as data |
| CSV row values | Valid values; missing/oversized `externalId`, invalid calendar date, empty/oversized category, nonnumeric amount, invalid currency, optional/missing or overlong description | Valid rows are imported; invalid data rows create row errors with source row and field/code; no row is silently discarded |
| Error threshold | 0%, exactly 10%, and above 10% invalid rows; enrichment rejection | 0% becomes `completed`; >0% through 10% becomes `partial`; >10% becomes `failed`; enrichment rejection counts as a row error |
| Job lifecycle and ASY | Prompt submission; several simultaneous jobs; duplicate claim; worker failure during a batch; restart/recovery; missing upload; enrichment timeout/retry exhaustion | HTTP submission does not wait for processing; one worker owns a claim; committed outcomes remain intact; recovery creates no duplicate or missing row outcomes; unrecoverable failures end as `failed` |
| Persistence invariants | Duplicate source row; row represented as both record and error; counters after batch commit and failure; failed job in report/export | Database and worker preserve exactly one outcome per processed row; counters match persisted outcomes; failed and unfinished jobs are excluded from reports and exports |
| Pagination and DBP | Ascending/descending cursors with duplicate sort values; empty/final page; malformed cursor; inserts between page requests; representative filtered queries | Supported ordering returns each expected row once for a fixed dataset; malformed cursors are rejected; concurrent-change behavior is documented; large lists are paged rather than loaded in full |
| Query and index evidence | At least 100,000 seeded records; representative history, records, errors, and filtered record queries; candidate index before/after comparison | Record `EXPLAIN QUERY PLAN`, read timings, import batch write timings, and rationale for retaining or rejecting each measured index |
| Authorization | Unauthenticated requests; user access to own and another user's jobs, records, errors, aggregates, and exports; admin access and user listing; registration with attempted admin role | Authentication and role/object checks are enforced; foreign job IDs do not disclose existence; registration cannot grant admin privileges |
| Reports and exports | Filters and grouping; partial versus failed jobs; streamed export over a large result set | Aggregates include eligible records only; failed/unfinished jobs are excluded; large exports stream in chunks |
| End-to-end | Register/sign in, upload valid and partly invalid data, observe terminal status, inspect errors, view report and export | UI and API show coherent progress and final outcomes; permissions and persisted counters remain correct |

For worker recovery and index experiments, retain before/after evidence and relevant logs without secrets. For pagination, record the consistency behavior observed when data changes between requests.

## Execution and reporting

- Use deterministic fixtures for boundary tests and seed data for large-volume tests. Record seed/generator version and parameters so another team can recreate the dataset.
- Run unit and integration suites against isolated state; reset the database and simulator state between scenarios where necessary.
- Run `npm run test:coverage` from `backend/` to run the suite with coverage thresholds and refresh the text report.
- Record command, date, runtime/database versions, configuration, and pass/fail result for each suite.
- Summarize coverage gaps and performance findings; attach or link raw reports rather than relying only on a narrative.
- Keep load results and capacity conclusions in [`capacity.md`](capacity.md).

## Synthetic data

Implemented in M2.8, in `backend/seeds/`. Run both commands from the `backend` folder; neither one touches `db.sqlite`.

### CSV files: `npm run seed:csv`

| Option | Default | Meaning |
|---|---|---|
| `--rows` | `100000` | Data rows per file, without the header |
| `--error-rate` | `0` | Share of invalid rows, from 0 to 1. The count is exact: `round(rows * error-rate)` |
| `--seed` | `1` | Seed of the first file. The same options always give the same bytes |
| `--files` | `1` | Number of files; each further file uses the next seed, so their contents differ |

Options go after `--`:

```bash
npm run seed:csv -- --files 5            # five distinct 100k files for the load test
npm run seed:csv -- --error-rate 0.1     # exactly 10% invalid: the job ends as partial
npm run seed:csv -- --error-rate 0.11    # above the limit: the job ends as failed
```

The files are written to `backend/seed-data` (ignored by Git). The command prints the size and SHA-256 of every file; record them with the test results. Invalid rows are spread over the whole file and take turns between eight kinds: one for each error code in [`architecture.md`](architecture.md) section 2.1, and one with two problems. A 100,000-row file is about 6 MB. `tests/seed.test.js` pins the hash of a small file, so a change to the generator that would alter recorded datasets fails the tests.

### Database: `npm run seed:db`

Creates `backend/seed.sqlite`, applies the migrations and fills it. The rows go through the real import code and a built-in enrichment simulator, so they are what an upload of the same file would give.

| Job | Owner | File | State |
|---|---|---|---|
| 1 | `ana@example.test` | 100,000 rows, 0% invalid | `completed` |
| 2 | `ana@example.test` | 100,000 rows, 10% invalid | `partial`, 10,000 row errors |
| 3 | `ana@example.test` | 5,000 rows, 20% invalid | `failed` (`ERROR_THRESHOLD_EXCEEDED`) |
| 4 | `ana@example.test` | 5,000 rows, 0% invalid | `processing`, as if interrupted before the first batch |
| 5 | `ana@example.test` | 5,000 rows, 5% invalid | `queued` |
| 6 | `bogdan@example.test` | 5,000 rows, 0% invalid | `completed` |

`admin@example.test` is the admin. All three accounts use the password `seed-password-123`; it is public, so the command refuses to run with `NODE_ENV=production`.

- **Using it:** start the backend with `DB_STORAGE=seed.sqlite npm run dev`. The worker then imports job 5; start `npm run simulator` first, or that job fails. Job 4 stays `processing` until recovery exists (M2.6).
- **Starting over:** the command refuses a database that already has users. Stop the backend, delete `backend/seed.sqlite` and run it again.
- **What is reproducible:** users, jobs with their dates, records and row errors. The job times are fixed values and not measurements. Only the password hash and the creation dates of users, records and row errors differ between runs.
- **Same file as job 1:** `npm run seed:csv` without options gives the content of job 1, so uploading it as Ana returns `409 DUPLICATE_IMPORT`.
