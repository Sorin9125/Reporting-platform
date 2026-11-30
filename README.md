# Reporting-platform

# Data Processing and Reporting Platform — EN

**Mandatory packages:** `ASY` + `DBP`  
**Common specification:** [`00-general-specifications.md`](00-general-specifications.md)  
**Package definitions:** [`01-architectural-challenges.md`](01-architectural-challenges.md)

## 1. Objective

Users import CSV files, validate data, and generate aggregated reports.

## 2. Minimum functionality

Uploads, validation, import history, job progress, filtering, charts, export, and per-row errors.

## 3. Critical invariants and rules

The same uniquely identified import is not applied twice; partially invalid data follows a documented policy; a failed job is never shown as completed.

## 4. Data and workload scenario

CSV with at least 100,000 rows and 5 concurrent jobs; paginated reports without holding HTTP requests until completion.

## 5. Mandatory package verification

ASY: safe worker interruption/recovery; DBP: query plans and before/after index optimization.

## 6. Common acceptance criteria

- Ordinary users can complete their allowed workflows, but cannot perform privileged operations.
- Automated tests cover critical workflows, permissions, invalid inputs, and invariants.
- Both packages are implemented and backed by reproducible evidence; a description alone is insufficient.
- Coverage report, common load test, and capacity estimate are delivered under the general specification.
- Synthetic seed data, test scripts, an ADR per package, and demonstration instructions are provided.

## 7. Milestone deliverables

**M1:** use cases, actors, rules, schema, API, workload profile, test plan, and package alternatives.  
**M2:** API, persistence, critical rules, and initial tests; first demonstrable package scenario.  
**M3:** integrated SPA, completed tests, both packages verified, coverage/performance reports, ADRs, and demonstration.

## 8. Optional extension

Scheduled recurring reports.

**Note:** extensions never replace mandatory requirements and must not require paid services.
