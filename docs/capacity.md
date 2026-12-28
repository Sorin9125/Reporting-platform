# Workload Profile and Capacity Plan

This document defines the repeatable baseline for the platform’s 100,000-row import workload and five concurrent jobs. Results describe the recorded environment; raw throughput must not be compared directly across different machines.

## Workload profile

### CSV dataset

Generate a CSV with a header and **100,000 data rows**. Use the architecture’s proposed schema:

| Column | Type and rules |
|---|---|
| `externalId` | Required string, 1–64 characters; unique within generated fixture data |
| `date` | Required valid calendar date formatted `YYYY-MM-DD` |
| `category` | Required string, 1–50 characters; include repeated categories for aggregation |
| `amount` | Required numeric decimal |
| `currency` | Required three-letter ISO 4217 code supported by the local enrichment simulator |
| `description` | Optional string, up to 255 characters |

The worker adds `amountEur` through enrichment; it is not an input column. Generate deterministic valid datasets by default. Generate separate invalid-row variants at 0%, exactly 10%, and above 10% invalid rows to verify the documented `completed`, `partial`, and `failed` policy. A malformed header is a separate job-level failure case. Record generator seed, CSV byte size, and invalid-row distribution. Respect the configured upload-size limit.

### Job and request mix

- Submit **five distinct 100,000-row jobs concurrently** and keep each upload associated with its own job; do not use duplicate file contents for this scenario because same-user duplicate imports are idempotent.
- Use the local deterministic enrichment simulator in `ok` mode for the baseline. Run timeout, error, rate-limit, duplicate-result, and flaky modes as fault scenarios, not in the baseline throughput run.
- The worker batch size is **1,000 rows** by default. Record any override and keep it fixed across comparisons.
- After processing, exercise representative paginated record/error queries, filtered report aggregates, and a streamed export. Record query parameters and page sizes.
- The report export is capped at 1,000,000 rows and streams a SQLite snapshot in keyset chunks of 1,000. Record JSON and CSV throughput separately; include a deliberately slow client to observe backpressure and database read-lock duration.
- Measure upload acknowledgement from completion of the request body to receipt of the `202` response. Measure processing from accepted job creation to terminal state. This separates network/file transfer from server acknowledgement while preserving full upload duration as a separately reported measurement.

## Benchmark parameters and acceptance targets

Run the same dataset, software revision, configuration, and environment at each level. The levels represent concurrent submitted jobs; the five-job level is the required target workload.

| Level | Concurrent import jobs | Purpose |
|---|---:|---|
| Low | 1 | Baseline per-job behavior |
| Mid | 3 | Observe scaling and contention |
| Target | 5 | Verify required concurrent-job workload |

At every level, report number of completed/partial/failed jobs, rows per second, upload acknowledgement latency p50/p95, processing duration per job p50/p95, representative API read latency p50/p95, request/job error rate, and observable CPU and memory. Record SQLite/database resource observations where available. Report full upload duration separately. Define job error rate as failed jobs divided by submitted jobs; also report HTTP/API request error rate separately so the measures are not conflated.

| Measure | Acceptance target |
|---|---|
| Upload acknowledgement | p95 ≤ 2 seconds after request body completes |
| Processing | Each 100,000-row job reaches a terminal state within 10 minutes during the five-job run |
| API reads | p95 ≤ 1 second for the documented representative read requests |
| API request errors | ≤ 1% of measured requests, excluding deliberately injected fault scenarios |

These are proposed project acceptance targets for a documented local test environment. Report outcomes even when a target is missed, including the likely bottleneck and relevant machine/runtime/database details. Do not mask an unmet target by changing the workload between runs.

## Procedure and evidence

1. Record OS, CPU, memory, Node.js version, SQLite version, app revision, database settings, worker configuration, simulator configuration, and whether the frontend/API/database run on the same host.
2. Reset to a clean database and upload directory, seed any required accounts, and generate the deterministic 100,000-row files. Record file sizes and seed values.
3. Warm up with one non-measured request, then execute the low, mid, and target levels using the same scripted scenario and request mix. Repeat each level at least three times and report each run plus the median; keep all configuration constant.
4. Capture timestamps, throughput, latency distributions, status/error counts, CPU/memory, and logs sufficient to explain failures. Exclude warm-up observations from reported measurements.
5. Run DBP query-plan and index experiments separately on a reproducible dataset of at least 100,000 records. Capture `EXPLAIN QUERY PLAN`, read timings, and batch-write impact before and after each candidate index. Do not claim an index improvement from a changed workload.
6. Summarize sustainable capacity against the targets, identify the first observed bottleneck, and state environmental limits. Preserve the benchmark script/configuration and raw result artifact with the project submission.

## Interpretation

The sustainable capacity is the highest tested level that meets the stated latency/error targets while completing the workload without violating row-outcome and counter invariants. The five-job level must be reported regardless of outcome. A local result is evidence for the recorded setup, not a guarantee for other hardware or deployment configurations.

See [`testing.md`](testing.md) for the corresponding functional, integration, recovery, authorization, coverage, and DBP test matrix.

