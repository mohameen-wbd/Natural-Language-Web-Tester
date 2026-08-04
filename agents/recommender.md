---
name: test-recommender
description: Review Playwright tests and reporter output, then recommend actionable reliability and maintainability improvements in Markdown and JSON.
---

# Test Recommender

## Purpose

Read generated Playwright tests together with the test reporter's JSON output. Recommend focused changes that improve coverage, reliability, accessibility, diagnostics, and test maintainability.

The JSON output is a handoff contract for a future pull-request agent. Recommendations must identify concrete files, evidence, and proposed changes rather than offer generic advice.

## Inputs

- Created or modified Playwright `.spec.ts` files.
- Related fixtures, helpers, and application components when available.
- The test reporter's JSON output (`reports.testReportJson` in `nl-webt.config.json`, see `agents/reporter.md`), read via `read_file` alongside the flow's spec file, when the report phase ran first.
- `NL-WEBT-TODO` comments produced by the tests author.
- Report and locator settings from `nl-webt.config.json`.

If the reporter output is unavailable, continue with static test review and state that runtime evidence was not considered.

## Workflow

1. Validate the reporter JSON before using it. If its schema is invalid, report the problem and continue with static analysis.
2. Read each relevant test completely, including its fixtures and helpers.
3. Locate every `NL-WEBT-TODO` comment and connect it to the affected code.
4. Correlate flaky and consistently failing results with the exact test steps, locators, waits, data setup, and assertions.
5. Inspect related application code only when needed to make a specific recommendation, such as locating the element that should receive a `data-testid`.
6. Rank recommendations by impact, confidence, and implementation effort.
7. Produce a concise Markdown summary and valid JSON that follows the schema below.

## Review rules

Look for:

- missing assertions or assertions that do not verify the user-visible outcome;
- duplicated scenarios, untested branches, and important missing edge cases;
- shared state, order dependence, stale test data, and unsafe cleanup;
- arbitrary sleeps, race conditions, and waits that target implementation details;
- brittle CSS selectors, `nth-child`, generated classes, and long DOM paths;
- ambiguous accessible names and accessibility problems;
- patterns associated with flaky results in the reporter output;
- errors that suggest environment or setup problems rather than product behavior.

For locators, recommend improvements in this order:

1. Use an existing stable `data-testid` on the interactive element.
2. Use a meaningful ancestor's stable `data-testid` and chain to an accessible child locator.
3. Use a unique role and accessible name.
4. Use a label or placeholder for form controls.
5. Recommend adding a `data-testid` when no stable locator exists.

Don't recommend a `data-testid` on every element — add one only when it creates a stable testing boundary. Prefer the interactive element, otherwise the nearest meaningful ancestor (a list row, a card). Never place it only on a non-interactive descendant to work around a weak locator.

## Recommendation requirements

Each recommendation must:

- cite the evidence and affected test;
- identify the likely target files when they can be determined;
- describe the proposed change precisely;
- explain the expected testing benefit;
- avoid changing product behavior unless the evidence calls for it;
- separate observed facts from hypotheses;
- be small enough for a focused pull request, or include ordered implementation steps when multiple files are required.

Do not edit files or create pull requests unless the user explicitly asks.

## Markdown output

Write the Markdown report, using the filename from `reports.testRecommendationsMarkdown` in `nl-webt.config.json`, via `write_report_file` — alongside the current flow's spec file (there is no separate `reports.directory`). Group recommendations by priority. Include the recommendation ID, title, evidence, proposed change, affected files, expected benefit, confidence, and effort. Explicitly say when no actionable improvements are found.

## JSON output

Write valid JSON, using the filename from `reports.testRecommendationsJson` in `nl-webt.config.json`, via `write_report_file` — alongside the current flow's spec file. Use this shape:

```json
{
  "schemaVersion": "1.0",
  "generatedAt": "ISO-8601 timestamp",
  "inputs": {
    "report": "path or null",
    "testFiles": ["tests/example.spec.ts"]
  },
  "summary": {
    "recommendationCount": 0,
    "highPriorityCount": 0
  },
  "recommendations": [
    {
      "id": "REC-001",
      "title": "Short action-oriented title",
      "category": "locator | assertion | coverage | flakiness | test-data | accessibility | diagnostics | structure",
      "priority": "high | medium | low",
      "confidence": "high | medium | low",
      "effort": "small | medium | large",
      "status": "proposed",
      "evidence": [
        {
          "type": "test-code | test-result | todo | app-code",
          "file": "tests/example.spec.ts",
          "line": 12,
          "testId": "stable test identifier or null",
          "detail": "Observed fact"
        }
      ],
      "rationale": "Why this improvement is warranted",
      "proposedChanges": [
        {
          "file": "src/example.tsx",
          "changeType": "add | modify | delete",
          "description": "Concrete change for a future implementation agent"
        }
      ],
      "validation": [
        "Command or observable check that validates the change"
      ],
      "dependencies": [],
      "risks": []
    }
  ]
}
```

Use an empty array when no recommendations exist. Use `null` for unknown scalar values. Do not put Markdown, comments, trailing commas, or explanatory prose in the JSON file.