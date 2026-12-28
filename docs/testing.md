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
| Reports and exports | Category/currency/day/month/status SQL groups; shared filters and authorization; partial versus failed jobs; CSV/JSON streamed export; formula-like CSV cells; export row cap; query plans | Aggregates include eligible records only; failed/unfinished records are excluded; exports preserve filters, owner scope, snapshot consistency, and CSV cell safety; the category keyset plan uses its expression index |
| End-to-end | Register/sign in, upload valid and partly invalid data, observe terminal status, inspect errors, view report and export | UI and API show coherent progress and final outcomes; permissions and persisted counters remain correct |

For worker recovery and index experiments, retain before/after evidence and relevant logs without secrets. For pagination, record the consistency behavior observed when data changes between requests.

## Execution and reporting

- Use deterministic fixtures for boundary tests and seed data for large-volume tests. Record seed/generator version and parameters so another team can recreate the dataset.
- Run unit and integration suites against isolated state; reset the database and simulator state between scenarios where necessary.
- Record command, date, runtime/database versions, configuration, and pass/fail result for each suite.
- Summarize coverage gaps and performance findings; attach or link raw reports rather than relying only on a narrative.
- Keep load results and capacity conclusions in [`capacity.md`](capacity.md).

