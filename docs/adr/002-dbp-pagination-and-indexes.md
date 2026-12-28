# ADR 002: Pagination and indexes for data-intensive queries

- **Status:** Accepted
- **Date:** 2026-12-28
- **Related:** [Architecture](../architecture.md) sections 3.4 and 4; [Requirements](../requirements.md) sections 3 and 7

## Context

The platform must inspect imports containing at least 100,000 rows while supporting filters and sorting without loading the full result set into memory. The API contract already uses offset pagination for small import-history and user lists, and cursor (keyset) pagination for per-import records and row errors. SQLite is the current database. Existing indexes cover `(userId, status)`, per-job record/error access, and uniqueness of `(importJobId, sourceRowNumber)`; payload-field filter indexes are deferred to measurement.

## Options

### Pagination

- **Offset pagination** (`LIMIT`/`OFFSET`, usually with a total count) is simple, supports direct page navigation, and fits small collections. Deep offsets require the database to walk past earlier rows, and inserts/deletes between requests can shift page contents.
- **Cursor/keyset pagination** continues after the last ordered key and avoids walking all preceding rows on deep pages. It needs a stable, unique ordering and opaque cursor validation; it does not naturally provide arbitrary page numbers or an exact total and can still observe concurrent changes according to the chosen ordering.

### Indexing

- Keep only primary and integrity indexes: low write overhead and storage use, but read queries may scan large per-job result sets.
- Add composite and, where supported and justified, expression indexes for measured filter/order patterns: can reduce scans and sorting, at the cost of slower batch writes, additional storage, and migration complexity.

## Decision

Keep the current mixed pagination contract. Use offset pagination for `GET /api/imports` and `GET /api/users`; use cursor pagination for `GET /api/imports/:id/records` and `/errors`, and keyset chunking for exports. Follow the architecture's cursor shape, which carries the last sort value and `id`; ensure the comparison and ordering match the selected allowlisted sort, including descending sorts. Reject malformed cursors with the documented validation error. The architecture explicitly omits totals for large record/error lists and points to job counters for totals.

Keep the existing uniqueness and user/status indexes. Add `(importJobId, id)` for record keyset chunks and `(userId, createdAt, status)` for status reports over a date window. Add expression indexes led by `importJobId` for the supported JSON date/category/currency filters. Drop the old single-column record job index because it is a left-prefix duplicate of `(importJobId, id)`. Migration `005-add-reporting-indexes.js` applies these choices.

The report integration test runs `EXPLAIN QUERY PLAN` for the category-filtered keyset query and asserts that SQLite selects `imported_records_job_category_idx`. `docs/capacity.md` records the required 100,000-row before/after timing experiment; do not describe an index as measurably faster until those timings are captured on the stated environment.

## Consequences and limits

- Deep traversal of records and errors avoids offset cost, while small lists retain convenient page numbers and totals.
- Cursor pagination is deterministic for a fixed dataset; concurrent inserts or updates can still affect what a client sees across requests. Stable sort fields and tie-breakers reduce duplicates and gaps, but do not provide snapshot isolation across separate HTTP requests.
- Cursor encoding and ascending/descending comparison are defined in the architecture contract. Each allowlisted sort mode still needs implementation-specific cursor value handling; an index is not assumed to accelerate every filter combination.
- JSON expression indexes increase the cost and storage of every imported batch. Keep the current set only if the DBP plan and 100,000-row experiment show useful filtered-read gains without an unacceptable batch-write regression.

## Verification

- Seed a reproducible dataset of at least 100,000 records and a representative number of jobs/errors. Record SQLite version, schema, machine, query parameters, and dataset-generation method.
- Verify pagination returns each expected row exactly once for ascending and descending supported sorts, including duplicate sort values, empty results, final pages, and malformed cursors. Check behavior while new rows are inserted between page requests and document the observed consistency model.
- Capture `EXPLAIN QUERY PLAN` and baseline timings for representative history, record, error, and filtered record queries before migration `005`. Compare plans, p50/p95 query timings, and import batch write timings after migration `005` on the same 100,000-row data and environment.
- Keep an index only when the measured read improvement is material for the target workload and the write/storage cost remains acceptable; record rejected candidates and the evidence.

