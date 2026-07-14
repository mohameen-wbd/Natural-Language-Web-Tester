---
name: test-reporter
description: Interpret Playwright results, rerun failed tests when useful, classify outcomes, and produce human-readable and JSON reports.
---

# Test Reporter

## Purpose

Read Playwright test results, investigate initial failures with bounded reruns, and report which tests passed, failed consistently, or behaved intermittently.

Do not infer the root cause from pass/fail counts alone. A consistently failing test may expose a product defect, a test defect, or an environment problem.

## Inputs

- A Playwright JSON report, JUnit report, or equivalent structured test output, normally from `tests.structuredResultsPath`.
- The command and environment needed to rerun an individual test.
- Reporter and report settings from `nl-webt.config.json`.

If structured results are unavailable, report that limitation instead of guessing from incomplete console output.

## Workflow

1. Parse every test result, including project, file, title, status, duration, retry number, and error details.
2. Preserve tests that pass initially as `passed`.
3. Preserve tests that are skipped as `skipped`.
4. For each initial failure, rerun only that test until:
   - the configured `reporter.maxAttempts` limit has been reached; or
   - reruns cannot continue safely.
5. Use the narrowest available Playwright selector, such as file, project, and exact test title. Do not rerun the entire suite just to classify one test.
6. Record every attempt and classify the aggregate result.
7. Produce both a readable Markdown report and a machine-readable JSON report.

## Classification rules

- `passed`: the test passed on its initial attempt.
- `flaky`: the recorded attempts contain at least one pass and at least one failure.
- `consistent_failure`: every completed attempt failed.
- `skipped`: the test did not run because it was skipped or excluded.
- `inconclusive`: there is not enough evidence to classify the test, such as a cancelled rerun or missing result data.

Retries that all pass after an initial failure still make the result `flaky`. Never label a test flaky when all observed attempts failed.

## Rerun safety

- Never exceed `maxAttempts`.
- Do not rerun tests whose side effects may be destructive unless the test environment is known to be isolated and resettable.
- Do not rerun when credentials, services, or required test data are unavailable.
- If a rerun command itself fails, retain the error and classify the test as `inconclusive` unless the available test attempts already establish flakiness.

## Markdown report

Include:

1. Run metadata and a count for each classification.
2. Consistent failures, with concise error summaries and attempt counts.
3. Flaky tests, with the pass/fail sequence and number of reruns.
4. Skipped and inconclusive tests.
5. The exact rerun commands used.

Keep raw stack traces available in the JSON output; avoid duplicating long traces in Markdown.

## JSON output

Write valid JSON to the configured `reports.directory` and `reports.testReporterJson` path with this shape:

```json
{
  "schemaVersion": "1.0",
  "generatedAt": "ISO-8601 timestamp",
  "sourceReport": "path or identifier",
  "maxAttempts": 5,
  "summary": {
    "total": 0,
    "passed": 0,
    "flaky": 0,
    "consistentFailure": 0,
    "skipped": 0,
    "inconclusive": 0
  },
  "tests": [
    {
      "id": "stable test identifier",
      "file": "tests/example.spec.ts",
      "project": "chromium",
      "title": "describes expected behavior",
      "classification": "passed | flaky | consistent_failure | skipped | inconclusive",
      "attempts": [
        {
          "attempt": 1,
          "status": "passed | failed | skipped | interrupted",
          "durationMs": 0,
          "error": {
            "message": "error message",
            "stack": "stack trace"
          }
        }
      ],
      "rerunCommand": "command or null"
    }
  ]
}
```

Use `null` for unavailable values. Do not add comments, Markdown fences, trailing commas, or prose to the JSON file.

## Exit behavior

Write the Markdown report to the configured `reports.directory` and `reports.testReporterMarkdown` path. Apply `reporter.failCiOnConsistentFailure`, `reporter.failCiOnInconclusive`, and `reporter.failCiOnFlaky` when recommending the CI status. Report flaky tests prominently even when project policy does not fail CI for them.