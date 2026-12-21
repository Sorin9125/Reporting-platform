# ADR 002: Pagination and indexes for data-intensive queries

- **Status:** Proposed
- **Date:** 2026-12-21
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

Retain the current indexes initially. The architecture explicitly defers payload expression/composite indexes to measurement, and the DBP package requires seeded data, query plans, and before/after timings. Use those results to identify scans or sorts, then consider a composite index for a measured query. Consider JSON expression indexes only for payload filters shown to be bottlenecks. Record the SQLite version and measure write impact as well as read benefit. The ADR does not prescribe a specific new index before those measurements exist.

## Consequences and limits

- Deep traversal of records and errors avoids offset cost, while small lists retain convenient page numbers and totals.
- Cursor pagination is deterministic for a fixed dataset; concurrent inserts or updates can still affect what a client sees across requests. Stable sort fields and tie-breakers reduce duplicates and gaps, but do not provide snapshot isolation across separate HTTP requests.
- Cursor encoding and ascending/descending comparison are defined in the architecture contract. Each allowlisted sort mode still needs implementation-specific cursor value handling; an index is not assumed to accelerate every filter combination.
- Index choices remain workload-dependent. Do not add a broad set of speculative indexes, especially on JSON expressions, because imports write in batches and extra indexes increase write work.

## Verification

- Seed a reproducible dataset of at least 100,000 records and a representative number of jobs/errors. Record SQLite version, schema, machine, query parameters, and dataset-generation method.
- Verify pagination returns each expected row exactly once for ascending and descending supported sorts, including duplicate sort values, empty results, final pages, and malformed cursors. Check behavior while new rows are inserted between page requests and document the observed consistency model.
- Capture `EXPLAIN QUERY PLAN` and baseline timings for representative history, record, error, and filtered record queries before changing indexes. Compare plans, p50/p95 query timings, and import batch write timings after each candidate index.
- Keep an index only when the measured read improvement is material for the target workload and the write/storage cost remains acceptable; record rejected candidates and the evidence.

