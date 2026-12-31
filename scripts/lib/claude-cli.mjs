/**
 * Copyright 2026 Sendbird, Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Claude Code CLI wrapper — replaces Codex app-server + broker pattern.
 * Spawns `claude -p` subprocess per invocation.
 */

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  normalizePathSlashes,
  resolveCodexHome,
  resolvePluginRuntimeRoot,
} from "./codex-paths.mjs";
import {
  getProcessIdentity,
  getSpawnedProcessIdentity,
  isAmbiguousLegacyIdentity,
  isProcessAlive,
  isProcessGroupAlive,
  terminateProcessTree,
  terminateProcessTreeIfIdentityMatches,
} from "./process.mjs";
import { collectProjectReviewRestrictions } from "./review-worktree.mjs";

const CLAUDE_BIN = "claude";
export const MAX_STREAM_PARSER_UNKNOWN_EVENTS = 50;
export const MAX_STREAM_PARSER_PARSE_ERRORS = 50;
export const MAX_STREAM_PARSER_DIAGNOSTICS = 50;
export const MAX_STREAM_PARSER_TOOL_USES = 256;
export const MAX_STREAM_PARSER_TOUCHED_FILES = 256;
export const MAX_STREAM_PARSER_MODEL_EVENTS = 50;
export const MAX_STREAM_PARSER_ADVISOR_CALL_IDS = 256;
const ADVISOR_CALL_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_STDERR_BYTES = 64 * 1024;
export const SANDBOX_TEMP_DIR = normalizePathSlashes(path.resolve(os.tmpdir()));

const MODEL_FALLBACK_RE = /\bmodel[_ -]?(?:fallback|switch|switched|downgrade|downgraded)\b/i;
const SYNTHETIC_MODEL_IDS = new Set(["<synthetic>"]);
const MODEL_FIELD_NAMES = [
  "model",
  "actual_model",
  "actualModel",
  "selected_model",
  "selectedModel",
];
const CLIENT_LIST_TOOLS_WITHOUT_TOOLS_CAPABILITY =
  "Client.listTools() called but server does not advertise tools capability - returning empty list";
export const CLIENT_LIST_TOOLS_WITHOUT_TOOLS_CAPABILITY_CODE =
  "CLIENT_LIST_TOOLS_WITHOUT_TOOLS_CAPABILITY";

function resolveClaudeNpmShim(shimPath) {
  let source;
  try {
    source = fs.readFileSync(shimPath, "utf8");
  } catch {
    return null;
  }

  const match = source.match(
    /"%(?:dp0%|~dp0)[\\/]([^"\r\n]*@anthropic-ai[\\/]claude-code[\\/](?:cli\.js|bin[\\/]claude\.exe))"/iu
  );
  if (!match) {
    return null;
  }

  const parts = match[1].split(/[\\/]/u);
  const target = path.resolve(path.dirname(shimPath), ...parts);
  try {
    if (!fs.statSync(target).isFile()) {
      return null;
    }
  } catch {
    return null;
  }

  return target.toLowerCase().endsWith(".exe")
    ? { executable: target, prefixArgs: [] }
    : { executable: process.execPath, prefixArgs: [target] };
}

export function resolveClaudeCommand(platform = process.platform, env = process.env) {
  if (platform !== "win32") {
    return { executable: CLAUDE_BIN, prefixArgs: [] };
  }

  const searchPath = env.PATH ?? env.Path ?? "";
  let firstShimError = null;
  for (const entry of searchPath.split(";")) {
    const directory = entry.trim().replace(/^"(.*)"$/u, "$1");
    if (!directory) {
      continue;
    }

    const nativeExecutable = path.join(directory, `${CLAUDE_BIN}.exe`);
    try {
      if (fs.statSync(nativeExecutable).isFile()) {
        return { executable: nativeExecutable, prefixArgs: [] };
      }
    } catch {
      // Keep searching PATH.
    }

    const npmShim = path.join(directory, `${CLAUDE_BIN}.cmd`);
    const resolvedShim = resolveClaudeNpmShim(npmShim);
    if (resolvedShim) {
      return resolvedShim;
    }
    try {
      if (fs.statSync(npmShim).isFile()) {
        firstShimError ??= {
          executable: null,
          prefixArgs: [],
          error: `Found Claude command shim at ${npmShim}, but its target could not be resolved safely`,
        };
      }
    } catch {
      // Keep searching PATH.
    }
  }

  return firstShimError ?? { executable: CLAUDE_BIN, prefixArgs: [] };
}

function pushBoundedTail(list, value, maxEntries) {
  list.push(value);
  if (list.length > maxEntries) {
    list.splice(0, list.length - maxEntries);
  }
}

// Untrusted stream metadata is kept only as a short identifier token. Anything
// else (objects, long strings) can carry private payload and is not retained.
const METADATA_TOKEN_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const UNSUPPORTED_METADATA = "unsupported_metadata";
function metadataToken(value) {
  return typeof value === "string" && METADATA_TOKEN_RE.test(value) ? value : null;
}

function pushUniqueBoundedTail(list, value, maxEntries) {
  if (!value || list.includes(value)) {
    return;
  }
  pushBoundedTail(list, value, maxEntries);
}

function sliceTextTailByBytes(text, maxBytes) {
  const normalized = typeof text === "string" ? text : String(text ?? "");
  if (!normalized || maxBytes <= 0) {
    return "";
  }
  if (Buffer.byteLength(normalized, "utf8") <= maxBytes) {
    return normalized;
  }

  let low = 0;
  let high = normalized.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (Buffer.byteLength(normalized.slice(mid), "utf8") > maxBytes) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  let start = low;
  let retained = normalized.slice(start);
  while (start < normalized.length && Buffer.byteLength(retained, "utf8") > maxBytes) {
    start += 1;
    retained = normalized.slice(start);
  }
  return retained;
}

function appendTextTail(existing, chunk, maxBytes) {
  const next = `${existing ?? ""}${chunk ?? ""}`;
  return sliceTextTailByBytes(next, maxBytes);
}

function firstStringField(source, names) {
  if (!source || typeof source !== "object") {
    return null;
  }
  for (const name of names) {
    const value = source[name];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function firstStringFieldFromSources(sources, names) {
  for (const source of sources) {
    const value = firstStringField(source, names);
    if (value) {
      return value;
    }
  }
  return null;
}

function collectEventModelSources(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }
  const sources = [value];
  if (value.event && typeof value.event === "object" && !Array.isArray(value.event)) {
    sources.push(value.event);
    if (
      value.event.message &&
      typeof value.event.message === "object" &&
      !Array.isArray(value.event.message)
    ) {
      sources.push(value.event.message);
    }
  }
  if (value.message && typeof value.message === "object" && !Array.isArray(value.message)) {
    sources.push(value.message);
  }
  return sources;
}

function firstModelUsageKey(value) {
  const modelUsage =
    value && typeof value === "object" && !Array.isArray(value)
      ? value.modelUsage
      : null;
  if (!modelUsage || typeof modelUsage !== "object" || Array.isArray(modelUsage)) {
    return null;
  }
  const keys = Object.keys(modelUsage).filter((key) => key.trim());
  return keys.length === 1 ? keys[0] : null;
}

function collectModelUsageSources(value) {
  return collectEventModelSources(value)
    .map((source) => source.modelUsage)
    .filter((modelUsage) => modelUsage && typeof modelUsage === "object" && !Array.isArray(modelUsage));
}

function isSyntheticModelId(model) {
  const normalized = typeof model === "string" ? model.trim() : "";
  return Boolean(normalized && SYNTHETIC_MODEL_IDS.has(normalized.toLowerCase()));
}

function hasSyntheticModelSignal(value) {
  for (const source of collectEventModelSources(value)) {
    for (const name of MODEL_FIELD_NAMES) {
      if (isSyntheticModelId(source[name])) {
        return true;
      }
    }
  }
  return collectModelUsageSources(value).some((modelUsage) =>
    Object.keys(modelUsage).some((key) => isSyntheticModelId(key))
  );
}

function normalizeObservedModel(model) {
  const normalized = typeof model === "string" ? model.trim() : "";
  if (!normalized || isSyntheticModelId(normalized)) {
    return null;
  }
  return normalized;
}

function extractContextWindow(value, observedModel) {
  for (const modelUsage of collectModelUsageSources(value)) {
    const entries = Object.entries(modelUsage).filter(
      ([model, usage]) =>
        !isSyntheticModelId(model) &&
        usage &&
        !Array.isArray(usage)
    );
    const equivalentEntries = entries.filter(([model]) =>
      areModelIdsEquivalent(model, observedModel)
    );
    const observedCanonical = canonicalModelForComparison(observedModel);
    const exactEntries = equivalentEntries.filter(
      ([model]) => canonicalModelForComparison(model) === observedCanonical
    );
    const candidates = exactEntries.length > 0 ? exactEntries : equivalentEntries;
    const usage = candidates.length === 1 ? candidates[0][1] : null;
    if (Number.isSafeInteger(usage?.contextWindow) && usage.contextWindow > 0) {
      return usage.contextWindow;
    }
  }
  return null;
}

function extractRawObservedModel(value) {
  return (
    firstStringFieldFromSources(collectEventModelSources(value), MODEL_FIELD_NAMES) ??
    firstModelUsageKey(value)
  );
}

function extractObservedModel(value) {
  return normalizeObservedModel(extractRawObservedModel(value));
}

function extractClaudeLimitResetText(text) {
  const normalized = String(text ?? "");
  const candidates = [];
  for (const match of normalized.matchAll(CLAUDE_USAGE_LIMIT_EPOCH_GLOBAL_RE)) {
    const resetText = formatClaudeLimitEpoch(match[1]);
    if (resetText) {
      candidates.push({ index: match.index ?? 0, resetText });
    }
  }
  for (const match of normalized.matchAll(CLAUDE_LIMIT_RESET_TEXT_RE)) {
    const resetText = match[1]?.trim();
    if (resetText) {
      candidates.push({ index: match.index ?? 0, resetText });
    }
  }
  candidates.sort((left, right) => left.index - right.index);
  return candidates.at(-1)?.resetText ?? null;
}

const CLAUDE_FINAL_MESSAGE_LIMIT_RE =
  /(?:you(?:'|’)?ve|you have)\s+(?:hit|reached)\s+your\s+.*limit|\b(?:session|usage)\s+limit\b.{0,120}\bresets(?:\s+at)?\b|\b(?:session|usage)\s+limit\s+reached\b/i;
const CLAUDE_ERROR_LIMIT_RE =
  /(?:you(?:'|’)?ve|you have)\s+(?:hit|reached)\s+your\s+.*limit|\b(?:session|usage)\s+limit\b|rate[_ -]?limit|\b429\b/i;
const CLAUDE_AUTH_ERROR_RE =
  /\bnot (?:logged|signed) in\b|\bnot authenticated\b|\bauthentication required\b|\binvalid api key\b|\b(?:oauth|access) (?:token|session)\b.{0,80}\bexpired\b|\bclaude auth login\b/i;
// Exact refusal observed from Claude Code when an organization disables subscription access.
const CLAUDE_SUBSCRIPTION_REFUSAL_RE =
  /\borganization has disabled Claude subscription access\b/i;
const CLAUDE_UNKNOWN_OPTION_RE = /\berror: unknown option '(-{1,2}[A-Za-z0-9][\w-]*)'/;
const CLAUDE_USAGE_LIMIT_EPOCH_RE =
  /\b(?:claude\s+ai\s+)?(?:session|usage)\s+limit\s+reached\|(\d{10}|\d{13})\b/i;
const CLAUDE_USAGE_LIMIT_EPOCH_GLOBAL_RE =
  /\b(?:claude\s+ai\s+)?(?:session|usage)\s+limit\s+reached\|(\d{10}|\d{13})\b/gi;
const CLAUDE_LIMIT_RESET_TEXT_RE =
  /(?:(?:you(?:'|’)?ve|you have)\s+(?:hit|reached)\s+your\s+[^\r\n.]*?limit|\b(?:session|usage)\s+limit(?:\s+reached)?\b)[^\r\n.]*?\bresets(?:\s+at)?\s+([^\r\n.]+)/gi;
const CLAUDE_ERROR_RESET_TEXT_RE =
  /(?:rate[_ -]?limit|\b429\b)[^\r\n.]{0,120}?\bresets\s+at\s+([^\r\n.]+)/gi;

function formatClaudeLimitEpoch(rawEpoch) {
  const epoch = String(rawEpoch ?? "");
  const epochMs = Number(epoch.length === 13 ? epoch : `${epoch}000`);
  const resetDate = new Date(epochMs);
  if (Number.isFinite(epochMs) && !Number.isNaN(resetDate.getTime())) {
    return resetDate.toISOString();
  }
  return null;
}

function lastCapturedMatch(regex, text) {
  regex.lastIndex = 0;
  let last = null;
  let match = regex.exec(text);
  while (match) {
    last = match[1]?.trim() || last;
    match = regex.exec(text);
  }
  return last;
}

function extractClaudeLimitResetTextFromError(text) {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (CLAUDE_ERROR_LIMIT_RE.test(line)) {
      const resetText =
        extractClaudeLimitResetText(line) ??
        lastCapturedMatch(CLAUDE_ERROR_RESET_TEXT_RE, line);
      if (resetText) {
        return resetText;
      }
    }
  }
  return null;
}

export function classifyClaudeFailure(value = {}) {
  const finalMessage = typeof value.finalMessage === "string" ? value.finalMessage.trim() : "";
  const stderr = typeof value.stderr === "string" ? value.stderr.trim() : "";
  const terminalErrorText = typeof value.terminalErrorText === "string" ? value.terminalErrorText.trim() : "";
  const message = [finalMessage, stderr].filter(Boolean).join("\n").trim() || terminalErrorText;
  if (!message) {
    return null;
  }
  const finalMessageLimit = Boolean(
    value.finalMessageHasLimitSignal &&
      finalMessage &&
      CLAUDE_FINAL_MESSAGE_LIMIT_RE.test(finalMessage)
  );
  const stderrLimit = Boolean(
    stderr &&
      !(value.exitCode === 0 && value.receivedTerminalEvent === true) &&
      CLAUDE_ERROR_LIMIT_RE.test(stderr)
  );
  if (finalMessageLimit || stderrLimit) {
    const limitSource = finalMessageLimit ? finalMessage : stderr;
    const resetText = finalMessageLimit
      ? extractClaudeLimitResetText(limitSource) ?? extractClaudeLimitResetTextFromError(stderr)
      : extractClaudeLimitResetTextFromError(stderr);
    return {
      kind: "claude_rate_limit",
      message,
      resetText,
    };
  }
  const finalMessageAuth = Boolean(
    value.finalMessageHasAuthSignal &&
      finalMessage &&
      CLAUDE_AUTH_ERROR_RE.test(finalMessage)
  );
  const stderrAuth = Boolean(
    stderr &&
      value.exitCode !== 0 &&
      Number.isInteger(value.exitCode) &&
      value.receivedTerminalEvent === false &&
      CLAUDE_AUTH_ERROR_RE.test(stderr)
  );
  if (finalMessageAuth || stderrAuth || (terminalErrorText && CLAUDE_AUTH_ERROR_RE.test(terminalErrorText))) {
    return {
      kind: "claude_auth",
      message,
      resetText: null,
    };
  }
  // Both signals below need a real error: the result text of an API-error terminal
  // event (`terminalErrorText`, never the merged streamed answer), or stderr from a
  // command that failed before any terminal event. A successful answer, or a run that
  // ends for another reason, is not a refusal just because its text quotes the message.
  const failedBeforeTerminal = Boolean(
    stderr &&
      value.exitCode !== 0 &&
      Number.isInteger(value.exitCode) &&
      value.receivedTerminalEvent === false
  );
  if (
    (typeof value.terminalErrorText === "string" &&
      CLAUDE_SUBSCRIPTION_REFUSAL_RE.test(value.terminalErrorText)) ||
    (failedBeforeTerminal && CLAUDE_SUBSCRIPTION_REFUSAL_RE.test(stderr))
  ) {
    return {
      kind: "claude_subscription_refused",
      message,
      resetText: null,
    };
  }
  const unknownOption = failedBeforeTerminal ? CLAUDE_UNKNOWN_OPTION_RE.exec(stderr) : null;
  if (unknownOption) {
    return {
      kind: "claude_cli_unsupported",
      message,
      option: unknownOption[1],
      resetText: null,
    };
  }
  return null;
}

function collectStringValues(value, strings = []) {
  if (typeof value === "string") {
    strings.push(value);
    return strings;
  }
  if (!value || typeof value !== "object") {
    return strings;
  }
  const values = Array.isArray(value) ? value : Object.values(value);
  for (const item of values) {
    collectStringValues(item, strings);
  }
  return strings;
}

function hasClaudeLimitText(value) {
  return collectStringValues(value).some(
    (text) => CLAUDE_USAGE_LIMIT_EPOCH_RE.test(text) || CLAUDE_FINAL_MESSAGE_LIMIT_RE.test(text)
  );
}

function hasClaudeAuthText(value) {
  return collectStringValues(value).some((text) =>
    CLAUDE_AUTH_ERROR_RE.test(text)
  );
}

function compactModelEvent(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const nestedEvent =
    value.event && typeof value.event === "object" && !Array.isArray(value.event)
      ? value.event
      : null;
  const sources = nestedEvent ? [value, nestedEvent] : [value];
  const modelContext = [
    value.type,
    value.subtype,
    value.name,
    typeof value.event === "string" ? value.event : null,
    nestedEvent?.type,
    nestedEvent?.name,
    nestedEvent?.subtype,
  ].filter((part) => typeof part === "string").join(" ");
  const hasFallbackMarker = MODEL_FALLBACK_RE.test(modelContext);
  const fromModel = firstStringFieldFromSources(sources, [
    "from_model",
    "fromModel",
    "previous_model",
    "previousModel",
    "original_model",
    "originalModel",
    "requested_model",
    "requestedModel",
    "source_model",
    "sourceModel",
  ]);
  const toModel =
    firstStringFieldFromSources(sources, [
      "to_model",
      "toModel",
      "fallback_model",
      "fallbackModel",
      "new_model",
      "newModel",
      "current_model",
      "currentModel",
      "actual_model",
      "actualModel",
      "selected_model",
      "selectedModel",
    ]) ??
    (hasFallbackMarker ? firstStringFieldFromSources(sources, ["model"]) : null);

  if (!hasFallbackMarker && !(fromModel && toModel && fromModel !== toModel)) {
    return null;
  }
  if (!fromModel && !toModel) {
    return null;
  }

  const reason = firstStringFieldFromSources(sources, ["reason", "message", "detail", "details"]);
  return {
    fromModel,
    toModel,
    reason,
    source: firstStringFieldFromSources(sources, ["subtype", "type", "name"]) ?? "model_fallback",
    timestamp: new Date().toISOString(),
  };
}

function formatModelEventMessage(event) {
  const from = event?.fromModel ?? "unknown";
  const to = event?.toModel ?? "unknown";
  const reason = event?.reason ? ` (${event.reason})` : "";
  return `Claude model fallback: ${from} -> ${to}${reason}`;
}

function canonicalModelForComparison(model) {
  const normalized = String(model ?? "").trim().toLowerCase();
  if (!normalized) {
    return "";
  }
  const withoutContextSuffix = normalized.replace(/\[[^\]]+\]$/u, "");
  const withoutDateSuffix = withoutContextSuffix.replace(/-\d{8}$/u, "");
  return withoutDateSuffix;
}

export function areModelIdsEquivalent(left, right) {
  const a = canonicalModelForComparison(left);
  const b = canonicalModelForComparison(right);
  if (!a || !b) {
    return false;
  }
  if (a === b) {
    return true;
  }
  if (!a.startsWith("claude-") && (b === `claude-${a}` || b.startsWith(`claude-${a}-`))) {
    return true;
  }
  if (!b.startsWith("claude-") && (a === `claude-${b}` || a.startsWith(`claude-${b}-`))) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Availability & Auth
// ---------------------------------------------------------------------------

export function getClaudeAvailability(cwd) {
  try {
    const command = resolveClaudeCommand();
    if (command.error) {
      return { available: false, detail: command.error };
    }
    const result = spawnSync(command.executable, [...command.prefixArgs, "--version"], {
      cwd,
      encoding: "utf8",
      timeout: 10_000,
      windowsHide: true,
    });
    if (result.status !== 0) throw new Error("non-zero exit");
    return { available: true, detail: (result.stdout ?? "").trim() };
  } catch {
    return { available: false, detail: "claude CLI not found in PATH" };
  }
}

// Oldest Claude Code CLI supported for protected (project-isolated) reviews and for tasks.
// 2.1.321 adds sandbox/permission and MCP OAuth redirect fixes to the earlier
// excluded-settings and resumed-worktree protections;
// a documented conservative floor, not a tested matrix of later releases.
export const MIN_PROTECTED_REVIEW_CLAUDE_VERSION = "2.1.321";

// Stable releases only: "2.1.296" or "2.1.296 (Claude Code)". Prereleases and
// unknown suffixes are not trusted to carry a capability.
function parseClaudeVersion(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?: \(Claude Code\))?$/.exec(String(text ?? "").trim());
  return match ? match.slice(1).map(Number) : null;
}

/** True when `versionText` is a stable Claude Code release at or above `minimum`. */
export function isClaudeVersionAtLeast(versionText, minimum) {
  const found = parseClaudeVersion(versionText);
  const floor = parseClaudeVersion(minimum);
  if (!found || !floor) return false;
  const difference = found.map((part, index) => part - floor[index]).find((part) => part !== 0);
  return difference === undefined || difference > 0;
}

function assertClaudeVersion(cwd, code, subject) {
  const minimum = MIN_PROTECTED_REVIEW_CLAUDE_VERSION;
  const availability = getClaudeAvailability(cwd);
  if (availability.available && isClaudeVersionAtLeast(availability.detail, minimum)) {
    return;
  }
  const detail = availability.available
    ? `found ${JSON.stringify(availability.detail || "no version")}`
    : availability.detail;
  throw Object.assign(
    new Error(
      `${code}: ${subject} require Claude Code CLI ${minimum} or later (${detail}). ` +
        "The run did not start. An operator must update Claude Code; the plugin does not retry with weaker isolation."
    ),
    { code }
  );
}

function assertProtectedReviewSupport(cwd) {
  assertClaudeVersion(cwd, "CLAUDE_REVIEW_UNSUPPORTED", "Protected reviews and read-only tasks");
}

/** Refuse a write task when the CLI cannot make the sandbox mandatory. */
export function assertSandboxedWriteSupport(cwd) {
  assertClaudeVersion(cwd, "CLAUDE_WRITE_UNSUPPORTED", "Write tasks");
}

// Oldest stable CLI known to accept the hidden `--advisor <model>` flag. The
// flag is not listed in `--help`, so support is decided from the version alone.
export const MIN_ADVISOR_CLAUDE_VERSION = "2.1.293";
const ADVISOR_DISABLE_ENV = "CLAUDE_CODE_DISABLE_ADVISOR_TOOL";
const ADVISOR_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}(\[[A-Za-z0-9]{1,16}\])?$/;

/**
 * Normalize an advisor policy: `undefined` (not given), "inherit", "off", or an
 * alias/model id for the native `--advisor` flag. Throws before any model turn.
 */
export function normalizeAdvisorPolicy(value) {
  if (value == null) return undefined;
  if (typeof value !== "string") {
    const kind = Array.isArray(value) ? "array" : typeof value;
    throw Object.assign(
      new Error(`CLAUDE_ADVISOR_INVALID: Invalid advisor of type ${kind}. Use inherit, off, a model alias, or a model ID.`),
      { code: "CLAUDE_ADVISOR_INVALID" }
    );
  }
  const text = value.trim();
  const lowered = text.toLowerCase();
  if (lowered === "inherit" || lowered === "off") return lowered;
  if (!ADVISOR_MODEL_RE.test(text)) {
    throw Object.assign(
      new Error(
        `CLAUDE_ADVISOR_INVALID: Invalid advisor ${JSON.stringify(text.slice(0, 40))}. ` +
          "Use inherit, off, a model alias, or a model ID."
      ),
      { code: "CLAUDE_ADVISOR_INVALID" }
    );
  }
  return MODEL_ALIASES.get(lowered) ?? text;
}

const isExplicitAdvisor = (policy) => policy !== undefined && policy !== "inherit" && policy !== "off";

/** Refuse an explicit advisor model before a turn when the CLI cannot be proven to support it. */
export function assertAdvisorSupport(cwd, policy) {
  if (!isExplicitAdvisor(normalizeAdvisorPolicy(policy))) return;
  const availability = getClaudeAvailability(cwd);
  if (availability.available && isClaudeVersionAtLeast(availability.detail, MIN_ADVISOR_CLAUDE_VERSION)) {
    return;
  }
  const detail = availability.available
    ? `found ${JSON.stringify(availability.detail || "no version")}`
    : availability.detail;
  throw Object.assign(
    new Error(
      `CLAUDE_ADVISOR_UNSUPPORTED: An explicit advisor requires Claude Code CLI ${MIN_ADVISOR_CLAUDE_VERSION} or later (${detail}). ` +
        "The turn did not start. Update Claude Code, or use --advisor inherit or --advisor off. " +
        "The plugin does not retry without the requested advisor."
    ),
    { code: "CLAUDE_ADVISOR_UNSUPPORTED" }
  );
}

/**
 * Probe `claude auth status`. `state` separates a confirmed logout
 * ("unauthenticated") from probe failures that prove nothing about the login:
 * "timeout", "spawn_failed" and "probe_failed". `loggedIn` is true only for
 * "authenticated" and "api_key".
 * @returns {{available: boolean, loggedIn: boolean, state: string, detail: string, loginExpiresAt?: string}}
 */
export function getClaudeAuthStatus(cwd) {
  if (process.env.ANTHROPIC_API_KEY) {
    return { available: true, loggedIn: true, state: "api_key", detail: "API key configured" };
  }
  const command = resolveClaudeCommand();
  if (command.error) {
    return { available: false, loggedIn: false, state: "spawn_failed", detail: command.error };
  }
  const result = spawnSync(command.executable, [...command.prefixArgs, "auth", "status"], {
    cwd,
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  const spawnError = /** @type {NodeJS.ErrnoException | undefined} */ (result.error);
  if (spawnError?.code === "ETIMEDOUT") {
    return {
      available: true,
      loggedIn: false,
      state: "timeout",
      detail: "`claude auth status` did not finish within 10 seconds",
    };
  }
  if (spawnError) {
    return {
      available: false,
      loggedIn: false,
      state: "spawn_failed",
      detail: `claude CLI could not be started (${spawnError.code ?? spawnError.message})`,
    };
  }
  const stdout = String(result.stdout ?? "");
  let reported = null;
  try {
    reported = JSON.parse(stdout);
  } catch {}
  if (
    reported?.loggedIn === false ||
    (result.status !== 0 && CLAUDE_AUTH_ERROR_RE.test(`${stdout}\n${result.stderr ?? ""}`))
  ) {
    return {
      available: true,
      loggedIn: false,
      state: "unauthenticated",
      detail: "not authenticated — run `claude auth login`",
    };
  }
  if (result.status === 0) {
    const loginExpiresAt = typeof reported?.loginExpiresAt === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(reported.loginExpiresAt) &&
      Number.isFinite(Date.parse(reported.loginExpiresAt))
      ? reported.loginExpiresAt : null;
    return {
      available: true, loggedIn: true, state: "authenticated", detail: "authenticated",
      ...(loginExpiresAt ? { loginExpiresAt } : {}),
    };
  }
  return {
    available: true,
    loggedIn: false,
    state: "probe_failed",
    detail: `\`claude auth status\` failed (${result.status === null ? `signal ${result.signal}` : `exit ${result.status}`})`,
  };
}

/**
 * Turn a failed `getClaudeAuthStatus` result into a stable code and a message
 * that recommends `claude auth login` only for a confirmed logout.
 */
export function claudeAuthProblem(status) {
  if (status.loggedIn) return null;
  switch (status.state) {
    case "unauthenticated":
      return {
        code: "CLAUDE_AUTH",
        message: "Claude Code CLI is not authenticated. Run `claude auth login` and retry.",
      };
    case "timeout":
      return {
        code: "CLAUDE_AUTH_PROBE_TIMEOUT",
        message:
          "The Claude Code authentication check timed out, so the login state is unknown. Run `claude auth status`, then retry.",
      };
    case "probe_failed":
      return {
        code: "CLAUDE_AUTH_PROBE_FAILED",
        message: `The Claude Code authentication check failed, so the login state is unknown (${status.detail}). Run \`claude auth status\` to see why, then retry.`,
      };
    default:
      return {
        code: "CLAUDE_UNAVAILABLE",
        message:
          "Claude Code CLI is not installed or is missing required runtime support. Install it, then rerun `$cc:setup`.",
      };
  }
}

/**
 * Bounded advisor telemetry for one primary turn. `requested` is the plugin
 * policy; the other fields are observations. `calls` counts distinct advisor
 * call IDs and is a lower bound when `countExact` is false. Zero calls is
 * "not_observed", not proof that the advisor was disabled. The native stream
 * does not identify the advisor model, so `observedModel` stays null.
 */
export function summarizeAdvisorTelemetry(advisor, requested) {
  const calls = Array.isArray(advisor?.callIds) ? advisor.callIds.length : 0;
  const diagnostics = Array.isArray(advisor?.diagnostics) ? [...advisor.diagnostics] : [];
  const countExact = diagnostics.length === 0;
  return {
    requested: normalizeAdvisorPolicy(requested) ?? "inherit",
    calls,
    countExact,
    observedModel: null,
    status: !countExact ? "incomplete" : calls > 0 ? "observed" : "not_observed",
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Stream Parser — fail-safe with chunk-boundary buffering
// ---------------------------------------------------------------------------

export class StreamParser {
  constructor() {
    this.buffer = "";
    this.state = {
      sessionId: null,
      finalMessage: "",
      structuredOutput: null,
      terminalSubtype: null,
      terminalReason: null,
      terminalIsError: null,
      terminalResultText: "",
      lastMessageText: "",
      receivedTerminalEvent: false,
      unknownEvents: [],
      parseErrors: [],
      unresolvedParseErrors: 0,
      streamDiagnostics: [],
      toolUses: [],
      toolResults: [],
      touchedFiles: [],
      advisor: { callIds: [], diagnostics: [] },
      modelEvents: [],
      finalModel: null,
      contextWindow: null,
      hasTerminalLimitSignal: false,
      hasTerminalAuthSignal: false,
    };
  }

  /** Feed a raw stdout chunk. Returns parsed events. */
  feed(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop(); // keep incomplete trailing line
    // flatMap: one line can yield several events (a forwarded subagent
    // assistant record carries multiple content blocks).
    return lines.flatMap((l) => {
      const parsed = this._parseLine(l);
      return parsed ? (Array.isArray(parsed) ? parsed : [parsed]) : [];
    });
  }

  /** Flush remaining buffer at stream end. */
  flush() {
    if (this.buffer.trim()) {
      const parsed = this._parseLine(this.buffer);
      this.buffer = "";
      return parsed ? (Array.isArray(parsed) ? parsed : [parsed]) : [];
    }
    return [];
  }

  _parseLine(line) {
    if (!line.trim()) return null;
    if (line === CLIENT_LIST_TOOLS_WITHOUT_TOOLS_CAPABILITY) {
      pushBoundedTail(
        this.state.streamDiagnostics,
        { code: CLIENT_LIST_TOOLS_WITHOUT_TOOLS_CAPABILITY_CODE },
        MAX_STREAM_PARSER_DIAGNOSTICS
      );
      return null;
    }
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      // Keep no raw text: the line and the JSON.parse message can both hold private payload.
      return this._recordParseError("INVALID_JSON", line);
    }
    try {
      // Forwarded subagent events (--forward-subagent-text) carry
      // parent_tool_use_id. Surface them as display-only progress; never let
      // them touch parent-turn state (finalMessage/toolUses/session/model).
      if (event.parent_tool_use_id) return this._handleSubagentEvent(event);
      // Extract session_id from any event
      const sessionId = metadataToken(event.session_id);
      if (sessionId && !this.state.sessionId) {
        this.state.sessionId = sessionId;
      }
      const modelEvent = compactModelEvent(event);
      if (modelEvent) {
        this.state.finalModel = modelEvent.toModel ?? this.state.finalModel;
        pushBoundedTail(
          this.state.modelEvents,
          modelEvent,
          MAX_STREAM_PARSER_MODEL_EVENTS
        );
        return {
          kind: "model_fallback",
          modelFallback: modelEvent,
          message: formatModelEventMessage(modelEvent),
          phase: "model_fallback",
          threadId: this.state.sessionId,
        };
      }
      this.state.finalModel = extractObservedModel(event) ?? this.state.finalModel;
      if (hasSyntheticModelSignal(event) && hasClaudeLimitText(event)) {
        this.state.hasTerminalLimitSignal = true;
      }
      if (hasSyntheticModelSignal(event) && hasClaudeAuthText(event)) {
        this.state.hasTerminalAuthSignal = true;
      }
      // Full records only feed advisor accounting; tools and text come from stream events.
      if (event.type === "assistant") this._recordAdvisorCalls(event.message?.content);
      switch (event.type) {
        case "user":
          for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
            if (block?.type !== "tool_result") continue;
            const use = this.state.toolUses.find((entry) => entry.toolUseId === block.tool_use_id);
            if (!use) continue;
            let isError = block.is_error === true;
            if (use.tool === "mcp__firecrawl__firecrawl_search") {
              for (const part of Array.isArray(block.content) ? block.content : [{ text: block.content }]) {
                if (typeof part?.text !== "string") continue;
                try {
                  const payload = JSON.parse(part.text);
                  if (payload?.success === false || payload?.isError === true) isError = true;
                } catch {}
              }
            }
            pushBoundedTail(this.state.toolResults, {
              toolUseId: block.tool_use_id,
              isError,
            }, MAX_STREAM_PARSER_TOOL_USES);
          }
          return null;
        case "stream_event":
          return this._handleStreamEvent(event);
        case "system":
          return this._handleSystemEvent(event);
        case "result":
          this.state.receivedTerminalEvent = true;
          // A sentinel, not null: classification must stay fail-closed for unusable values.
          this.state.terminalSubtype =
            typeof event.subtype === "string" ? metadataToken(event.subtype) ?? UNSUPPORTED_METADATA : null;
          this.state.terminalReason =
            typeof event.terminal_reason === "string"
              ? metadataToken(event.terminal_reason) ?? UNSUPPORTED_METADATA
              : null;
          this.state.terminalIsError =
            typeof event.is_error === "boolean" ? event.is_error : null;
          // Kept apart from finalMessage, which merges streamed answer text.
          this.state.terminalResultText =
            typeof event.result === "string" ? event.result : "";
          {
            const terminalModel = normalizeObservedModel(
              extractRawObservedModel(event)
            );
            const hasSyntheticTerminalModel = hasSyntheticModelSignal(event);
            if (hasSyntheticTerminalModel) {
              this.state.hasTerminalLimitSignal = true;
            }
            this.state.finalModel = terminalModel ?? this.state.finalModel;
            const attributionModel =
              terminalModel ??
              (hasSyntheticTerminalModel ? null : this.state.finalModel);
            this.state.contextWindow = attributionModel
              ? extractContextWindow(event, attributionModel)
              : null;
          }
          if (event.result) {
            this.state.finalMessage = mergeTerminalResultText(
              this.state.finalMessage,
              event.result
            );
            if (CLAUDE_USAGE_LIMIT_EPOCH_RE.test(event.result)) {
              this.state.hasTerminalLimitSignal = true;
            }
          }
          this.state.structuredOutput = event.structured_output ?? null;
          if (sessionId) this.state.sessionId = sessionId;
          return { kind: "result" };
        default:
          pushBoundedTail(this.state.unknownEvents, {
            type: metadataToken(event.type),
            ts: Date.now(),
          }, MAX_STREAM_PARSER_UNKNOWN_EVENTS);
          return null;
      }
    } catch {
      return this._recordParseError("EVENT_HANDLING_FAILED", line);
    }
  }

  _recordParseError(code, line) {
    this.state.unresolvedParseErrors++;
    pushBoundedTail(this.state.parseErrors, { code, length: line.length }, MAX_STREAM_PARSER_PARSE_ERRORS);
    return null;
  }

  /** Record advisor call IDs only. Input, advice and encrypted content are never kept. */
  _recordAdvisorCalls(blocks) {
    if (!Array.isArray(blocks)) return;
    const advisor = this.state.advisor;
    for (const block of blocks) {
      if (block?.type !== "server_tool_use" || block.name !== "advisor") continue;
      const id = block.id;
      if (typeof id !== "string" || !ADVISOR_CALL_ID_RE.test(id)) {
        pushUniqueBoundedTail(advisor.diagnostics, "CALL_ID_MISSING", MAX_STREAM_PARSER_DIAGNOSTICS);
      } else if (!advisor.callIds.includes(id)) {
        // A full set cannot detect a later repeat of a new ID, so the count becomes a lower bound.
        if (advisor.callIds.length < MAX_STREAM_PARSER_ADVISOR_CALL_IDS) advisor.callIds.push(id);
        else pushUniqueBoundedTail(advisor.diagnostics, "CALL_ID_LIMIT", MAX_STREAM_PARSER_DIAGNOSTICS);
      }
    }
  }

  _handleStreamEvent(event) {
    const inner = event.event;
    if (inner?.type === "message_start") {
      // Keep terminal-tail recovery within this parent message, not prior progress.
      this.state.finalMessage = "";
      this.state.lastMessageText = "";
      return null;
    }
    const delta = inner?.delta;
    if (delta?.type === "text_delta" && delta.text) {
      this.state.finalMessage += delta.text;
      this.state.lastMessageText += delta.text;
      return {
        kind: "text",
        text: delta.text,
        message: delta.text,
        phase: "running",
        threadId: this.state.sessionId,
      };
    }

    if (inner?.type === "content_block_delta") {
      const blockDelta = inner.delta;
      if (blockDelta?.type === "text_delta" && blockDelta.text) {
        this.state.finalMessage += blockDelta.text;
        this.state.lastMessageText += blockDelta.text;
        return {
          kind: "text",
          text: blockDelta.text,
          message: blockDelta.text,
          phase: "running",
          threadId: this.state.sessionId,
        };
      }
      if (blockDelta?.type === "thinking_delta" && blockDelta.thinking) {
        return {
          kind: "thinking",
          message: blockDelta.thinking,
          phase: "thinking",
          threadId: this.state.sessionId,
        };
      }
    }

    // Tool use events
    if (inner?.type === "content_block_start") {
      const cb = inner.content_block;
      // Only this copy separates blocks: finalMessage is shown to users and matched with the result.
      if (this.state.lastMessageText) this.state.lastMessageText += "\n";
      if (cb?.type === "thinking" || cb?.type === "redacted_thinking") {
        return {
          kind: "thinking",
          message: "Claude is thinking…",
          phase: "thinking",
          threadId: this.state.sessionId,
        };
      }
      if (cb?.type === "server_tool_use") {
        this._recordAdvisorCalls([cb]);
        return null;
      }
      if (cb?.type === "tool_use") {
        pushBoundedTail(
          this.state.toolUses,
          { tool: cb.name, input: cb.input,
            ...(typeof cb.id === "string" && /^[A-Za-z0-9_:-]{1,160}$/.test(cb.id) ? { toolUseId: cb.id } : {}),
          },
          MAX_STREAM_PARSER_TOOL_USES
        );
        if (cb.name === "Write" || cb.name === "Edit") {
          pushUniqueBoundedTail(
            this.state.touchedFiles,
            cb.input?.file_path ?? cb.input?.path ?? null,
            MAX_STREAM_PARSER_TOUCHED_FILES
          );
        }
        return {
          kind: "tool_use",
          tool: cb.name,
          input: cb.input,
          message: `Using tool: ${cb.name}`,
          phase: "tool",
          threadId: this.state.sessionId,
        };
      }
    }
    return null;
  }

  /**
   * Display-only progress for subagent (Task) events — liveness signal while
   * the parent turn is blocked on a Task tool. Never mutates parser state.
   * Current Claude forwards subagent output as complete top-level `assistant`
   * records; the `stream_event` branch covers partial-delta shapes.
   */
  _handleSubagentEvent(event) {
    const base = {
      subagent: true,
      parentToolUseId: event.parent_tool_use_id,
      phase: "subagent",
      threadId: this.state.sessionId,
    };
    if (event.type === "assistant") {
      const content = Array.isArray(event.message?.content)
        ? event.message.content
        : [];
      return content
        .map((block) => {
          if (block?.type === "text" && block.text) {
            return { ...base, kind: "subagent_text", text: block.text, message: block.text };
          }
          if (block?.type === "thinking" || block?.type === "redacted_thinking") {
            // Live captures show thinking blocks with empty text (signature
            // only); still a liveness signal.
            return {
              ...base,
              kind: "subagent_thinking",
              message: block.thinking || "Subagent thinking…",
            };
          }
          if (block?.type === "tool_use") {
            return {
              ...base,
              kind: "subagent_tool_use",
              tool: block.name,
              input: block.input,
              message: `Subagent using tool: ${block.name}`,
            };
          }
          return null;
        })
        .filter(Boolean);
    }
    if (event.type !== "stream_event") return null;
    const inner = event.event;
    const delta = inner?.delta;
    if (delta?.type === "text_delta" && delta.text) {
      return { ...base, kind: "subagent_text", text: delta.text, message: delta.text };
    }
    if (delta?.type === "thinking_delta" && delta.thinking) {
      return { ...base, kind: "subagent_thinking", message: delta.thinking };
    }
    const cb = inner?.type === "content_block_start" ? inner.content_block : null;
    if (cb?.type === "tool_use") {
      return {
        ...base,
        kind: "subagent_tool_use",
        tool: cb.name,
        input: cb.input,
        message: `Subagent using tool: ${cb.name}`,
      };
    }
    return null;
  }

  _handleSystemEvent(event) {
    if (event.subtype === "api_retry") {
      return {
        kind: "system",
        subtype: "api_retry",
        message: "API retry in progress",
        phase: "retry",
        threadId: this.state.sessionId,
      };
    }
    return null;
  }
}

function mergeTerminalResultText(existingText, terminalText) {
  const existing = typeof existingText === "string" ? existingText : "";
  const terminal = typeof terminalText === "string" ? terminalText : "";

  if (!terminal) {
    // Structured-output and tool-only turns can finish with an empty text result.
    return existing;
  }
  if (!existing) {
    return terminal;
  }

  // We observed one real failure mode where the terminal payload only contained
  // a truncated tail of the streamed answer. Preserve the longer streamed copy
  // only for that strict suffix case; otherwise the terminal result is the
  // authoritative final answer according to the streaming contract.
  if (existing.endsWith(terminal) && existing.length > terminal.length) {
    return existing;
  }

  return terminal;
}

// ---------------------------------------------------------------------------
// Turn Completion Validation
// ---------------------------------------------------------------------------

const CLAUDE_TERMINAL_FAILURES = Object.freeze({
  API_ERROR: Object.freeze({
    kind: "claude_api_error",
    terminalCategory: "CLAUDE_API_ERROR",
  }),
  MAX_TURNS: Object.freeze({
    kind: "claude_max_turns",
    terminalCategory: "CLAUDE_MAX_TURNS",
  }),
  MAX_BUDGET: Object.freeze({
    kind: "claude_max_budget",
    terminalCategory: "CLAUDE_MAX_BUDGET",
  }),
  STRUCTURED_OUTPUT_RETRIES: Object.freeze({
    kind: "claude_structured_output_retries",
    terminalCategory: "CLAUDE_STRUCTURED_OUTPUT_RETRIES",
  }),
  ABORTED: Object.freeze({
    kind: "claude_aborted",
    terminalCategory: "CLAUDE_ABORTED",
  }),
  UNKNOWN_TERMINAL: Object.freeze({
    kind: "claude_unknown_terminal",
    terminalCategory: "CLAUDE_UNKNOWN_TERMINAL",
  }),
});

// Exact allowlist observed in Claude Code 2.1.260. Unknown values and
// conflicting subtype/reason pairs fail closed instead of growing a hierarchy
// from provider prose.
const CLAUDE_SUBTYPE_CATEGORIES = new Map([
  ["error_during_execution", "API_ERROR"],
  ["error_max_turns", "MAX_TURNS"],
  ["error_max_budget_usd", "MAX_BUDGET"],
  ["error_max_structured_output_retries", "STRUCTURED_OUTPUT_RETRIES"],
]);

const CLAUDE_REASON_CATEGORIES = new Map([
  ["blocking_limit", "API_ERROR"],
  ["rapid_refill_breaker", "API_ERROR"],
  ["prompt_too_long", "API_ERROR"],
  ["image_error", "API_ERROR"],
  ["model_error", "API_ERROR"],
  ["api_error", "API_ERROR"],
  ["malformed_tool_use_exhausted", "API_ERROR"],
  ["tool_deferred_unavailable", "API_ERROR"],
  ["turn_setup_failed", "API_ERROR"],
  ["aborted_streaming", "ABORTED"],
  ["aborted_tools", "ABORTED"],
  ["stop_hook_prevented", "ABORTED"],
  ["hook_stopped", "ABORTED"],
  ["tool_deferred", "ABORTED"],
  ["background_requested", "ABORTED"],
  ["max_turns", "MAX_TURNS"],
  ["budget_exhausted", "MAX_BUDGET"],
  ["structured_output_retry_exhausted", "STRUCTURED_OUTPUT_RETRIES"],
]);

function terminalFailure(category) {
  return { ...CLAUDE_TERMINAL_FAILURES[category] };
}

function classifyClaudeTerminal(state) {
  const subtype = state.terminalSubtype;
  const reason = state.terminalReason;
  const isError = state.terminalIsError;
  if (typeof isError !== "boolean") {
    return terminalFailure("UNKNOWN_TERMINAL");
  }
  const reasonCategory = reason == null ? null : CLAUDE_REASON_CATEGORIES.get(reason);

  if (subtype === "success") {
    if ((reason == null || reason === "completed") && isError === false) {
      return null;
    }
    if ((reason == null || reasonCategory === "API_ERROR") && isError === true) {
      return terminalFailure("API_ERROR");
    }
    if (reasonCategory === "ABORTED" && isError === false) {
      return terminalFailure("ABORTED");
    }
    return terminalFailure("UNKNOWN_TERMINAL");
  }

  const subtypeCategory = CLAUDE_SUBTYPE_CATEGORIES.get(subtype);
  if (
    subtypeCategory &&
    isError === true &&
    (reason == null || reasonCategory === subtypeCategory)
  ) {
    return terminalFailure(subtypeCategory);
  }
  return terminalFailure("UNKNOWN_TERMINAL");
}

export function validateTurnCompletion(state, exitCode, options = {}) {
  if (exitCode !== 0) {
    const failure = state.receivedTerminalEvent ? classifyClaudeTerminal(state) : null;
    return { status: "failed", exitCode, ...(failure ? { failure } : {}) };
  }
  if (!state.receivedTerminalEvent) {
    return {
      status: "unknown",
      warning: "No terminal result event received despite exit code 0",
    };
  }
  const terminalFailureResult = classifyClaudeTerminal(state);
  if (terminalFailureResult) {
    return { status: "failed", failure: terminalFailureResult };
  }
  if (state.unresolvedParseErrors > 0) {
    const warning =
      `${state.unresolvedParseErrors} unrecovered parse error` +
      (state.unresolvedParseErrors === 1 ? "" : "s");
    return {
      status: options.allowTerminalWithParseErrors ? "completed" : "unknown",
      warning,
    };
  }
  if (state.unknownEvents.length > 0) {
    // Log but don't fail — protocol drift detection
  }
  return { status: "completed" };
}

// ---------------------------------------------------------------------------
// Sandbox Tool Sets — approximate Codex sandbox modes via allowedTools.
// Codex enforces sandbox at OS level (seatbelt/landlock); Claude Code lacks
// OS-level sandboxing, so we restrict the tool whitelist instead.
// ---------------------------------------------------------------------------

/**
 * MCP server name used for the bundled read-only git MCP server. Exposes tools as
 * `mcp__<SERVER_NAME>__<toolName>` (see scripts/lib/mcp-git.mjs for the catalog).
 */
export const REVIEW_MCP_SERVER_NAME = "gitReview";

export const REVIEW_MCP_TOOL_NAMES = [
  "diff",
  "log",
  "show",
  "blame",
  "status",
  "grep",
  "ls_files",
];

export const REVIEW_MCP_ALLOWED_TOOLS = REVIEW_MCP_TOOL_NAMES.map(
  (name) => `mcp__${REVIEW_MCP_SERVER_NAME}__${name}`
);

/** Stop-time review tools: file reads plus the bundled read-only git MCP, no Bash. */
export const SANDBOX_STOP_REVIEW_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  ...REVIEW_MCP_ALLOWED_TOOLS,
];

/**
 * Tools exposed to review/adversarial-review runs. Bash is intentionally absent —
 * the Claude CLI does not strictly enforce `Bash(<pattern>:*)` sub-patterns, so any
 * Bash entry would open the full Bash surface. Git operations are surfaced through
 * the bundled read-only git MCP server instead (`REVIEW_MCP_ALLOWED_TOOLS`).
 */
export const SANDBOX_REVIEW_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  "WebSearch",
  "WebFetch",
  ...REVIEW_MCP_ALLOWED_TOOLS,
];

// ---------------------------------------------------------------------------
// Sandbox Settings — OS-level isolation via Claude Code's sandbox feature.
// Written to a temp file and passed via --settings.
// ---------------------------------------------------------------------------

/**
 * Sandbox presets matching Codex sandbox modes.
 *
 * read-only:       no file writes outside the OS temp dir. Network is allowed so
 *                  that `WebFetch`, `WebSearch`, and the Claude CLI's API path keep
 *                  working; review runs expose no Bash built-in (`--tools` is
 *                  derived from the allowlist), so there is no shell surface to
 *                  exfiltrate or mutate state through.
 * workspace-write: Bash can write to cwd + OS temp dir only. Write tasks use
 *                  bypassPermissions, so Bash can still connect to any host.
 *                  All tools allowed (no allowedTools restriction).
 */
export const SANDBOX_SETTINGS = {
  "read-only": {
    sandbox: {
      enabled: true,
      // No Bash in the review allowlist, but keep this flag conservative so that
      // any sandbox-aware tool still has to opt in explicitly.
      autoAllowBashIfSandboxed: false,
      filesystem: {
        allowWrite: [SANDBOX_TEMP_DIR],
      },
    },
  },
  "workspace-write": {
    sandbox: {
      enabled: true,
      // Write tasks run without permission prompts, so the sandbox must not be optional.
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [".", SANDBOX_TEMP_DIR],
      },
      network: {
        allowedDomains: [],
      },
    },
  },
};

function peerIsolationUnavailable(message) {
  return Object.assign(new Error(`PEER_ISOLATION_UNAVAILABLE: ${message}`), {
    code: "PEER_ISOLATION_UNAVAILABLE",
  });
}

function canonicalPathWithMissingTail(value) {
  let current = path.resolve(value);
  const tail = [];
  while (true) {
    try {
      return path.join(fs.realpathSync.native(current), ...tail);
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

function pathContains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** @visibleForTesting */
export function buildPeerSandboxSettings(workspaceRoot, options = {}) {
  if ((options.platform ?? process.platform) === "win32") {
    throw peerIsolationUnavailable("Native Windows cannot provide the required filesystem sandbox.");
  }
  if (!workspaceRoot) {
    throw peerIsolationUnavailable("A canonical workspace is required.");
  }

  try {
    const env = options.env ?? process.env;
    const homeDir = options.homeDir ?? os.homedir();
    const workspace = canonicalPathWithMissingTail(workspaceRoot);
    const codexHome = canonicalPathWithMissingTail(
      env.CODEX_HOME || resolveCodexHome()
    );
    const claudeProjects = canonicalPathWithMissingTail(
      path.join(homeDir, ".claude", "projects")
    );
    for (const protectedPath of [codexHome, claudeProjects]) {
      if (pathContains(workspace, protectedPath) || pathContains(protectedPath, workspace)) {
        throw peerIsolationUnavailable("The workspace overlaps protected agent state.");
      }
    }

    const allowedWorkspace = normalizePathSlashes(workspace);
    const protectedReads = [codexHome, claudeProjects].map(normalizePathSlashes);
    return {
      disableAllHooks: true,
      permissions: {
        deny: protectedReads.map((protectedPath) => `Read(${protectedPath}/**)`),
      },
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: false,
        allowUnsandboxedCommands: false,
        filesystem: {
          allowRead: [allowedWorkspace],
          denyRead: protectedReads,
          allowWrite: [SANDBOX_TEMP_DIR],
        },
      },
    };
  } catch (error) {
    if (error?.code === "PEER_ISOLATION_UNAVAILABLE") throw error;
    throw peerIsolationUnavailable("Canonical isolation paths could not be resolved.");
  }
}

/**
 * Write sandbox settings to a temp file. Returns the file path.
 * Caller is responsible for cleanup via cleanupSandboxSettings().
 */
export function createSandboxSettings(mode, options = {}) {
  const settings = mode === "peer-read-only"
    ? buildPeerSandboxSettings(options.workspaceRoot, options)
    : SANDBOX_SETTINGS[mode];
  if (!settings) return null;

  const sandboxDir = path.join(resolvePluginRuntimeRoot(), "sandbox");
  fs.mkdirSync(sandboxDir, { recursive: true, mode: 0o700 });
  const tmpFile = path.join(
    sandboxDir,
    `cc-sandbox-${process.pid}-${Date.now().toString(36)}-${randomBytes(6).toString("hex")}.json`
  );
  fs.writeFileSync(tmpFile, JSON.stringify(settings), {
    encoding: "utf8",
    mode: 0o600,
  });
  return tmpFile;
}

export function cleanupSandboxSettings(filePath) {
  if (filePath) {
    try { fs.unlinkSync(filePath); } catch {}
  }
}

// ---------------------------------------------------------------------------
// Review MCP config
// ---------------------------------------------------------------------------

/**
 * Resolve the absolute path of the bundled claude-companion.mjs script so the
 * `mcp-git` subcommand can be invoked from any cwd. Uses `fileURLToPath` so the
 * resolution works on Windows where `new URL(...).pathname` is not a usable
 * filesystem path.
 */
function resolveCompanionScriptPath() {
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "claude-companion.mjs"
  );
}

/**
 * Write an `--mcp-config` JSON file that registers the bundled read-only git
 * MCP server. The server's CC_GIT_ROOT env var is set to `gitRoot` so that its
 * tool handlers operate strictly inside the review worktree.
 */
export function createReviewMcpConfig(gitRoot, options = {}) {
  if (!gitRoot || typeof gitRoot !== "string") {
    throw new Error("createReviewMcpConfig: gitRoot is required");
  }
  const companionScript = resolveCompanionScriptPath();
  const config = {
    mcpServers: {
      [REVIEW_MCP_SERVER_NAME]: {
        command: process.execPath,
        args: [companionScript, "mcp-git"],
        env: {
          CC_GIT_ROOT: gitRoot,
        },
      },
      ...(options.extraMcpServers ?? {}),
    },
  };

  const dir = path.join(resolvePluginRuntimeRoot(), "mcp");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpFile = path.join(
    dir,
    `cc-mcp-${process.pid}-${Date.now().toString(36)}-${randomBytes(6).toString("hex")}.json`
  );
  fs.writeFileSync(tmpFile, JSON.stringify(config), {
    encoding: "utf8",
    mode: 0o600,
  });
  return tmpFile;
}

export function createStrictMcpConfig(mcpServers = {}) {
  const dir = path.join(resolvePluginRuntimeRoot(), "mcp");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpFile = path.join(
    dir,
    `cc-mcp-${process.pid}-${Date.now().toString(36)}-${randomBytes(6).toString("hex")}.json`
  );
  fs.writeFileSync(tmpFile, JSON.stringify({ mcpServers }), {
    encoding: "utf8",
    mode: 0o600,
  });
  return tmpFile;
}

export function cleanupReviewMcpConfig(filePath) {
  if (filePath) {
    try { fs.unlinkSync(filePath); } catch {}
  }
}

// ---------------------------------------------------------------------------
// Stale tmp sweepers — reclaim files left behind by SIGKILL/crashes.
// ---------------------------------------------------------------------------

function pruneStaleTempFiles(subdir, options = {}) {
  const prefix = options.prefix;
  const maxAgeMs = options.maxAgeMs ?? 6 * 60 * 60 * 1000;
  const dir = path.join(resolvePluginRuntimeRoot(), subdir);
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (prefix && !entry.name.startsWith(prefix)) continue;
    const full = path.join(dir, entry.name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (now - stat.mtimeMs < maxAgeMs) continue;
    try {
      fs.unlinkSync(full);
    } catch {
      // Best effort: leave on disk rather than crash callers.
    }
  }
}

/**
 * Sweep sandbox-settings JSON files left behind by crashes. Call this at the
 * start of any flow that creates sandbox settings so they do not accumulate.
 */
export function pruneStaleSandboxSettings(options = {}) {
  pruneStaleTempFiles("sandbox", { prefix: "cc-sandbox-", ...options });
}

/**
 * Sweep review MCP config JSON files left behind by crashes. The same SIGKILL
 * window that strands a worktree can strand the MCP config; clean both.
 */
export function pruneStaleReviewMcpConfigs(options = {}) {
  pruneStaleTempFiles("mcp", { prefix: "cc-mcp-", ...options });
}

// ---------------------------------------------------------------------------
// Model & Effort Mapping
// ---------------------------------------------------------------------------

export const MODEL_ALIASES = new Map([
  // Identity values are intentional: Claude Code owns floating alias resolution.
  ["opus", "opus"],
  ["sonnet", "sonnet"],
  ["haiku", "haiku"],
  ["fable", "fable"],
]);

export const EFFORT_ALIASES = {
  none: "low",
  minimal: "low",
};

export const VALID_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

export const DEFAULT_MODEL = "opus";

export const DEFAULT_EFFORT_BY_MODEL = new Map([
  ["opus", "xhigh"],
  ["claude-opus-4-8", "xhigh"],
  ["claude-opus-5", "xhigh"],
  ["sonnet", "high"],
  ["claude-sonnet-5", "high"],
]);

export function resolveDefaultModel(model) {
  if (model == null || String(model).trim() === "") {
    return DEFAULT_MODEL;
  }
  return model;
}

export function resolveDefaultEffort(model, effort) {
  if (effort != null && String(effort).trim() !== "") {
    return effort;
  }
  const key = String(model)
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]+\]$/u, "");
  return DEFAULT_EFFORT_BY_MODEL.get(key);
}

export function resolveModel(model) {
  if (!model) return undefined;
  const normalized = String(model).trim();
  if (!normalized) return undefined;
  return MODEL_ALIASES.get(normalized.toLowerCase()) ?? normalized;
}

export function resolveEffort(effort) {
  if (!effort) return undefined;
  const normalized = String(effort).trim().toLowerCase();
  if (!normalized) return undefined;
  const resolved = EFFORT_ALIASES[normalized] ?? normalized;
  if (VALID_EFFORTS.has(resolved)) {
    return resolved;
  }
  throw new Error(
    `Unsupported effort "${effort}". Use one of: ${[...VALID_EFFORTS].join(", ")}.`
  );
}

// ---------------------------------------------------------------------------
// Core Execution
// ---------------------------------------------------------------------------

/**
 * Build CLI argument array for `claude -p`.
 */
/** @visibleForTesting */
export function buildArgs(prompt, options = {}) {
  const args = ["-p"];
  // No --bare: it breaks OAuth auth. Peer callers explicitly select builtins.

  if (options.outputFormat === "stream-json") {
    args.push(
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages"
    );
  } else {
    args.push("--output-format", options.outputFormat ?? "json");
  }

  if (options.noSessionPersistence) {
    args.push("--no-session-persistence");
  }
  const model = resolveModel(options.model);
  if (model) {
    args.push("--model", model);
  }
  const fallbackModel = resolveModel(options.fallbackModel);
  if (fallbackModel) {
    args.push("--fallback-model", fallbackModel);
  }
  const effort = resolveEffort(options.effort);
  if (effort) {
    args.push("--effort", effort);
  }
  const advisor = normalizeAdvisorPolicy(options.advisor);
  if (isExplicitAdvisor(advisor)) {
    args.push("--advisor", advisor);
  }
  if (options.sessionId) {
    args.push("--session-id", options.sessionId);
  }
  if (options.resumeSessionId) {
    args.push("--resume", options.resumeSessionId);
  }
  if (options.forkSession) {
    args.push("--fork-session");
  }
  if (options.tools) {
    args.push("--tools", options.tools.join(","));
  }
  if (options.allowedTools) {
    for (const tool of options.allowedTools) {
      args.push("--allowedTools", tool);
    }
  }
  for (const tool of options.disallowedTools ?? []) {
    args.push("--disallowedTools", tool);
  }
  if (options.maxTurns) {
    args.push("--max-turns", String(options.maxTurns));
  }
  if (options.jsonSchema) {
    args.push("--json-schema", JSON.stringify(options.jsonSchema));
  }
  if (options.systemPrompt) {
    args.push("--system-prompt", options.systemPrompt);
  }
  if (options.permissionMode) {
    args.push("--permission-mode", options.permissionMode);
  }
  if (options.settingSources) {
    args.push("--setting-sources", options.settingSources.join(","));
  }
  if (options.settingsFile) {
    args.push("--settings", options.settingsFile);
  }
  if (options.mcpConfigFile) {
    args.push("--mcp-config", options.mcpConfigFile);
  }
  if (options.strictMcpConfig) {
    args.push("--strict-mcp-config");
  }

  return args;
}

/**
 * Execute a Claude Code turn with streaming progress.
 * Returns { status, sessionId, finalMessage, structuredOutput, receivedTerminalEvent, terminalSubtype, terminalReason, terminalIsError, toolUses, touchedFiles, advisor, stderr, pid, pidIdentity }
 */
export async function runClaudeTurn(cwd, prompt, options = {}) {
  const args = buildArgs(prompt, {
    outputFormat: "stream-json",
    ...options,
  });
  const requestedModel = resolveModel(options.model) ?? null;
  const requestedEffort = resolveEffort(options.effort) ?? null;
  assertAdvisorSupport(cwd, options.advisor);
  const command = resolveClaudeCommand();
  if (command.error) {
    return {
      status: "failed",
      exitCode: -1,
      sessionId: null,
      finalMessage: "",
      structuredOutput: null,
      receivedTerminalEvent: false,
      terminalSubtype: null,
      terminalReason: null,
      terminalIsError: null,
      toolUses: [],
      touchedFiles: [],
      requestedModel,
      requestedEffort,
      finalModel: null,
      contextWindow: null,
      modelEvents: [],
      parseErrors: [],
      unresolvedParseErrors: 0,
      streamDiagnostics: [],
      advisor: summarizeAdvisorTelemetry(null, options.advisor),
      failure: classifyClaudeFailure({
        stderr: command.error,
        exitCode: -1,
        receivedTerminalEvent: false,
      }),
      stderr: command.error,
      pid: null,
      pidIdentity: null,
    };
  }
  const executableArgs = [...command.prefixArgs, ...args];

  return new Promise((resolve, reject) => {
    const proc = spawn(command.executable, executableArgs, {
      cwd,
      detached: true, // new process group for safe cancellation
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        // Stream subagent (Task) text/thinking so long turns show liveness.
        // Env var, not the --forward-subagent-text flag: older claude builds
        // ignore unknown env vars but reject unknown CLI flags.
        CLAUDE_CODE_FORWARD_SUBAGENT_TEXT: "1",
        // Child only. Other policies never touch an inherited disable.
        ...(normalizeAdvisorPolicy(options.advisor) === "off" ? { [ADVISOR_DISABLE_ENV]: "1" } : {}),
      },
    });

    let stdinError = null;
    proc.stdin.on("error", (error) => {
      stdinError = error;
    });
    try {
      proc.stdin.end(String(prompt ?? ""), "utf8");
    } catch (error) {
      stdinError = error;
      proc.stdin.destroy();
    }

    let pidIdentity = null;
    try {
      pidIdentity = getSpawnedProcessIdentity(proc.pid);
    } catch {
      // Best-effort — may fail on some platforms
    }

    const parser = new StreamParser();
    let spawnCallbackError = null;
    let forceKillTimer = null;
    let stderr = "";

    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk) => {
      stderr = appendTextTail(stderr, chunk, MAX_STDERR_BYTES);
    });

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      // After onSpawn failed, the turn only stops the child: drain stdout, but parse and report nothing.
      if (spawnCallbackError) return;
      const events = parser.feed(chunk);
      for (const evt of events) {
        if (options.onProgress) {
          options.onProgress(evt);
        }
      }
    });

    proc.on("close", (code) => {
      if (spawnCallbackError) {
        clearTimeout(forceKillTimer);
        stopSpawnedGroup(proc.pid).finally(() => reject(spawnCallbackError));
        return;
      }
      // Flush remaining buffer
      const remaining = parser.flush();
      for (const evt of remaining) {
        if (options.onProgress) options.onProgress(evt);
      }

      if (stdinError) {
        stderr = appendTextTail(
          stderr,
          `\nFailed to write Claude prompt to stdin: ${stdinError.message}`,
          MAX_STDERR_BYTES
        );
      }
      let validation = validateTurnCompletion(parser.state, code ?? 1, {
        allowTerminalWithParseErrors: Boolean(
          options.allowTerminalWithParseErrors
        ),
      });
      if (stdinError && validation.status !== "failed") {
        validation = {
          status: "failed",
          warning: "Claude prompt delivery through stdin failed.",
        };
      }
      const modelEvents = [...parser.state.modelEvents];
      const finalModel = parser.state.finalModel;
      const contextWindow = parser.state.contextWindow;
      const detectedFailure = classifyClaudeFailure({
        finalMessage: parser.state.finalMessage,
        finalMessageHasLimitSignal: parser.state.hasTerminalLimitSignal,
        finalMessageHasAuthSignal: parser.state.hasTerminalAuthSignal,
        // Only an API-error terminal's own result text can prove a refusal.
        terminalErrorText:
          parser.state.terminalIsError === true &&
          validation.failure?.terminalCategory === "CLAUDE_API_ERROR"
            ? parser.state.terminalResultText
            : "",
        stderr,
        exitCode: code ?? 1,
        receivedTerminalEvent: parser.state.receivedTerminalEvent,
      });
      if (detectedFailure && validation.status !== "failed") {
        validation = { status: "failed" };
      }
      let failure = validation.failure &&
        !parser.state.hasTerminalLimitSignal &&
        !parser.state.hasTerminalAuthSignal
        ? validation.failure
        : detectedFailure ?? validation.failure ?? null;
      // A proven refusal is more specific than the generic terminal API error;
      // keep the terminal category so job metadata stays complete.
      if (["claude_subscription_refused", "claude_auth"].includes(detectedFailure?.kind) && validation.failure) {
        failure = { ...validation.failure, ...detectedFailure };
      }
      if (
        requestedModel &&
        finalModel &&
        !areModelIdsEquivalent(finalModel, requestedModel) &&
        !modelEvents.some(
          (event) =>
            areModelIdsEquivalent(event.fromModel, requestedModel) &&
            areModelIdsEquivalent(event.toModel, finalModel)
        )
      ) {
        modelEvents.push({
          fromModel: requestedModel,
          toModel: finalModel,
          reason: "Claude reported a different terminal model.",
          source: "terminal_result",
          timestamp: new Date().toISOString(),
        });
      }
      resolve({
        status: validation.status,
        warning: validation.warning,
        exitCode: code,
        sessionId: parser.state.sessionId,
        finalMessage: parser.state.finalMessage,
        terminalResultText: parser.state.terminalResultText,
        lastMessageText: parser.state.lastMessageText,
        structuredOutput: parser.state.structuredOutput,
        receivedTerminalEvent: parser.state.receivedTerminalEvent,
        terminalSubtype: parser.state.terminalSubtype,
        terminalReason: parser.state.terminalReason,
        terminalIsError: parser.state.terminalIsError,
        toolUses: parser.state.toolUses,
        toolResults: parser.state.toolResults,
        touchedFiles: parser.state.touchedFiles,
        requestedModel,
        requestedEffort,
        finalModel,
        contextWindow,
        modelEvents,
        parseErrors: [...parser.state.parseErrors],
        unresolvedParseErrors: parser.state.unresolvedParseErrors,
        streamDiagnostics: [...parser.state.streamDiagnostics],
        advisor: summarizeAdvisorTelemetry(parser.state.advisor, options.advisor),
        failure,
        stderr,
        pid: proc.pid,
        pidIdentity,
      });
    });

    proc.on("error", (err) => {
      if (spawnCallbackError) {
        clearTimeout(forceKillTimer);
        reject(spawnCallbackError);
        return;
      }
      resolve({
        status: "failed",
        exitCode: -1,
        sessionId: null,
        finalMessage: "",
        structuredOutput: null,
        receivedTerminalEvent: false,
        terminalSubtype: null,
        terminalReason: null,
        terminalIsError: null,
        toolUses: [],
        touchedFiles: [],
        requestedModel,
        requestedEffort,
        finalModel: null,
        contextWindow: null,
        modelEvents: [],
        parseErrors: [],
        unresolvedParseErrors: 0,
        streamDiagnostics: [],
        advisor: summarizeAdvisorTelemetry(null, options.advisor),
        failure: classifyClaudeFailure({
          stderr: err.message,
          exitCode: -1,
          receivedTerminalEvent: false,
        }),
        stderr: err.message,
        pid: proc.pid,
        pidIdentity,
      });
    });

    // Notify caller of child PID at spawn time (before execution completes).
    // Listeners exist first: if the callback throws, the turn rejects only on
    // close, after the child is stopped and reaped.
    if (options.onSpawn) {
      try {
        options.onSpawn({ pid: proc.pid, pidIdentity });
      } catch (error) {
        spawnCallbackError = error;
        try { terminateProcessTree(proc.pid); } catch {}
        forceKillTimer = setTimeout(() => {
          try { process.kill(-proc.pid, "SIGKILL"); } catch {}
        }, 5000);
      }
    }

    // Unref only for background workers — foreground callers need the process to keep Node alive
    if (options.background) {
      proc.unref();
    }
  });
}

/**
 * Execute a review or a read-only task (no session persistence unless requested).
 *
 * The default allowlist is `SANDBOX_REVIEW_TOOLS` (Read/Glob/Grep/Web + the git
 * MCP tool surface). Callers can override it via `options.allowedTools`. Bash
 * is intentionally excluded by default.
 *
 * `--allowedTools` only pre-approves tools; every built-in stays exposed and the
 * user's own permission rules can still approve it (e.g. `Bash(git diff:*)`).
 * Unless `options.tools` is given, the exposed built-ins are therefore derived
 * from the allowlist (MCP entries excluded, `Bash(...)` -> `Bash`).
 *
 * Every review loads only user (plus managed) settings, so project hooks, env,
 * allow rules, MCP servers and instruction files never load. Project deny/ask
 * rules from `cwd` and `options.originalCwd` (the user's checkout when `cwd`
 * is a review worktree) are re-applied through `--disallowedTools`. Throws
 * before launching Claude when the CLI is too old or a rule cannot be kept.
 */
export async function runClaudeReview(cwd, prompt, options = {}) {
  assertProtectedReviewSupport(cwd);
  const projectRestrictions = collectProjectReviewRestrictions(cwd, options.originalCwd ?? cwd);
  const allowedTools = options.allowedTools ?? SANDBOX_REVIEW_TOOLS;
  const tools = options.tools ?? [...new Set(
    allowedTools
      .filter((tool) => !tool.startsWith("mcp__"))
      .map((tool) => tool.replace(/\(.*$/s, ""))
  )];
  // Use streaming mode (same as runClaudeTurn) for progress reporting
  const result = await runClaudeTurn(cwd, prompt, {
    noSessionPersistence: true,
    allowTerminalWithParseErrors: true,
    ...options,
    allowedTools,
    tools,
    settingSources: ["user"],
    disallowedTools: [...new Set([...(options.disallowedTools ?? []), ...projectRestrictions])],
  });

  return {
    status: result.status,
    exitCode: result.exitCode,
    warning: result.warning,
    result: result.finalMessage,
    terminalResultText: result.terminalResultText,
    lastMessageText: result.lastMessageText,
    structuredOutput: result.structuredOutput ?? null,
    receivedTerminalEvent: result.receivedTerminalEvent,
    sessionId: result.sessionId,
    requestedModel: result.requestedModel,
    requestedEffort: result.requestedEffort,
    finalModel: result.finalModel,
    contextWindow: result.contextWindow,
    modelEvents: result.modelEvents,
    parseErrors: result.parseErrors,
    unresolvedParseErrors: result.unresolvedParseErrors,
    streamDiagnostics: result.streamDiagnostics,
    advisor: result.advisor,
    terminalSubtype: result.terminalSubtype,
    terminalReason: result.terminalReason,
    terminalIsError: result.terminalIsError,
    failure: result.failure,
    stderr: result.stderr,
    pid: result.pid,
    pidIdentity: result.pidIdentity,
  };
}

/**
 * Execute an adversarial review with JSON schema output.
 */
export async function runClaudeAdversarialReview(
  cwd,
  prompt,
  schema,
  options = {}
) {
  return runClaudeReview(cwd, prompt, {
    jsonSchema: schema,
    ...options,
  });
}

// ---------------------------------------------------------------------------
// Cancellation — process-group based, identity-verified
// ---------------------------------------------------------------------------

/**
 * Cancel a running Claude Code process.
 * Uses process group kill with PID identity verification.
 */
export async function cancelClaudeProcess(pid, pidIdentity, options = {}) {
  const platform = options.platform ?? process.platform;

  if (platform === "win32") {
    try {
      const terminate =
        options.terminateProcessTreeIfIdentityMatchesImpl ??
        terminateProcessTreeIfIdentityMatches;
      const result = terminate(pid, pidIdentity, { platform });
      if (result.delivered) {
        return { cancelled: true };
      }
      if (result.reason === "process-missing") {
        return { cancelled: true, note: "Process already exited" };
      }
      if (result.reason === "identity-mismatch") {
        return {
          cancelled: true,
          note: "Process already exited (PID recycled)",
        };
      }
      return {
        cancelled: false,
        note: "Refused to terminate process tree without a matching PID identity",
      };
    } catch (error) {
      return {
        cancelled: false,
        note: `Failed to terminate process tree: ${error.message}`,
      };
    }
  }

  if (!pidIdentity) {
    return {
      cancelled: false,
      note: "Refused to terminate process group without a matching PID identity",
    };
  }

  const getIdentity = options.getProcessIdentityImpl ?? getProcessIdentity;
  const isAlive = options.isProcessAliveImpl ?? isProcessAlive;
  const isGroupAlive =
    options.isProcessGroupAliveImpl ?? isProcessGroupAlive;

  // Verify PID identity to prevent killing recycled PIDs
  let actualIdentity;
  try {
    actualIdentity = getIdentity(pid, { expectedIdentity: pidIdentity });
  } catch (error) {
    if (isAlive(pid) || isGroupAlive(pid)) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        cancelled: false,
        note: `Unable to verify process identity: ${detail}`,
      };
    }
    return { cancelled: true, note: "Process already exited" };
  }
  if (actualIdentity !== pidIdentity) {
    if (isAmbiguousLegacyIdentity(pidIdentity, actualIdentity, platform) && isAlive(pid)) {
      return { cancelled: false, note: "Unable to verify legacy process identity after a possible exec" };
    }
    return {
      cancelled: true,
      note: "Process already exited (PID recycled)",
    };
  }

  const kill = options.killImpl ?? process.kill.bind(process);
  const wait = options.waitForProcessGroupImpl ?? waitForProcessGroup;

  // SIGTERM to entire process group
  try {
    kill(-pid, "SIGTERM");
  } catch (error) {
    return error?.code === "ESRCH"
      ? { cancelled: true, note: "Process not found" }
      : { cancelled: false, note: `Failed to send SIGTERM: ${error.message}` };
  }

  // Wait for process group to die
  const dead = await wait(pid, 5000);
  if (dead) {
    return { cancelled: true };
  }

  // The leader can exit while children remain in the original process group.
  if (!isGroupAlive(pid)) {
    return {
      cancelled: true,
      note: "Process exited during SIGTERM wait",
    };
  }
  if (isAlive(pid)) {
    try {
      const currentIdentity = getIdentity(pid, { expectedIdentity: pidIdentity });
      if (currentIdentity !== pidIdentity) {
        if (isAmbiguousLegacyIdentity(pidIdentity, currentIdentity, platform)) {
          return { cancelled: false, note: "Unable to re-verify legacy process identity before SIGKILL" };
        }
        return {
          cancelled: true,
          note: "Process exited during SIGTERM wait (PID recycled)",
        };
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        cancelled: false,
        note: `Unable to re-verify process identity before SIGKILL: ${detail}`,
      };
    }
  }

  try {
    kill(-pid, "SIGKILL");
  } catch {}

  const killedDead = await wait(pid, 3000);
  if (killedDead) {
    return { cancelled: true };
  }

  return {
    cancelled: false,
    note: `Process group ${pid} still alive after SIGKILL`,
  };
}

/**
 * After the leader of an owned child group exits, stop descendants that
 * ignored SIGTERM: wait 5 s, then SIGKILL and wait 3 s, as cancelClaudeProcess
 * does. The group id stays reserved while any member lives, so the signal
 * cannot reach a recycled process. Windows already ran `taskkill /T /F`.
 */
async function stopSpawnedGroup(pgid) {
  if (process.platform === "win32" || !Number.isInteger(pgid) || !isProcessGroupAlive(pgid)) return;
  if (await waitForProcessGroup(pgid, 5000)) return;
  try { process.kill(-pgid, "SIGKILL"); } catch {}
  await waitForProcessGroup(pgid, 3000);
}

async function waitForProcessGroup(pgid, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isProcessGroupAlive(pgid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !isProcessGroupAlive(pgid);
}
