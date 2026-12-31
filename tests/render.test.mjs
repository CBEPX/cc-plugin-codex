/**
 * Copyright 2026 Sendbird, Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  validateReviewResultShape,
  formatJobLine,
  escapeMarkdownCell,
  renderSetupReport,
  renderReviewResult,
  renderTaskResult,
  renderStatusReport,
  renderJobStatusReport,
  renderStoredJobResult,
  renderCancelReport,
  renderWorkflowStatusReport,
  renderWorkflowResult,
  formatAdvisorTelemetry,
} from "../scripts/lib/render.mjs";

// ---------------------------------------------------------------------------
// validateReviewResultShape
// ---------------------------------------------------------------------------

describe("validateReviewResultShape", () => {
  it("returns null for valid shape", () => {
    const data = {
      verdict: "approve",
      summary: "Looks good.",
      findings: [],
      next_steps: [],
    };
    assert.equal(validateReviewResultShape(data), null);
  });

  it("rejects null input", () => {
    assert.ok(validateReviewResultShape(null)?.includes("Expected"));
  });

  it("rejects array input", () => {
    assert.ok(validateReviewResultShape([])?.includes("Expected"));
  });

  it("rejects missing verdict", () => {
    const data = { summary: "ok", findings: [], next_steps: [] };
    assert.ok(validateReviewResultShape(data)?.includes("verdict"));
  });

  it("rejects empty verdict", () => {
    const data = { verdict: "  ", summary: "ok", findings: [], next_steps: [] };
    assert.ok(validateReviewResultShape(data)?.includes("verdict"));
  });

  it("rejects missing summary", () => {
    const data = { verdict: "ok", findings: [], next_steps: [] };
    assert.ok(validateReviewResultShape(data)?.includes("summary"));
  });

  it("rejects blank summary", () => {
    const data = { verdict: "ok", summary: "  ", findings: [], next_steps: [] };
    assert.ok(validateReviewResultShape(data)?.includes("summary"));
  });

  it("rejects missing findings array", () => {
    const data = { verdict: "ok", summary: "ok", next_steps: [] };
    assert.ok(validateReviewResultShape(data)?.includes("findings"));
  });

  it("rejects non-array findings", () => {
    const data = { verdict: "ok", summary: "ok", findings: "not array", next_steps: [] };
    assert.ok(validateReviewResultShape(data)?.includes("findings"));
  });

  it("rejects missing next_steps", () => {
    const data = { verdict: "ok", summary: "ok", findings: [] };
    assert.ok(validateReviewResultShape(data)?.includes("next_steps"));
  });
});

// ---------------------------------------------------------------------------
// formatJobLine
// ---------------------------------------------------------------------------

describe("formatAdvisorTelemetry", () => {
  const telemetry = (fields) => ({ requested: "fable", calls: 0, countExact: true, observedModel: null, status: "not_observed", diagnostics: [], ...fields });

  it("returns an empty string for absent or malformed telemetry", () => {
    for (const value of [undefined, null, "observed", {}, { calls: -1 }, { calls: 1.5 }, { calls: "2" }]) {
      assert.equal(formatAdvisorTelemetry(value), "");
    }
  });

  it("states no observed calls without a model claim", () => {
    assert.equal(formatAdvisorTelemetry(telemetry({})), "fable requested; no calls observed");
  });

  it("uses singular and plural call counts", () => {
    assert.equal(formatAdvisorTelemetry(telemetry({ calls: 1, status: "observed" })), "fable requested; 1 call observed; advisor model not reported");
    assert.equal(formatAdvisorTelemetry(telemetry({ calls: 3, status: "observed" })), "fable requested; 3 calls observed; advisor model not reported");
  });

  it("states an incomplete count as a lower bound, also with zero identified calls", () => {
    assert.equal(
      formatAdvisorTelemetry(telemetry({ calls: 0, countExact: false, status: "incomplete" })),
      "fable requested; at least 0 calls observed (count incomplete); advisor model not reported"
    );
    assert.equal(
      formatAdvisorTelemetry(telemetry({ calls: 2, countExact: false, status: "incomplete" })),
      "fable requested; at least 2 calls observed (count incomplete); advisor model not reported"
    );
  });

  it("falls back to inherit for a non-string requested policy", () => {
    assert.equal(formatAdvisorTelemetry(telemetry({ requested: 7 })), "inherit requested; no calls observed");
  });
});

describe("formatJobLine", () => {
  it("includes job id and status", () => {
    const line = formatJobLine({ id: "job-abc", status: "running" });
    assert.ok(line.includes("job-abc"));
    assert.ok(line.includes("running"));
  });

  it("includes kind label if present", () => {
    const line = formatJobLine({ id: "j1", status: "completed", kindLabel: "review" });
    assert.ok(line.includes("review"));
  });

  it("includes title if present", () => {
    const line = formatJobLine({ id: "j1", status: "running", title: "My task" });
    assert.ok(line.includes("My task"));
  });

  it("uses pipe separator", () => {
    const line = formatJobLine({ id: "j1", status: "ok" });
    assert.ok(line.includes(" | "));
  });

  it("defaults to 'unknown' for missing status", () => {
    const line = formatJobLine({ id: "j1" });
    assert.ok(line.includes("unknown"));
  });
});

// ---------------------------------------------------------------------------
// escapeMarkdownCell
// ---------------------------------------------------------------------------

describe("escapeMarkdownCell", () => {
  it("escapes pipe characters", () => {
    assert.equal(escapeMarkdownCell("a|b|c"), "a\\|b\\|c");
  });

  it("replaces newlines with spaces", () => {
    assert.equal(escapeMarkdownCell("line1\nline2\r\nline3"), "line1 line2 line3");
  });

  it("trims whitespace", () => {
    assert.equal(escapeMarkdownCell("  hello  "), "hello");
  });

  it("handles null/undefined as empty string", () => {
    assert.equal(escapeMarkdownCell(null), "");
    assert.equal(escapeMarkdownCell(undefined), "");
  });

  it("converts numbers to string", () => {
    assert.equal(escapeMarkdownCell(42), "42");
  });
});

// ---------------------------------------------------------------------------
// renderSetupReport
// ---------------------------------------------------------------------------

describe("renderSetupReport", () => {
  const baseReport = {
    ready: true,
    node: { detail: "v20.0.0" },
    claude: { detail: "installed" },
    auth: { detail: "authenticated" },
    hooks: { detail: "Codex hooks installed" },
    reviewGateEnabled: false,
    actionsTaken: [],
    nextSteps: [],
  };

  it("shows the native login expiry when setup includes it", () => {
    const output = renderSetupReport({
      ...baseReport,
      auth: { detail: "authenticated", loginExpiresAt: "2026-11-30T04:15:19.122Z" },
    });
    assert.match(output, /login expires: 2026-11-30T04:15:19\.122Z/);
    assert.doesNotMatch(renderSetupReport(baseReport), /login expires/);
  });

  it("renders ready status", () => {
    const output = renderSetupReport(baseReport);
    assert.ok(output.includes("Status: ready"));
    assert.ok(output.includes("# Claude Code Setup"));
  });

  it("renders not-ready status", () => {
    const output = renderSetupReport({ ...baseReport, ready: false });
    assert.ok(output.includes("Status: needs attention"));
  });

  it("includes check details", () => {
    const output = renderSetupReport(baseReport);
    assert.ok(output.includes("- node: v20.0.0"));
    assert.ok(output.includes("- auth: authenticated"));
    assert.ok(output.includes("- hooks: Codex hooks installed"));
  });

  it("labels read-only checks and includes runtime diagnostics", () => {
    const output = renderSetupReport({
      ...baseReport,
      checkOnly: true,
      diagnostics: {
        runtimeSource: "source-checkout",
        pluginVersion: "1.5.4",
        configPath: "/tmp/codex/config.toml",
        workspaceRoot: "/tmp/workspace",
      },
    });

    assert.match(output, /Mode: read-only check/);
    assert.match(output, /plugin: 1\.5\.4 \(source-checkout\)/);
    assert.match(output, /config: \/tmp\/codex\/config\.toml/);
    assert.match(output, /workspace: \/tmp\/workspace/);
  });

  it("includes hook trust details when present", () => {
    const output = renderSetupReport({
      ...baseReport,
      hookTrust: { detail: "native plugin hooks trusted (3)" },
    });
    assert.ok(output.includes("- hook trust: native plugin hooks trusted (3)"));
  });

  it("shows review gate status", () => {
    const enabled = renderSetupReport({ ...baseReport, reviewGateEnabled: true });
    assert.ok(enabled.includes("review gate: enabled"));

    const disabled = renderSetupReport(baseReport);
    assert.ok(disabled.includes("review gate: disabled"));
  });

  it("includes actions taken", () => {
    const report = { ...baseReport, actionsTaken: ["Installed hooks"] };
    const output = renderSetupReport(report);
    assert.ok(output.includes("Actions taken:"));
    assert.ok(output.includes("- Installed hooks"));
  });

  it("includes next steps", () => {
    const report = { ...baseReport, nextSteps: ["Run claude auth"] };
    const output = renderSetupReport(report);
    assert.ok(output.includes("Next steps:"));
    assert.ok(output.includes("- Run claude auth"));
  });

  it("ends with newline", () => {
    const output = renderSetupReport(baseReport);
    assert.ok(output.endsWith("\n"));
  });
});

// ---------------------------------------------------------------------------
// renderReviewResult
// ---------------------------------------------------------------------------

describe("renderReviewResult", () => {
  const meta = {
    reviewLabel: "Review",
    targetLabel: "working tree diff",
    reasoningSummary: [],
  };

  it("renders structured review with findings", () => {
    const parsed = {
      parsed: {
        verdict: "approve",
        summary: "Clean code.",
        findings: [
          { severity: "low", title: "Minor style", body: "Use const.", file: "index.js", line_start: 10 },
        ],
        next_steps: ["Fix style"],
      },
    };
    const output = renderReviewResult(parsed, meta);
    assert.ok(output.includes("Verdict: approve"));
    assert.ok(output.includes("Clean code."));
    assert.ok(output.includes("[low] Minor style"));
    assert.ok(output.includes("index.js:10"));
    assert.ok(output.includes("Fix style"));
  });

  it("renders no-findings message", () => {
    const parsed = {
      parsed: {
        verdict: "approve",
        summary: "All good.",
        findings: [],
        next_steps: [],
      },
    };
    const output = renderReviewResult(parsed, meta);
    assert.ok(output.includes("No material findings."));
  });

  it("shows raw output when parsed is null but rawOutput exists", () => {
    const parsed = { parsed: null, rawOutput: "Claude said something", parseError: "not JSON" };
    const output = renderReviewResult(parsed, meta);
    assert.ok(output.includes("Claude said something"));
  });

  it("shows error when no parsed and no rawOutput", () => {
    const parsed = { parsed: null, rawOutput: null, parseError: "empty response" };
    const output = renderReviewResult(parsed, meta);
    assert.ok(output.includes("did not return output"));
    assert.ok(output.includes("empty response"));
  });

  it("handles validation errors in parsed data", () => {
    const parsed = { parsed: { verdict: "ok" } }; // missing summary, findings, next_steps
    const output = renderReviewResult(parsed, meta);
    assert.ok(output.includes("unexpected review shape"));
  });

  it("sorts findings by severity (critical first)", () => {
    const parsed = {
      parsed: {
        verdict: "reject",
        summary: "Issues found.",
        findings: [
          { severity: "low", title: "Style", body: "x", file: "a.js" },
          { severity: "critical", title: "Bug", body: "y", file: "b.js" },
          { severity: "high", title: "Perf", body: "z", file: "c.js" },
        ],
        next_steps: [],
      },
    };
    const output = renderReviewResult(parsed, meta);
    const critIdx = output.indexOf("[critical]");
    const highIdx = output.indexOf("[high]");
    const lowIdx = output.indexOf("[low]");
    assert.ok(critIdx < highIdx);
    assert.ok(highIdx < lowIdx);
  });

  it("sorts medium findings between high and low", () => {
    const parsed = {
      parsed: {
        verdict: "reject",
        summary: "Issues found.",
        findings: [
          { severity: "low", title: "Style", body: "x", file: "a.js" },
          { severity: "medium", title: "Risk", body: "y", file: "b.js" },
          { severity: "high", title: "Bug", body: "z", file: "c.js" },
        ],
        next_steps: [],
      },
    };
    const output = renderReviewResult(parsed, meta);
    const highIdx = output.indexOf("[high]");
    const mediumIdx = output.indexOf("[medium]");
    const lowIdx = output.indexOf("[low]");
    assert.ok(highIdx < mediumIdx);
    assert.ok(mediumIdx < lowIdx);
  });

  it("formats line ranges correctly", () => {
    const parsed = {
      parsed: {
        verdict: "ok",
        summary: "Fine.",
        findings: [
          { severity: "low", title: "A", body: "b", file: "f.js", line_start: 5, line_end: 10 },
          { severity: "low", title: "B", body: "c", file: "g.js", line_start: 3, line_end: 3 },
          { severity: "low", title: "C", body: "d", file: "h.js" },
        ],
        next_steps: [],
      },
    };
    const output = renderReviewResult(parsed, meta);
    assert.ok(output.includes("f.js:5-10"));
    assert.ok(output.includes("g.js:3)"));
    assert.ok(output.includes("h.js)"));
  });

  it("normalizes malformed findings before rendering", () => {
    const parsed = {
      parsed: {
        verdict: " approve ",
        summary: " Review summary. ",
        findings: [
          null,
          {
            severity: " high ",
            title: "  Trimmed title  ",
            body: "  Body text  ",
            file: "  src/file.js  ",
            line_start: 0,
            line_end: -1,
            recommendation: "  Fix it.  ",
          },
          {
            severity: "medium",
            title: "Range fallback",
            body: "End before start.",
            file: "src/range.js",
            line_start: 9,
            line_end: 3,
          },
        ],
        next_steps: ["  Ship carefully.  ", "", 42],
      },
    };

    const output = renderReviewResult(parsed, meta);

    assert.ok(output.includes("Verdict: approve"));
    assert.ok(output.includes("Review summary."));
    assert.ok(output.includes("[low] Finding 1 (unknown)"));
    assert.ok(output.includes("No details provided."));
    assert.ok(output.includes("[high] Trimmed title (src/file.js)"));
    assert.ok(output.includes("  Recommendation: Fix it."));
    assert.ok(output.includes("[medium] Range fallback (src/range.js:9)"));
    assert.ok(output.includes("- Ship carefully."));
    assert.ok(!output.includes("- 42"));
  });
});

// ---------------------------------------------------------------------------
// renderTaskResult
// ---------------------------------------------------------------------------

describe("renderTaskResult", () => {
  it("returns rawOutput with trailing newline", () => {
    assert.equal(renderTaskResult({ rawOutput: "done" }), "done\n");
  });

  it("does not double newline", () => {
    assert.equal(renderTaskResult({ rawOutput: "done\n" }), "done\n");
  });

  it("returns failure message when no rawOutput", () => {
    const output = renderTaskResult({ failureMessage: "timeout" });
    assert.equal(output, "timeout\n");
  });

  it("renders Claude usage limits with reset text", () => {
    const output = renderTaskResult({
      failure: {
        kind: "claude_rate_limit",
        message: "You've hit your session limit · resets 4:50pm (Europe/Moscow)",
        resetText: "4:50pm (Europe/Moscow)",
      },
    });

    assert.match(output, /Claude usage limit reached/i);
    assert.match(output, /Retry after 4:50pm \(Europe\/Moscow\)/);
    assert.match(output, /You've hit your session limit/);
  });

  it("renders Claude authentication failures with login guidance", () => {
    const output = renderTaskResult({
      failure: {
        kind: "claude_auth",
        message: "Not logged in.",
      },
    });

    assert.match(output, /claude auth login/);
    assert.match(output, /Not logged in/);
  });

  it("renders a proven organization subscription refusal without login or retry advice", () => {
    const output = renderTaskResult({
      rawOutput: "UNTRUSTED_PARTIAL_PROVIDER_MARKER",
      failure: {
        kind: "claude_subscription_refused",
        terminalCategory: "CLAUDE_API_ERROR",
        message: "Your organization has disabled Claude subscription access for Claude Code",
      },
    });

    assert.match(output, /organization has disabled Claude subscription access/i);
    assert.match(output, /ANTHROPIC_API_KEY|administrator/);
    assert.doesNotMatch(output, /auth login|usage limit/i);
    assert.doesNotMatch(output, /UNTRUSTED_PARTIAL_PROVIDER_MARKER/);
  });

  it("renders an unsupported required CLI option as an operator action", () => {
    const output = renderTaskResult({
      failure: {
        kind: "claude_cli_unsupported",
        option: "--setting-sources",
        message: "error: unknown option '--setting-sources'",
      },
    });

    assert.match(output, /does not support the required option --setting-sources/);
    assert.match(output, /operator must update Claude Code/);
    assert.match(output, /did not retry without it/);
    assert.doesNotMatch(output, /auth login/);
  });

  it("renders bounded structured terminal failures without partial provider text", () => {
    const output = renderTaskResult({
      rawOutput: "UNTRUSTED_PARTIAL_PROVIDER_MARKER",
      failure: {
        kind: "claude_max_turns",
        terminalCategory: "CLAUDE_MAX_TURNS",
      },
    });

    assert.equal(output, "Claude Code turn failed: CLAUDE_MAX_TURNS.\n");
    assert.doesNotMatch(output, /UNTRUSTED_PARTIAL_PROVIDER_MARKER/);
  });

  it("returns default message when nothing provided", () => {
    const output = renderTaskResult({});
    assert.ok(output.includes("did not return a final message"));
  });

  it("handles null input", () => {
    const output = renderTaskResult(null);
    assert.ok(output.includes("did not return a final message"));
  });
});

// ---------------------------------------------------------------------------
// renderStatusReport
// ---------------------------------------------------------------------------

describe("renderStatusReport", () => {
  it("renders aggregate workflow rows with workflow actions", () => {
    const output = renderStatusReport({
      workflows: [{
        id: "workflow-design",
        entityType: "workflow",
        kindLabel: "peer design",
        status: "awaiting_user",
        phase: "checkpoint",
        summary: "Compare options",
        updatedAt: "2026-09-01T10:00:00Z",
      }],
      running: [],
      latestFinished: null,
      recent: [],
    });

    assert.match(output, /workflow-design/);
    assert.match(output, /peer design/);
    assert.match(output, /`\$cc:status workflow-design`/);
    assert.match(output, /`\$cc:result workflow-design`/);
    assert.doesNotMatch(output, /`\$cc:cancel workflow-design`/);
  });

  it("renders empty state", () => {
    const report = {
      config: { stopReviewGate: false },
      running: [],
      latestFinished: null,
      recent: [],
      needsReview: false,
    };
    const output = renderStatusReport(report);
    assert.equal(output, "No Claude Code jobs recorded yet.\n");
  });

  it("explains an empty owner scope instead of reporting no jobs", () => {
    const output = renderStatusReport({
      config: { stopReviewGate: false },
      workflows: [],
      running: [],
      latestFinished: null,
      recent: [],
      ownerNotice: "No owning Codex session was found.",
    });
    assert.equal(output, "No owning Codex session was found.\n");
  });

  it("renders overview as a compact markdown table", () => {
    const report = {
      config: { stopReviewGate: false },
      running: [
        {
          id: "j1",
          status: "running",
          phase: "reviewing",
          kindLabel: "review",
          startedAt: "2026-04-02T19:00:00.000Z",
          elapsed: "2m 30s",
          lastProgressAt: "2026-04-02T19:02:25.000Z",
          progressAgeMs: 5000,
          updatedAt: "2026-04-02T19:02:30.000Z",
        },
      ],
      latestFinished: {
        id: "j2",
        status: "completed",
        phase: "done",
        kindLabel: "adversarial-review",
        startedAt: "2026-04-02T18:00:00.000Z",
        completedAt: "2026-04-02T18:01:00.000Z",
        duration: "1m",
        updatedAt: "2026-04-02T18:01:00.000Z",
      },
      recent: [
        {
          id: "j3",
          status: "completed",
          phase: "done",
          kindLabel: "rescue",
          startedAt: "2026-04-02T17:00:00.000Z",
          completedAt: "2026-04-02T17:03:00.000Z",
          duration: "3m",
          updatedAt: "2026-04-02T17:03:00.000Z",
        },
      ],
      needsReview: false,
    };
    const output = renderStatusReport(report);
    assert.ok(output.startsWith("| Job | Kind | Status | Phase | Started | Ended | Elapsed/Duration | Last Progress | Progress Age (ms) | Summary | Actions |"));
    assert.ok(output.includes("`$cc:status j1`"));
    assert.ok(output.includes("`$cc:cancel j1`"));
    assert.ok(output.includes("`$cc:result j2`"));
    assert.ok(output.includes("2026-04-02T19:00:00.000Z"));
    assert.ok(output.includes("2026-04-02T19:02:25.000Z"));
    assert.ok(output.includes("5000"));
    assert.ok(output.indexOf("j1") < output.indexOf("j2"));
    assert.ok(output.indexOf("j2") < output.indexOf("j3"));
  });

  it("renders every projected overview row without silently dropping records", () => {
    const report = {
      config: { stopReviewGate: false },
      running: [],
      latestFinished: null,
      recent: Array.from({ length: 20 }, (_, i) => ({
        id: `j${i}`,
        status: "completed",
        phase: "done",
        kindLabel: "review",
        updatedAt: `2026-04-02T19:${String(59 - i).padStart(2, "0")}:00.000Z`,
        duration: "1m",
      })),
      needsReview: false,
    };
    const output = renderStatusReport(report);
    assert.ok(output.includes("j0"));
    assert.ok(output.includes("j14"));
    assert.ok(output.includes("j19"));
  });

  it("deduplicates latestFinished from recent rows", () => {
    const report = {
      config: { stopReviewGate: false },
      running: [],
      latestFinished: {
        id: "j2",
        status: "completed",
        phase: "done",
        kindLabel: "review",
        updatedAt: "2026-04-02T18:01:00.000Z",
        duration: "1m",
      },
      recent: [
        {
          id: "j2",
          status: "completed",
          phase: "done",
          kindLabel: "review",
          updatedAt: "2026-04-02T18:01:00.000Z",
          duration: "1m",
        },
      ],
      needsReview: false,
    };
    const output = renderStatusReport(report);
    assert.equal(output.split("j2").length - 1, 3);
  });
});

describe("peer workflow rendering", () => {
  const workflow = {
    id: "workflow-render",
    mode: "research",
    status: "awaiting_user",
    phase: "checkpoint",
    brief: "Investigate behavior.",
    modelManifest: [
      { role: "claude", requestedModel: "fable", resolvedModel: null },
      { role: "claude-fallback", requestedModel: "opus", resolvedModel: null },
      { role: "codex", requestedModel: "gpt-5.6", resolvedModel: null },
    ],
    toolManifest: [{
      toolId: "mcp__docs__search",
      source: "user",
      capability: "docs_search",
      reason: "Need primary docs",
      safetyDecision: {
        eligible: true,
        decision: "eligible",
        reason: "read_only_annotation",
      },
      configFingerprint: "safe-fingerprint",
      serverConfig: { env: { TOKEN: "secret-token" } },
    }],
    branches: {
      codex: {
        status: "completed",
        attempts: 1,
        failureReason: null,
        payload: {
          repoCitations: [{ path: "README.md", line: 1 }],
          webCitations: ["https://example.com/codex"],
          toolEvents: [{ tool: "repo-read" }],
        },
      },
      claude: {
        status: "completed",
        attempts: 2,
        failureReason: null,
        payload: {
          repoCitations: [{ path: "scripts/main.mjs", line: 4 }],
          webCitations: ["https://example.com/claude"],
          toolEvents: [{ tool: "mcp__docs__search" }],
          model: {
            requestedModel: "fable",
            finalModel: "claude-opus-5",
            fallbackModel: "opus",
            modelFallbacks: [{
              fromModel: "claude-fable-5",
              toModel: "claude-opus-5",
              reason: "capacity",
            }],
            contextWindow: 1000000,
          },
        },
      },
    },
    checkpoint: {
      agreements: ["Both found the same boundary."],
      disagreements: ["Different rollout order."],
      decisionsNeeded: ["Choose rollout order."],
    },
    finalResult: null,
    failureReason: null,
    updatedAt: "2026-09-01T10:00:00Z",
  };

  it("renders phase, independent evidence/model/tool diagnostics, and exact next command", () => {
    const output = renderWorkflowStatusReport(workflow);

    assert.match(output, /# Peer Workflow Status/);
    assert.match(output, /\| Phase \| checkpoint \|/);
    assert.match(output, /\| codex \| completed \| 1 \|/);
    assert.match(output, /\| claude \| completed \| 2 \|/);
    assert.match(output, /claude-fable-5 -> claude-opus-5 \(capacity\)/);
    assert.match(output, /mcp__docs__search/);
    assert.match(output, /Need primary docs/);
    assert.match(output, /repo=1, web=1, tools=1/);
    assert.match(output, /`\$cc:research --continue workflow-render`/);
    assert.doesNotMatch(output, /secret-token|serverConfig|TOKEN/);
  });

  it("renders checkpoint or final result and keeps the manifest secret-free", () => {
    const checkpoint = renderWorkflowResult(workflow);
    assert.match(checkpoint, /Both found the same boundary/);
    assert.match(checkpoint, /`\$cc:research --continue workflow-render`/);
    assert.doesNotMatch(checkpoint, /secret-token|serverConfig|TOKEN/);

    const final = renderWorkflowResult({
      ...workflow,
      status: "completed",
      phase: "done",
      finalResult: { conclusion: "Ship the narrow option." },
    });
    assert.match(final, /Ship the narrow option/);
    assert.doesNotMatch(final, /Both found the same boundary/);
    assert.match(final, /Next command: none/);
  });

  it("uses a safe dynamic fence for untrusted workflow JSON and shows trust provenance", () => {
    const output = renderWorkflowResult({
      ...workflow,
      checkpoint: {
        content: "```\noutside-looking markdown\n````\n# injected heading",
      },
    });

    assert.match(output, /read_only_annotation/);
    assert.match(output, /`````json/u);
    assert.match(output, /\n`````\n\nNext command:/u);
    assert.doesNotMatch(output, /\n```\n# injected heading/u);
  });

  it("instructs workspace-drifted workflows to start fresh instead of retrying", () => {
    const output = renderWorkflowStatusReport({
      ...workflow,
      status: "incomplete",
      phase: "memo",
      failureReason: "STALE_WORKSPACE",
      checkpoint: null,
    });

    assert.match(output, /start a new workflow/iu);
    assert.match(output, /\$cc:research/u);
    assert.doesNotMatch(output, /--retry/u);
  });
});

// ---------------------------------------------------------------------------
// renderJobStatusReport
// ---------------------------------------------------------------------------

describe("renderJobStatusReport", () => {
  it("names a proven refusal in the Failure row instead of the generic terminal category", () => {
    const output = renderJobStatusReport({
      id: "task-1",
      status: "failed",
      failure: {
        kind: "claude_subscription_refused",
        terminalCategory: "CLAUDE_API_ERROR",
        message: "Your organization has disabled Claude subscription access",
      },
    });

    assert.match(output, /\| Failure \| claude_subscription_refused \|/);
  });

  it("renders job status as a key-value markdown table with links", () => {
    const job = {
      id: "j1",
      status: "completed",
      phase: "done",
      kindLabel: "review",
      title: "Review",
      summary: "Looks fine",
      startedAt: "2026-04-02T19:00:00.000Z",
      completedAt: "2026-04-02T19:01:00.000Z",
      duration: "1m",
      sessionId: "owner-sess",
      threadId: "claude-sess",
    };
    const output = renderJobStatusReport(job);
    assert.ok(output.includes("# Claude Code Job Status"));
    assert.ok(output.includes("| Field | Value |"));
    assert.ok(output.includes("| Job | `j1` |"));
    assert.ok(output.includes("| Kind | review |"));
    assert.ok(output.includes("| Title | Review |"));
    assert.ok(output.includes("| Started | 2026-04-02T19:00:00.000Z |"));
    assert.ok(output.includes("| Ended | 2026-04-02T19:01:00.000Z |"));
    assert.ok(output.includes("| Duration | 1m |"));
    assert.ok(output.includes("| Result | `$cc:result j1` |"));
    assert.ok(output.includes("| Claude Code session | `claude-sess` |"));
    assert.ok(output.includes("| Owning Codex session | `owner-sess` |"));
    assert.ok(output.includes("| Resume | `claude --resume claude-sess` |"));
  });

  it("shows cancel action for active jobs", () => {
    const job = {
      id: "j2",
      status: "running",
      phase: "reviewing",
      kindLabel: "review",
      startedAt: "2026-04-02T19:00:00.000Z",
      elapsed: "5s",
      lastProgressAt: "2026-04-02T19:00:04.000Z",
      progressAgeMs: 1000,
    };
    const output = renderJobStatusReport(job);
    assert.ok(output.includes("| Elapsed | 5s |"));
    assert.ok(output.includes("| Last progress | 2026-04-02T19:00:04.000Z |"));
    assert.ok(output.includes("| Progress age (ms) | 1000 |"));
    assert.ok(output.includes("| Cancel | `$cc:cancel j2` |"));
  });

  it("shows model fallback history", () => {
    const job = {
      id: "j3",
      status: "running",
      phase: "model_fallback",
      kindLabel: "rescue",
      startedAt: "2026-04-02T19:00:00.000Z",
      elapsed: "5s",
      modelFallbacks: [
        {
          fromModel: "claude-opus-4-8",
          toModel: "claude-sonnet-5",
          reason: "capacity",
        },
      ],
    };

    const output = renderJobStatusReport(job);

    assert.ok(output.includes("| Model fallback | claude-opus-4-8 -> claude-sonnet-5 (capacity) |"));
  });

  it("shows Windows process-tree cleanup for failed cancellation", () => {
    const output = renderJobStatusReport(
      {
        id: "j4",
        status: "cancel_failed",
        pid: 12345,
        pgid: 54321,
        pidIdentity: "133820000000000000",
      },
      "win32"
    );

    assert.ok(output.includes("Verify process"));
    assert.ok(output.includes("ProcessId = 12345"));
    assert.ok(output.includes("133820000000000000"));
    assert.ok(output.includes("Manual cleanup (after verification)"));
    assert.ok(output.includes("taskkill /PID 54321 /T /F"));
    assert.ok(!output.includes("kill -9"));
  });

  it("shows Windows cleanup for a failed job that retains a live PID", () => {
    const output = renderJobStatusReport(
      {
        id: "j5",
        status: "failed",
        pid: 12345,
        pidIdentity: "2026-07-27T00:00:00.000Z",
      },
      "win32"
    );

    assert.ok(output.includes("Verify process"));
    assert.ok(output.includes("Get-CimInstance Win32_Process"));
    assert.ok(output.includes("2026-07-27T00:00:00.000Z"));
    assert.ok(output.includes("Manual cleanup (after verification)"));
    assert.ok(output.includes("taskkill /PID 12345 /T /F"));
  });

  it("does not suggest cleanup without a failed live Windows process", () => {
    const reports = [
      renderJobStatusReport(
        { id: "j6", status: "failed", pid: 12345 },
        "linux"
      ),
      renderJobStatusReport({ id: "j7", status: "failed" }, "win32"),
      renderJobStatusReport(
        { id: "j8", status: "completed", pid: 12345 },
        "win32"
      ),
    ];

    for (const output of reports) {
      assert.ok(!output.includes("Manual cleanup"));
    }
  });

  it("shows POSIX group cleanup for cancel_failed status", () => {
    const output = renderJobStatusReport(
      {
        id: "j9",
        status: "cancel_failed",
        pgid: 12345,
        pidIdentity: "987654",
      },
      "linux"
    );
    assert.ok(output.includes("Verify process"));
    assert.ok(output.includes("cat /proc/12345/stat"));
    assert.ok(output.includes("987654"));
    assert.ok(output.includes("Manual cleanup (after verification)"));
    assert.ok(output.includes("kill -9 -12345"));
  });

  it("surfaces pending SessionEnd cleanup without marking it terminal", () => {
    const output = renderJobStatusReport(
      {
        id: "j-pending-cleanup",
        status: "cancelling",
        phase: "session_cleanup_pending",
        pid: 12345,
        pidIdentity: "recorded-identity",
      },
      "linux"
    );

    assert.ok(output.includes("Automatic cleanup pending"));
    assert.ok(output.includes("Verify process"));
    assert.ok(output.includes("cat /proc/12345/stat"));
    assert.ok(output.includes("recorded-identity"));
    assert.ok(output.includes("Manual cleanup (after verification)"));
    assert.ok(output.includes("kill -9 -12345"));
    assert.ok(!output.includes("| Ended |"));
  });

  it("does not suggest POSIX cleanup without a recorded identity", () => {
    const output = renderJobStatusReport(
      {
        id: "j-pending-unverified",
        status: "cancelling",
        phase: "session_cleanup_pending",
        pid: 12345,
      },
      "linux"
    );

    assert.ok(output.includes("Automatic cleanup pending"));
    assert.ok(!output.includes("kill -9"));
    assert.ok(!output.includes("Manual cleanup"));
  });

  it("omits status cleanup when cancel_failed has no recorded process", () => {
    const output = renderJobStatusReport(
      { id: "j10", status: "cancel_failed" },
      "linux"
    );
    assert.ok(!output.includes("Manual cleanup"));
    assert.ok(!output.includes("kill -9"));
  });
});

// ---------------------------------------------------------------------------
// renderStoredJobResult
// ---------------------------------------------------------------------------

describe("renderStoredJobResult", () => {
  it("returns rendered content with session info", () => {
    const job = { id: "j1", sessionId: "owner-sess", threadId: "claude-sess" };
    const stored = {
      sessionId: "owner-sess",
      result: { result: {}, sessionId: "claude-sess" },
      rendered: "Review output here.",
    };
    const output = renderStoredJobResult(job, stored);
    assert.ok(output.includes("Review output here."));
    assert.ok(output.includes("Claude Code session: claude-sess"));
    assert.ok(output.includes("Owning Codex session: owner-sess"));
    assert.ok(output.includes("claude --resume claude-sess"));
  });

  it("does not treat the owning Codex session as a Claude resume target", () => {
    const job = { id: "j1", sessionId: "owner-sess" };
    const stored = {
      sessionId: "owner-sess",
      rendered: "Review output here.",
    };
    const output = renderStoredJobResult(job, stored);
    assert.ok(output.includes("Owning Codex session: owner-sess"));
    assert.ok(!output.includes("Claude Code session: owner-sess"));
    assert.ok(!output.includes("claude --resume owner-sess"));
  });

  it("returns rendered content for plain standard reviews", () => {
    const job = { id: "j1", status: "completed", title: "Claude Code Review" };
    const stored = {
      result: {
        review: "Review",
        codex: { stdout: "# Code Review\n\nLooks good." },
      },
      rendered: "# Claude Code Review\n\nTarget: working tree diff\n\nLooks good.\n",
    };
    const output = renderStoredJobResult(job, stored);
    assert.equal(output, "# Claude Code Review\n\nTarget: working tree diff\n\nLooks good.\n");
  });

  it("returns rawOutput if no rendered", () => {
    const job = { id: "j1", sessionId: "sess1" };
    const stored = { result: { rawOutput: "Task output." } };
    const output = renderStoredJobResult(job, stored);
    assert.ok(output.includes("Task output."));
  });

  it("returns codex stdout if rendered and rawOutput are absent", () => {
    const job = { id: "j1", status: "completed", title: "Claude Code Review" };
    const stored = { result: { codex: { stdout: "Review body." } } };
    const output = renderStoredJobResult(job, stored);
    assert.equal(output, "Review body.\n");
  });

  it("returns string stored result payloads", () => {
    const job = { id: "j1", status: "completed", title: "Claude Code Task" };
    const stored = { result: "Plain stored task output." };
    const output = renderStoredJobResult(job, stored);
    assert.equal(output, "Plain stored task output.\n");
  });

  it("appends model fallback history to stored output", () => {
    const job = { id: "j1", status: "completed", title: "Claude Code Task" };
    const stored = {
      result: {
        rawOutput: "Task output.",
        modelFallbacks: [
          {
            fromModel: "claude-opus-4-8",
            toModel: "claude-sonnet-5",
            reason: "capacity",
          },
        ],
      },
    };

    const output = renderStoredJobResult(job, stored);

    assert.ok(output.includes("Task output."));
    assert.ok(output.includes("Model fallback:\n- claude-opus-4-8 -> claude-sonnet-5 (capacity)"));
  });

  it("does not duplicate a model fallback block already present in rendered output", () => {
    const job = { id: "j1", status: "completed", title: "Claude Code Task" };
    const stored = {
      rendered:
        "Task output.\n\nModel fallback:\n- claude-opus-4-8 -> claude-sonnet-5 (capacity)\n",
      result: {
        modelFallbacks: [
          {
            fromModel: "claude-opus-4-8",
            toModel: "claude-sonnet-5",
            reason: "capacity",
          },
        ],
      },
    };

    const output = renderStoredJobResult(job, stored);

    assert.equal(output.split("Model fallback:").length - 1, 1);
  });

  it("recovers a structured adversarial review from rawOutput with prose preamble", () => {
    const job = { id: "j1", status: "completed", title: "Claude Code Adversarial Review" };
    const stored = {
      result: {
        review: "Adversarial Review",
        target: { label: "working tree diff" },
        result: null,
        rawOutput:
          "Now I have all the evidence I need. Here is the review:\n\n{\"verdict\":\"needs-attention\",\"summary\":\"Ship should wait.\",\"findings\":[{\"severity\":\"high\",\"title\":\"Race\",\"body\":\"A race exists.\",\"file\":\"scripts/example.mjs\",\"line_start\":10,\"line_end\":12,\"confidence\":0.9,\"recommendation\":\"Serialize writes.\"}],\"next_steps\":[\"Fix the race\"]}",
        parseError: "Could not parse structured JSON output from Claude Code.",
      },
      rendered:
        "# Claude Code Adversarial Review\n\nTarget: working tree diff\n\nNow I have all the evidence I need. Here is the review:\n\n{\"verdict\":\"needs-attention\"}\n",
    };
    const output = renderStoredJobResult(job, stored);
    assert.ok(output.includes("Verdict: needs-attention"));
    assert.ok(output.includes("Ship should wait."));
    assert.ok(output.includes("[high] Race"));
    assert.ok(output.includes("Fix the race"));
    assert.ok(!output.includes("{\"verdict\":\"needs-attention\"}"));
  });

  it("returns fallback when no result available", () => {
    const job = { id: "j1", status: "failed", title: "My Job" };
    const stored = {};
    const output = renderStoredJobResult(job, stored);
    assert.ok(output.includes("No captured result"));
  });

  it("includes error message from job", () => {
    const job = { id: "j1", status: "failed", errorMessage: "Timeout" };
    const stored = {};
    const output = renderStoredJobResult(job, stored);
    assert.ok(output.includes("Timeout"));
  });
});

// ---------------------------------------------------------------------------
// renderCancelReport
// ---------------------------------------------------------------------------

describe("renderCancelReport", () => {
  it("renders basic cancel confirmation", () => {
    const output = renderCancelReport({ id: "j1" });
    assert.ok(output.includes("Cancelled j1"));
    assert.ok(output.includes("$cc:status"));
  });

  it("includes title and summary if present", () => {
    const output = renderCancelReport({ id: "j1", title: "Review", summary: "Code review" });
    assert.ok(output.includes("Title: Review"));
    assert.ok(output.includes("Summary: Code review"));
  });

  it("shows manual cleanup warning for cancel_failed", () => {
    const output = renderCancelReport(
      {
        id: "j1",
        status: "cancel_failed",
        pgid: 12345,
        pidIdentity: "987654",
      },
      "linux"
    );
    assert.ok(output.includes("Verify process before cleanup"));
    assert.ok(output.includes("cat /proc/12345/stat"));
    assert.ok(output.includes("987654"));
    assert.ok(output.includes("Manual cleanup (after verification)"));
    assert.ok(output.includes("kill -9 -12345"));
  });

  it("does not render a POSIX destructive command without identity", () => {
    const output = renderCancelReport(
      { id: "j1", status: "cancel_failed", pgid: 12345 },
      "linux"
    );
    assert.ok(output.includes("no recorded process identity"));
    assert.ok(!output.includes("kill -9"));
  });

  it("shows Windows process-tree cleanup for cancel_failed", () => {
    const output = renderCancelReport(
      {
        id: "j1",
        status: "cancel_failed",
        pid: 12345,
        pgid: 54321,
        pidIdentity: "133820000000000000",
      },
      "win32"
    );
    assert.ok(output.includes("Verify process before cleanup"));
    assert.ok(output.includes("Get-CimInstance Win32_Process"));
    assert.ok(output.includes("ProcessId = 12345"));
    assert.ok(output.includes("133820000000000000"));
    assert.ok(output.includes("Manual cleanup (after verification)"));
    assert.ok(output.includes("taskkill /PID 54321 /T /F"));
    assert.ok(!output.includes("kill -9"));
  });

  it("does not render a destructive command when cancel_failed has no PID", () => {
    const output = renderCancelReport(
      { id: "j1", status: "cancel_failed" },
      "win32"
    );
    assert.ok(output.includes("no cleanup PID was recorded"));
    assert.ok(!output.includes("taskkill"));
  });
});
