# Changelog

## Unreleased

### Changed

- Make rescue tasks read-only by default. The rescue skill adds `--write` only when the request explicitly asks for edits, and a resumed task does not keep write access. A read-only task now has the protection of a review: no shell, no subagents, no project settings, and only the bundled git MCP. It keeps the project `deny` and `ask` rules, also from the directory where the task starts.
- Require Claude Code 2.1.321 or later for all rescue tasks. An older version is refused with `CLAUDE_REVIEW_UNSUPPORTED` for a read-only task and `CLAUDE_WRITE_UNSUPPORTED` for a write task.
- Stop a write task when the OS sandbox is unavailable. Before, the task ran without the sandbox.
- Do not approve hooks in setup. Setup reports each enabled hook that is untrusted or modified, and only a person can approve it in `/hooks`. Setup ignores the trust status of hooks that the user disabled.

### Fixed

- Accept a Stop review verdict only when the final result starts with `ALLOW:`. A line that starts with `BLOCK:`, also after Markdown markers, blocks the stop when it is in the final result or in the last streamed message. Before, a quoted `ALLOW:` could end the review.
- Stop a write task with `PROJECT_SETTINGS_UNSUPPORTED` when a project settings file is not valid JSON or has a malformed permission rule. Claude Code skips such a file or rule in a non-interactive run. An empty file counts as no settings. The plugin does not detect other mistakes, such as a misspelled tool name or a value of the wrong type, and a write task can then run without that rule.
- Name the directory and the rule when a relative `Read` or `Edit` rule cannot be kept because the directory name contains glob characters, for example `app/[slug]`.

## v1.9.0

### Added

- Add a bounded trusted `PostToolUse` dispatcher for fenced automatic research continuation on an existing shared native Codex server, with `--manual-continue` opt-out and explicit unavailable/manual recovery. Store checkpoint/final delivery separately from parent consumption. Preserve legacy/design behavior, current collaboration mode, permissions, ownership and epoch fences. Keep workers inside their sandbox and deliver only stored workflow events after native ancestry checks. Persist native interruption fences and preserve unrelated queued user input. Require separate trust for the new `PostToolUse` and `Interrupt` hooks. Use native WebSocket transport without a separate Codex server or automatic resume.

- Add research search selection with `--search-provider all|native|brave|firecrawl`. The default uses all available selected providers for each participant. Freeze separate Codex and Claude search routes, require result receipts, and retain partial provider failures as gaps. Page reads do not count as native search. Preserve legacy workflow acceptance rules.
- Accept the exact Firecrawl search tool after a read-only schema check. Reject action-bearing schemas and destructive declarations. Do not grant crawl, agent, or script tools.
- Show the optional native Claude login expiry in setup output without storing account fields.

### Fixed

- Classify the observed expired OAuth session terminal error as an authentication failure, including native generic API-error results. Preserve the native terminal category.
- Give Codex research workers one complete memo structure with linked search call and result receipts. Use local correlation labels when the host does not expose native call IDs. Keep worker-reported provenance explicit and reject missing results.
- Require Claude Code 2.1.321 or later for protected reviews after upstream fixes to permissions, sandbox checks, excluded settings sources, and MCP OAuth redirects. Validate the new boolean `permissions.denyInsteadOfPrompting` setting while preserving the plugin's `dontAsk` review policy.

## v1.8.1

- Give ordinary current-session marker writes a two-second lock deadline instead of failing after three collisions. Preserve live-owner checks and conditional writes. Hook callers with explicit deadlines retain their retry limit and deadline. The default deadline also bounds lock identity probes and reports `ELOCKTIMEOUT` on expiry instead of `ELOCKBUSY`.
- Wait for detached advisor task and review workers to finish before test fixture cleanup. Preserve the advisor assertions and use bounded cleanup retries for transient filesystem errors.
- Correct the Darwin integration fixture to wait for a positive child PID before it releases the parent identity lookup. A running worker with a null child PID is not a published child. Runtime behavior is unchanged.
- Publish the advisor and reliability changes from v1.8.0. The v1.8.0 tag remains for provenance, but its Release was not published.


## v1.8.0

### Added

- Add an explicit native advisor policy: `--advisor inherit|off|<alias-or-id>` for `task`/rescue, `review`, `adversarial-review`, `peer-create` (design and research), and `setup --stop-review-advisor` with workspace `stopReviewAdvisor`. Omission means `inherit`: the plugin adds no flag and no environment change, and a `CLAUDE_CODE_DISABLE_ADVISOR_TOOL` value from the caller stays in effect. `off` sets `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` in the Claude Code child environment only. An alias or model ID is passed as native `--advisor` and needs a verified stable CLI 2.1.293 or later (the hidden flag is not read from `--help`). An invalid value, an older CLI, or an unverifiable version is refused before any model turn (`CLAUDE_ADVISOR_INVALID`, `CLAUDE_ADVISOR_UNSUPPORTED`), without a retry, without removing the flag, and with the job reservation released. Task and review requests store a non-default policy (inherit is stored as no policy) and detached workers forward it. `--resume` without the flag keeps the policy of the originating task, selected by owner and Claude session; `--advisor inherit` resets it; a fresh task starts at `inherit`. Peer workflows freeze the policy as the `claude-advisor` manifest entry for memo, critique, and retry, and `--continue` and `--retry` reject `--advisor`. A Stop review with an unsupported or invalid `stopReviewAdvisor` blocks with `blocked_protection_refused`, `claudeInvoked: false`, and an operator handoff. Records, workflows, and configuration written before this change have no policy and mean `inherit`. `setup --check` rejects `--stop-review-advisor` before any side effect. Non-string stored values (task history, Stop configuration, peer manifest) are refused as `CLAUDE_ADVISOR_INVALID`; a resume bound to a workflow selects its originating policy inside that workflow, so the policy survives an explicit owner rebind; `setup` reports an invalid stored value (`stopReviewAdvisor: "invalid"` with `stopReviewAdvisorProblem` and a repair step) and warns when a configured alias or model ID needs a newer CLI. The request is not evidence that an advisor ran.
- Add bounded native advisor telemetry as an `advisor` object: `{ requested, calls, countExact, observedModel, status, diagnostics }`. The object is in `runClaudeTurn` and `runClaudeReview` results, task payloads, and review payloads (`codex.advisor`). It is also in `status`, `result`, peer memo and critique `model` metadata, and the Stop snapshot and history. `requested` is the plugin policy. The other fields are observations. The parser counts distinct `server_tool_use` blocks named `advisor` in full assistant records and in partial `content_block_start` events. It counts one call for the same ID in both forms, and it does not count `advisor_tool_result`. Forwarded subagent records do not count. A missing or malformed ID, or more than 256 IDs, sets `countExact: false` and `status: "incomplete"`, and `calls` is then a lower bound. Zero calls is `not_observed`, not proof that the advisor was disabled. `observedModel` stays `null`, because the native stream does not identify the advisor model. Ordinary `toolUses`, `touchedFiles`, `finalModel`, context-window attribution, and `modelFallbacks` stay primary-only. Rendered task and review output, `status` records, and the job status table show the advisor result in two cases only. The policy is not `inherit`, or the stream showed calls. This keeps default records inside the bounded read view. The peer model table shows it when the object is present. Records written before this change have no `advisor` object and stay readable without migration.

### Changed

- Report the Claude Code authentication check in separate states: authenticated, API key, confirmed logout, timeout, spawn failure, and other probe failure. `getClaudeAuthStatus` adds `state` to its result and keeps `loggedIn`. Only a confirmed logout (`loggedIn: false` in the native JSON, or a not-logged-in message from a failed command) tells the user to run `claude auth login`. A timeout or an unexplained failure says the login state is unknown and points to `claude auth status`. `setup`, `task`, `review`, `adversarial-review`, the Stop review gate, and peer turns use the same states; peer failures record `CLAUDE_AUTH`, `CLAUDE_AUTH_PROBE_TIMEOUT`, `CLAUDE_AUTH_PROBE_FAILED`, or `CLAUDE_UNAVAILABLE`.
- Report a proven organization subscription refusal as `claude_subscription_refused` (peer code `CLAUDE_SUBSCRIPTION_REFUSED`). The signal is the result text of an API-error terminal event, or the stderr of a command that failed before any terminal event. A successful answer that quotes the message stays a success, and a run that ends for another reason (for example max turns or budget) keeps its own category even when its text quotes the message. An unknown required CLI option is reported as `claude_cli_unsupported` (peer code `CLAUDE_CLI_UNSUPPORTED`) without a retry and with every protective flag unchanged.
- Make a refused protected Stop review explicit. The gate stays closed and persists `blocked_protection_refused` with `claudeInvoked: false` and the refusal code. The block text says that retrying the unchanged request cannot resolve the refusal and that the exact blocker goes to the user. A missing Claude Code CLI or an inconclusive login check keeps the existing allow-with-guidance path. The Stop snapshot sets `claudeInvoked: true` only after the Claude process has spawned, so an interrupted or pre-spawn-refused run never claims an invocation.
- Refuse to pin a relative project `Read` or `Edit` rule to a Windows drive, UNC, or backslash checkout path. No Windows runner qualified a conversion, so the review does not start (`PROJECT_SETTINGS_UNSUPPORTED`).
- Tell the forwarding skills and runtimes that a reserved job id belongs to one launch attempt and is spent after a failure, because the companion may already have released it. A retry asks `background-routing-context` for a new id, and the forwarder copies the task text byte for byte.

### Fixed

- Keep private stream payload out of parser diagnostics and progress. A stream line that is not valid JSON now adds `{ code: "INVALID_JSON", length }` to `parseErrors` (or `EVENT_HANDLING_FAILED` for a record that fails later). The entry keeps neither the raw line prefix nor the `JSON.parse` message, because both can contain advisor input, advice, or encrypted content. The unresolved parse error count does not change. Progress events no longer forward the raw native event as `data`. Earlier records keep their stored `parseErrors` entries.
- Supervise the Claude Code child when an `onSpawn` callback throws. `runClaudeTurn` now installs its stream listeners first. If the callback throws, it stops the child process group and sends `SIGKILL` after 5 seconds. It rejects with the original error only after the child closes. The Stop review gate treats its spawn-time diagnostic snapshot as best effort. If that write fails, the gate logs the error and continues the review. The final snapshot still records `claudeInvoked: true` and the review decision. A failed final write still ends the hook with an error.
- Close the descriptor in `exportReadPayload` when `fstat` fails after the exclusive open (#54). The output file stays because its identity was never read. Cleanup after a write failure still deletes only a path that matches the created file.
- Test-only (#57): make the stdio SIGTERM-escalation test wait for fixture readiness, then fire the probe's own timers in order. Production probe deadlines do not change (the default stays `options.timeoutMs ?? 5000`; 1000 ms is the test's explicit argument). The test keeps its SIGTERM-ignored and SIGKILL-reaped proofs and now stops the started probe and fixture when readiness fails.

## v1.7.12

### Changed

- Require an owning Codex session for new delegated work and owner-scoped reads. The owner resolves from `--owner-session-id`, then `CLAUDE_COMPANION_SESSION_ID`, then a valid `CODEX_THREAD_ID`, then the workspace `current-session.json` marker only while its `updatedAt` is less than 24 hours old; missing, malformed, or future timestamps reject the marker, and file mtime is never used. New `task`, `review`, `adversarial-review`, and `peer-create` runs, plus `background-routing-context`, fail with `SESSION_OWNER_REQUIRED` before contacting Claude Code, creating jobs, or reserving job ids, and an accepted `--job-id` reservation is still released. Standalone `task`/`review` callers outside a Codex session must pass `--owner-session-id` or set `CLAUDE_COMPANION_SESSION_ID`. Without an owner, plain `status` returns an empty, explained scope without listing or reaping jobs, and implicit `result`/`cancel` refuse; explicit ids, prefix matching, and `status --all` are unchanged. Implicit `cancel` with an owner now considers only that owner's jobs and workflows. `status`, `session-routing-context`, and `background-routing-context` JSON add `ownerSource` and `markerStatus` next to `ownerSessionId`.

### Fixed

- Record the SessionStart owner before pending cleanup can consume the hook budget. Keep the existing deadline and shared marker lock.

- Keep `status --all` available when the owner environment or marker contains an invalid session id. Request validation and the Claude Code loop guard retain precedence over missing-owner errors. Marker lock failures stop delegation and release an accepted reservation.

- Stop treating an old workspace marker as the current owner. Reads and same-owner delegation no longer renew the marker, and a prompt for another session still never overwrites it. `SessionEnd` now trusts only the hook's session id or `CLAUDE_COMPANION_SESSION_ID`, so a missing id leaves jobs, processes, and the marker untouched; the Stop review gate records `skipped_missing_owner_session` without listing jobs or invoking Claude. Marker writes, the conditional prompt refresh, and the owner-checked clear now share the existing state lock, so a delayed `SessionEnd` for one session cannot delete another session's marker. Raw marker readers, including the Claude Code host-origin loop guard, remain age-independent.

## v1.7.11

### Fixed

- Limit `mcp-diagnose` probes to the servers the request selects, matching peer workflow selection before any server starts. With `--user-mcp-tool` pins, only the servers those pins name are started or sent HTTP initialize and tool-list requests; with `--no-auto-tools` and no pins, no server is probed and the result reports no discovered servers, tools, or selection; without either flag, every configured server in scope is still probed as before. Unprobed servers remain listed as available with their config sources, and a pin naming an unconfigured server still reports `explicit_tool_missing` without starting anything. The `mcp-diagnose` skill and README now list the already-accepted `--no-auto-tools` argument, and they and the peer runtime guidance now describe the per-flag probe scope.

- Test-only: make the peer workflow E2E state scanner tolerate `*.json.lock` and `*.tmp.*` files, or nested directories, that companion processes remove between the directory listing and the following read, skipping only `ENOENT` from those two filesystem calls. Every other error, including `include` callback errors, still propagates; a missing mandatory state root still fails; and persistent lock, tmp, and normal files stay visible to the leak assertions. No runtime behavior changes.

## v1.7.10

### Fixed

- Stop state path and config reads from migrating or deleting plugin data. Resolving a workspace state path, reading config (including `setup --check`), or reading the session marker no longer moves or mtime-merges the legacy `plugins/data/claude-code` root into `plugins/data/cc`, deletes either root's files, or removes `armed-*` markers, and no longer creates `plugins/data` when no state exists. Reads use only the current `cc` state and return defaults when it is absent; legacy-only data stays untouched and is not imported. Explicit writes still create the current state directories, and identity-checked job reaping is unchanged.

## v1.7.9

### Changed

- Prepare for TypeScript 7 by replacing the mutation-range guard's TypeScript compiler API with Acorn 8.16.0 as an explicit devDependency; retain all 52 guarded function spans, including `export` wrapper boundaries.

- Upgrade the TypeScript devDependency to 7.0.2 (native compiler with per-platform optional packages) and add the JSDoc hints and the `matchJobReference` default-predicate arity that its stricter JavaScript checking requires; no runtime behavior changes. Keep the unused `tsconfig.json` and `tsconfig.tests.json` out of the Stryker sandbox, because TypeScript 7 no longer exports the config-parsing API that Stryker's tsconfig preprocessor calls; mutants, thresholds, and the standalone typechecks are unchanged.

- Upgrade the `@types/node` devDependency to 26.2.0 (with its required `undici-types` 8.3.0); no source changes were needed, and the Node >=18 runtime requirement is unchanged.

- Pin `actions/checkout` to v7.0.1 and `actions/setup-node` to v7.0.0 by commit SHA in all GitHub Actions workflows that use them; `actions/upload-artifact` stays at v7.0.1, and triggers, permissions, caching, and Node matrix are unchanged.

## v1.7.8

### Added

- Add an installed-plugin E2E test that runs real Codex with only its native session lifecycle hooks trusted, observes the running session's `current-session.json` marker, and verifies that native `SessionEnd` removes it after exit.

### Fixed

- Run the stop-time review gate with the bundled read-only Git MCP under a strict MCP config instead of `Bash(git ...)` rules. Review, adversarial-review, and Stop runs now pass `--tools` derived from their allowlist, so Bash and other unlisted built-ins are no longer exposed and inherited user permission rules cannot approve them; selected MCP tools and inherited model/effort are unchanged.

- Direct omitted large-diff context to Git MCP and file reads, with staged-only diff support so index changes remain reviewable without Bash.

- Limit long emitted stop-review `BLOCK` reasons (running-task note plus review or failure reason) to a 1500-Unicode-code-point prefix, appending `…` and the `stop-review-last.json` path when longer; the full reason, raw output, stderr, and note are persisted before the decision is emitted. Docs and hook wording now describe `Stop` as the end of a Codex turn, distinct from `SessionEnd`.

## v1.7.7

### Fixed

- Keep macOS process identities stable across launcher `exec` transitions. Refuse ambiguous legacy cancellation and preserve process handles for recovery.
- Keep progress from earlier assistant messages out of the final answer, while preserving truncated terminal text within the last message.

- Preserve structured Claude terminal failure categories when the CLI also exits nonzero, and surface empty thinking blocks as content-free phase progress.
- Keep the plugin's starter prompts within Codex's three-prompt limit.

### Changed

- Report the normalized `requestedEffort` in task, review, and peer model metadata; `null` denotes inherited effort and older records may omit it.
- Clarify rescue scope, follow-through, targeted edits, independent reads, and model qualification guidance for Opus 5.5 and Fable 5.1.

## v1.7.6

### Changed

- Bound session-start and prompt hooks at the manifest boundary and bound prompt-time Git discovery and stale-job identity probes inside the hook budget.
- Align collaboration skill instructions with `fork_turns: "none"`, parent-only `send_message` delivery, computed defaults when no question tool is available, and explicit Fable reasoning effort.

### Fixed

- Keep malformed or oversized lifecycle hook payloads fail-open and retain unread background results when parent delivery fails.

## v1.7.5

### Changed

- Bound ordinary JSON from `status`, `result`, `workflow-read`, `workflow-list`, and `peer-wait` to 8192 bytes with explicit omissions; compact ordinary JSON is an intentionally accepted compatibility change. Add `--output <new-path>` to export full authorized JSON exclusively as a mode-0600 file with a SHA-256 receipt, while summary views and failed exports leave their result notifications unread.
- Make worker and read recipes self-contained, require native web citations as `string[]` while accepting legacy input, and bound schema validation causes.

### Fixed

- Restrict peer builtins explicitly, disable ordinary Claude hooks for peer turns (managed administrator hooks remain governed by policy), and reject out-of-selection tool events before accepting memos or critiques; explain withheld linked job output when its workflow is unavailable or the Codex memo is unsealed.

- Arm signal cleanup before temporary resource creation, isolate direct stateful test entrypoints, split state and tracked-job mutation targets across eight full-mutation CI shards, and use Node 24 artifact handling.

## v1.7.4

### Added

- Freeze the audited annotationless MCP registry so only the reviewed public tool IDs are eligible (#26).

### Changed

- Classify structured Claude terminal failures at the boundary, keep trusted failures ahead of text heuristics, and retain actionable failure categories in rendered results (#32, #47, #48).
- Generate complete stdin-safe continuation and activation recipes and consume delayed or large piped input without `EAGAIN` (#41).
- Treat empty optional continuation feedback as no feedback (#42).
- Return bounded mutation receipts for peer workflow commands (#43).
- Preflight deterministic Claude attempts before dispatch to avoid junk jobs (#44).
- Document exact-ref qualification steps (#35).

### Fixed

- Isolate inherited Claude host markers in the regression environment (#33).
- Refresh dependency lock data to clear transitive audit findings (#40).

## v1.7.3

### Fixed

- Require peer memo and critique phases to return successful native structured output, rejecting JSON text fallbacks (#31).
- Handle subcommand `--help` and `-h` locally before dispatch without changing literal prompts after `--` (#29).

## v1.7.2

### Added

- Require strict mode-specific schemas for peer design, research, and critique output.
- Allow the exact audited Brave web-search and LLM-context IDs as frozen-manifest-bound Claude web evidence.

## v1.7.1

### Changed

- Qualify Fable 5.1 as `claude-fable-5-1` with a native 1M context window and Claude Code 2.1.257+ while keeping the floating `fable` alias and no hidden effort default.
- Preserve actionable peer validation details across retries (#21).
- Stop one-shot checkpoint workers before activation when a branch is terminally incomplete (#22).

### Fixed

- Classify the exact known `Client.listTools()` capability warning as a bounded stable diagnostic instead of an unresolved parse error (#18).
- Preserve an already-incomplete peer aggregate when its late sibling succeeds.
- Let authoritative runner results replace only status-reaper-owned unverifiable failures, including runner errors, without overwriting cancellation or unrelated terminal writers (#23).

## v1.7.0

### Added

- Add `$cc:design` and `$cc:research` durable peer workflows with independent Codex and Claude evidence, frozen checkpoints, explicit cross-session continuation, and failed-only retry.
- Discover read-only Claude MCP capabilities, freeze only selected public tool metadata/reasons, and launch Claude with a strict selected-server config and no Bash, write, or Agent tools.
- Add deterministic acceptance coverage for dual-branch checkpointing, Claude-first content isolation, sandbox failure, TERM races, evidence failure and retry, SessionEnd, aggregate cancellation, continuation, model fallback/tool telemetry, and zero workspace changes.

### Changed

- Resolve `$cc:status [id]`, `$cc:result [id]`, and `$cc:cancel [id]` across jobs and peer workflows. Default status shows one workflow aggregate and hides linked jobs; `--all` includes them.
- Render peer phase, independent branch/evidence state, requested/final models and fallbacks, selected secret-free tool reasons, checkpoint/final result, and exact next command.
- Emit unread-result notices once per aggregate workflow checkpoint, incomplete state, or final completion while suppressing workflow-linked job notices.
- Run initial and critique Claude turns as fresh non-persistent sessions inside the required fail-closed filesystem sandbox, with content-free progress until the trusted reveal transition.
- Transport single-use attempt leases only through stdin, persist digests instead of raw leases, and reserve work before dispatch without changing the public `$cc:design` or `$cc:research` syntax.

### Fixed

- Preserve aggregate `cancel_failed` whenever a linked process cannot be identity-verified instead of reporting successful workflow cancellation.
- Bound Claude-first sibling waiting to one absolute 30-minute deadline, reconcile retries against the current linked job, invalidate stale epochs and lost workers, preserve completed bytes, and keep `cancel_failed` terminal.

## v1.6.1

### Added

- Surface bounded Claude stream parse diagnostics while accepting a valid terminal result for read-only tasks and reviews; workspace-write tasks remain fail-closed on malformed output.
- Resolve explicit full job IDs across workspace and linked-worktree state roots without broadening prefix or no-argument lookup beyond the current workspace.

### Changed

- Route native hooks through a minimal stable launcher in Codex's marketplace-specific `$PLUGIN_DATA` namespace, recover only from validated sibling `cc` cache versions, and require the current Codex 0.151 `hooks` feature without rewriting the removed `plugin_hooks` flag.
- Prefer the live `CODEX_THREAD_ID` over stale workspace markers for job ownership and resume routing while blocking direct Claude-driven recursion even when no marker exists.

### Fixed

- Re-capture worker identity inside the worker, tag every status-reaper terminal transition, and allow a late real runner result to replace only reaper-owned failures.
- Cancel foreground Claude reviews on `SIGINT` or `SIGTERM` while preserving sandbox, MCP-config, and review-worktree cleanup; retain accurate text output when a cancel race finds an already-terminal job.

## v1.6.0

### Added

- Expose exact `lastProgressAt` and numeric `progressAgeMs` freshness telemetry for active jobs in JSON and Markdown status output without adding automatic stall detection or termination.
- Record the external Claude Code host on session markers so headless same-owner delegation can be rejected before creating recursive jobs.

### Changed

- Send Claude prompts through stdin instead of process arguments, including large Unicode review context, while keeping model and effort flags absent when their resolved values are empty.
- Make `--view-state on-terminal` the canonical foreground result-view contract; retain `on-success` as a warning alias and keep `defer` unchanged. Warn when the deprecated `--timeout-ms` alias is accepted, and require status timeout controls to accompany `--wait`.
- Document that status/result inspection may identity-check and reconcile owned orphan jobs, while healthy reads and ready `setup --check` runs leave managed files unchanged.

### Fixed

- Trust stderr authentication text only for non-zero Claude exits without a terminal event, preserve structured authentication and rate-limit classification precedence, and surface stdin delivery failures as tracked command failures.
- Skip stop-review execution when the current turn has no captured baseline, use only the available Codex question tool, and keep network escalation narrow and subordinate to the active sandbox policy.
- Serialize unread notification updates through same-status transitions, require post-signal liveness proof before clearing Claude child handles, clear stale worker identity metadata at the Windows unverifiable ceiling, and use the spawn-safe identity probe for tracked workers.
- Keep owning Codex session IDs out of synthetic Claude session fields while retaining legacy stored-job compatibility without rewriting state on disk.

## v1.5.4

### Added

- Add a read-only `setup --check` preflight with runtime source, plugin version, config path, workspace diagnostics, and explicit pending hook-trust reporting.
- Add the task-specific `--wait-timeout-ms` flag while retaining `--timeout-ms` as a deprecated compatibility alias.

### Changed

- Make review and rescue forwarding poll a yielded shell session to command exit and treat only exit code 0 as success; exit 124 remains retrievable work and other failures keep their original diagnostics.

### Fixed

- Track the detached worker separately from its Claude child so a leader PID exit cannot auto-reap a live worker, publish parent worker metadata through a queued-only CAS, preserve unresolved child handles as `cancel_failed`, and prevent late progress writers from overwriting terminal state.
- Announce failed, cancel-failed, and unknown background outcomes instead of silently surfacing completed jobs only, while marking rendered foreground outcomes viewed through a terminal-only CAS.
- Resolve resume candidates and execution through the same owner-scoped policy, accept completed or failed tasks, ignore foreign active tasks, and pass only a real Claude session ID to `claude --resume`; direct CLI callers must provide the owner session ID, while the rescue skill supplies its routed marker-derived owner.
- Classify Fable model-credit limits and authentication expiry with actionable output instead of generic failures.
- Write setup changes to `config.toml` through the existing atomic, symlink-aware writer.

## v1.5.3

### Fixed

- Keep Codex SessionEnd cleanup within its three-second ceiling by bounding workspace detection and sharing one monotonic deadline across state-lock retries and bounded PID identity/termination commands, capped 500 ms before the hook ceiling.
- Record ended sessions before taking per-job locks, persist unresolved PID/identity handles in a non-terminal `session_cleanup_pending` phase before termination, surface automatic and identity-aware manual cleanup, and let the next top-level `SessionStart` recover unmarked or pending jobs without touching unrelated and nested sessions.
- Keep deadline-bound Windows lock publication independent of a cold CIM startup; target-process verification remains fail-closed and leaves an explicit pending/manual-cleanup state when PowerShell cannot finish inside the hook budget.

## v1.5.2

### Added

- Isolate every test process behind a temporary `CODEX_HOME` preload and add a sentinel regression test proving production state helpers cannot write into the user's real Codex state.
- Add enforced C8 coverage gates with a 89/89/79/96 ratchet, test-source type checking, full macOS/Linux and Node.js 18 unit coverage, a curated Windows-safe suite, and retained CI reports.
- Gate pull requests with Stryker's parser contracts at an 80% break threshold plus managed-cleanup and installer shards at 55%; run all seven shards on the weekly/manual job and fail if line-range scopes drift away from their named functions.

### Changed

- Replace broad prose snapshots with focused executable skill-contract checks while retaining workspace, foreground execution, empty-placeholder, model-inheritance, notification, routing, raw-CLI fallback, and background-launch invariants.
- Expand regression coverage for current Claude Code behavior, Opus aliases, hook block/error paths, installer RPC failures, job selection, managed cleanup, and the existing normalized `contextWindow` JSON contract.

### Fixed

- Refuse managed global cleanup when `hooks.json` is malformed or has an invalid shape, preserving hook and wrapper data instead of partially deleting it.
- Preserve unrelated hook document keys and entries while removing only plugin-managed hooks and wrappers after confirmed official uninstall signals.
- Validate marketplace and hook documents before mutation, tolerate unavailable or unrecognized Codex `plugin/uninstall` failures, and keep explicit RPC permission/auth refusals fail-closed unless the recovery override is set.
- Derive uninstall targets from observed config/cache state, attempt every installed marketplace even when an earlier uninstall RPC is unavailable, and continue validated local cleanup when stale Codex state or future RPC wording would otherwise make uninstall permanently unrepeatable.
- Match only anchored plugin-absence RPC messages so unexpected errors containing words such as `unknown` or `not found` are handled by the explicit recovery policy instead of being misclassified as confirmed absence.
- Keep install/update/uninstall recoverable when foreign hook data is malformed, with an explicit escape hatch that preserves risky legacy hook files while still removing official plugin config and cache state.
- Rewrite retained global `hooks.json`, shared `config.toml`, and personal `marketplace.json` documents through synced same-directory temporary files and atomic renames when inode identity can change; follow existing symlinks, preserve file modes, and recover hard-linked in-place rewrites from synced backups.
- Defer destructive legacy-install cleanup until the replacement Codex marketplace/plugin install succeeds, so an unavailable remote update leaves the working legacy install intact.
- Stop obsolete hooks after confirmed official uninstall even when malformed hook data blocks cleanup, with a resettable one-time repair warning.
- Keep refusal-marker cleanup best-effort so permissions or Windows file locking cannot fail healthy native hook invocations or an otherwise completed uninstall.
- Preserve foreign hook shapes and empty entries, and make the shipped legacy hook installer fail before changing config when cleanup is unsafe.
- Match managed hook paths case-insensitively on Windows, exercise cleanup and line-range guards in Windows CI, and validate complete function spans for mutation scopes.
- Launch both legacy JavaScript and current native Claude Code npm shims directly on Windows, skipping stale or unsupported shims when a later PATH entry is usable, avoiding Node.js `.cmd` spawn failures without routing prompts through a command shell.
- Record Windows process identities through CIM and atomically compare the stored identity before dispatching `taskkill`, re-checking failed terminations so processes that exit during cancellation are reported accurately.
- Keep Windows hooks responsive with a time-bounded, half-open circuit breaker for read-only CIM probes while bypassing it for required spawn-time identity capture, persist failed reaper-probe throttling across one-shot hook processes with a two-second read-only timeout, always attempt atomic identity-checked cancellation for every job, distinguish pre-check absence, CIM failure, and exit during `taskkill`, grant five-minute identity leases only after successful verification, retain the first unavailable-check timestamp without refreshing it, fail open when that timestamp cannot be persisted, stop treating the job as active after a fifteen-minute unverifiable ceiling while preserving late successful results and requiring explicit CIM verification before rendering any destructive Windows cleanup command, bound cancellation identity and termination calls to ten seconds, cap aggregate SessionEnd process cleanup at twenty seconds before preserving remaining jobs for manual recovery, and hide every spawned command window.
- Resolve lock-owner identity before publication, stage the complete ownership record privately and atomically hard-link it into place, fall back once per process to exclusive-create publication on filesystems that reject hard links, use per-owner tokens so stale holders cannot remove replacement locks, retry tagged lock contention without rewriting successful executions as raw filesystem failures, clean up only crash-orphaned staging files whose names exactly match the writer's format, protect legacy malformed locks with a fifteen-second grace period, and recover otherwise unverifiable locks after a two-minute hard ceiling.
- Keep unverifiable live-owner locks fail-closed within that ceiling, treat identity lookup races and timeouts as unverifiable instead of PID mismatches, deliberately keep POSIX job reaping fail-open when identity lookup is unavailable, treat `EPERM` liveness probes as proof that POSIX processes and process groups still exist, preserve recovery PIDs when POSIX cancellation cannot verify a live process group, re-check a surviving leader's identity before SIGKILL while still escalating orphaned child groups after their leader exits, classify already-exited POSIX and Windows process trees accurately, and render platform-correct manual cleanup commands against the same PID that was verified.
- Run the process lifecycle suite in Windows CI with platform-neutral Node.js fixtures, including a real CIM lookup and identity-checked child-process tree termination, and expand mutation shards across the complete changed process, reaper, and lock-recovery functions.

## v1.5.1

### Fixed

- Keep parent and foreground companion commands in the active Codex user workspace, validate explicit workspace paths, and reject an installed plugin-cache directory as the job workspace.
- Reuse the canonical `workspaceRoot` returned by `background-routing-context` in forwarding-child task and review commands, so reserved job IDs and their consumers always share the same workspace state.
- Canonicalize Codex plugin-cache detection so macOS `/var` versus `/private/var` aliases cannot bypass workspace and hook-trust safeguards.
- Refresh the transitive development-only `brace-expansion` lockfile entry to `5.0.8`, clearing the known high-severity audit finding without changing the Node.js 18+ plugin runtime.

## v1.5.0

### Added

- Expose Claude's terminal `contextWindow` telemetry in task and review JSON payloads, using `null` when the CLI does not report it.

### Changed

- Keep `requestedModel` as the forwarded Claude alias or pinned ID while reporting the concrete terminal `finalModel` observed from Claude Code.
- Pass `fable` through without the legacy `[1m]` suffix because Fable 5 has a native 1M context window, leaving current-model resolution to Claude Code.
- Let built-in forwarding subagents inherit the current Codex runtime model at medium effort; this avoids stale pins but can cost more than the former mini-model forwarder.

### Fixed

- Use the Claude CLI-compatible JSON Schema Draft-07 dialect for adversarial review structured output.
- Pass native Claude model aliases through to Claude Code so they follow current models such as Opus 5, while full model IDs remain pinned.
- Adapt built-in forwarding subagents to whether the runtime requires `agent_type`, instead of relying on removed metadata or a fixed `gpt-5.4-mini` to `gpt-5.4` fallback chain.
- Match terminal context telemetry across equivalent Claude model IDs, including multi-model usage and `[1m]` suffixes, without attributing a window when the terminal model is unknown or synthetic.
- Normalize pre-v1.5 task and review results so `status` and `result` JSON consistently expose `contextWindow: null`.
- Keep default effort selection exact for pinned model IDs while adding Opus 5, including current `[1m]` variants, so older pinned versions do not silently inherit current-family effort defaults.

## v1.4.0

### Added

- Stream subagent (Task) output from Claude turns as tagged display-only progress events (`subagent_text`/`subagent_thinking`/`subagent_tool_use`), so long turns blocked on a subagent show liveness in `[cc]` progress and job logs. Enabled via `CLAUDE_CODE_FORWARD_SUBAGENT_TEXT=1` on the spawned `claude -p`; older Claude builds degrade silently.

### Fixed

- Keep forwarded subagent events out of parent-turn parser state so subagent text, tools, models, and results can never pollute `finalMessage`, `toolUses`, `touchedFiles`, or structured output — including when the forwarding env var is inherited from the user's shell.
- Trim job logs with a stat check and 75%-of-cap hysteresis instead of re-reading the whole log on every append, removing multi-thousand-fold read amplification on token-level progress streams.
- Stop late progress events from overwriting the phase of a job that already reached a terminal status.

## v1.3.2

### Fixed

- Replace stale upstream install, issue tracker, package metadata, installer defaults, and rendered asset links with CBEPX fork targets.

## v1.3.1

### Fixed

- Add a CBEPX fork marketplace snapshot and document fork-first install commands for the packaged fork release.

## v1.3.0

### Added

- Add `$cc:transfer` to import the current Claude transcript into a resumable Codex thread.
- Add explicit `--user-mcp-tool` opt-in for review and adversarial-review runs, with project `.mcp.json` servers gated behind `--allow-project-mcp-servers`.
- Add `$cc:mcp-diagnose` to explain which Claude MCP servers and requested tools the plugin can see for review commands without exposing raw server configs or secrets.
- Add the `fable` Claude model alias for review, adversarial-review, and rescue/task commands, resolving to `claude-fable-5[1m]` without adding a hidden effort default.

### Changed

- Track Claude model fallback events in task and review results, including terminal-only model changes.
- Harden foreground task observation, cancellation races, long/untracked review context handling, and Codex app-server waits.
- Update the built-in Claude model aliases to `claude-opus-4-8` and `claude-sonnet-5`.

### Fixed

- Classify Claude usage-limit failures separately from generic Claude failures without creating synthetic model fallback history.
- Preserve detached background worker stdout/stderr in job logs so auto-reaped review/task failures keep useful diagnostics.
- Keep successful Claude runs intact when their final output mentions rate limiting or `429` handling.
- Avoid usage-limit summaries for failed turns whose model output only discusses `429`, rate-limit handling, or quoted limit prose without Claude's terminal limit signal.
- Scope usage-limit reset extraction to canonical Claude limit lines so unrelated `reset` prose or fixture epoch fragments do not leak into user-facing summaries.
- Avoid usage-limit summaries for exit-zero `unknown` turns that produced a terminal result plus parse-error noise.
- Stop synthesizing model fallback warnings when a terminal model id only omits the Claude CLI `[1m]` context suffix.

## v1.2.1

- Switch marketplace installs to Codex native plugin hooks: bundled hooks now load from `hooks/hooks.json` in the active plugin cache with `$PLUGIN_ROOT` instead of writing managed global hook commands into `~/.codex/hooks.json`.
- Remove the local checkout/stable-root install path from the supported install flow. The installer now uses `marketplace/add` + `plugin/install`, cleans stale `~/.codex/plugins/cc` state, and enables `[features].hooks` plus `[features].plugin_hooks`.
- Update public skills to resolve the active plugin root from their `SKILL.md` path, so marketplace cache installs run the matching companion code after plugin updates.
- Refresh README, setup, installer, and E2E coverage around the marketplace/cache-only install path, native hook feature-gate repair, and `$cc:setup` trust repair for this plugin's hook hashes.

## v1.2.0

- Default the Claude model for `review`, `adversarial-review`, and `rescue`/`task` to `opus` (resolved to the 1M-context variant `claude-opus-4-7[1m]`) with `xhigh` effort. The `sonnet` alias resolves to `claude-sonnet-4-6[1m]` and defaults to `high` effort; `haiku` stays on `claude-haiku-4-5` with effort unset. `--model` and `--effort` remain user-overridable; `xhigh` is now a first-class effort level and `max` is reserved for users who explicitly opt in.
- Isolate `review` and `adversarial-review` from the user repo with a three-layer design instead of the previous Bash-pattern allowlist (which the Claude CLI does not strictly enforce — once `Bash` is in the allowlist with any sub-pattern, the entire `Bash` tool opens up). Reviews now run inside an ephemeral `git worktree` checked out at the branch tip (or the original repo for `working-tree` scope, so staged/unstaged/untracked changes remain visible), use a bundled read-only git MCP server (`mcp-git` subcommand) exposing `diff`/`log`/`show`/`blame`/`status`/`grep`/`ls_files` as structured tools with strict ref/path validation, and tighten the allowlist to `Read`, `Glob`, `Grep`, `WebSearch`, `WebFetch`, and `mcp__gitReview__*` only (no `Bash` entry).
- Leave network unrestricted in the `read-only` sandbox preset so `WebFetch`/`WebSearch` and the Claude CLI's own API path keep working; safety comes from removing `Bash` from the allowlist rather than from blocking network. File writes outside the OS temp dir stay blocked.
- Expose `--effort` on `review` and `adversarial-review` and document the new defaults in `SKILL.md`, `README.md`, and the internal `cli-runtime` reference.
- Sweep stranded `review-worktrees/`, `sandbox/`, and `mcp/` runtime files older than six hours at the start of every review to reclaim resources after `kill -9` or crashed runs.

## v1.1.0

- Restructure the internal Claude runtime and prompt-shaping guidance from pseudo-hidden `SKILL.md` files into plain internal reference documents, while keeping the public `review`, `adversarial-review`, and `rescue` skills self-sufficient on their critical invocation rules.
- Add a shared internal runtime reference for review/adversarial-review and strengthen the contract tests so installed-root routing, exact `send_input` notification shape, and empty routing-placeholder guards stay locked in across future cleanup passes.
- Tighten the built-in background forwarding contract so the child must run the companion command as one blocking foreground shell-tool call instead of spawning a background terminal/session of its own, and add E2E coverage for that regression.
- Remove workstation-specific absolute internal-doc link targets from the public skill docs so source trees, installed copies, and marketplace snapshots all keep valid internal references.

## v1.0.9

- Add marketplace-aware install foundation for Codex 0.121+: the installer can now prefer `marketplace/add` + `plugin/install` when an official marketplace source is available, while keeping the existing legacy fallback path for unsupported builds.
- Generalize managed plugin identity handling so setup, hook cleanup, and cache detection work for `cc@<marketplace>` installs instead of assuming `cc@local-plugins`.
- Document the new canonical marketplace location at `sendbird/codex-marketplace` and make Sendbird marketplace install the first documented path, with `$cc:setup` called out as the required post-install hook repair step.

## v1.0.8

- Clarify the routing boundary between `$cc:review`, `$cc:adversarial-review`, and `$cc:rescue`, including the rule that ordinary code-review requests default to `review`, stronger scrutiny plus custom focus text belongs to `adversarial-review`, and rescue is only for Claude-owned follow-through work.
- Add E2E coverage that injects both review skills together and verifies the focus-text distinction is surfaced to the parent turn while the adversarial focus path still reaches Claude end to end.
- Refresh the macOS integration concurrency test so aggressive concurrent polling no longer flakes when some jobs finish slightly later than the initial polling window.
- Update development dependencies with the merged Dependabot patch bumps for `@types/node` and `globals`.

## v1.0.7

- Add GitHub CI coverage across Windows, macOS, and Linux, with a portable cross-platform test suite plus Linux-only full integration/E2E coverage.
- Harden background routing by validating `parentThreadId`, combining reserved-job and session-routing metadata into one helper, and making background review/rescue explicitly use built-in forwarding subagents rather than direct detached companion processes.
- Stop exposing managed job log paths through user/model-facing status and result surfaces while keeping on-disk logs for debugging.
- Make installed skill-path materialization consistent for both staged installs and direct local-checkout installs, and centralize installer path helpers for reuse.
- Switch sandbox temp-dir settings from a hardcoded `/tmp` path to the OS temp directory so the runtime configuration stays valid off Linux.

## v1.0.6

- Restore parent-session ownership for built-in background rescue/review runs so resume candidates, plain `$cc:status`, and no-argument `$cc:result` stay aligned after nested child sessions run.
- Distinguish the owning Codex session from the actual Claude Code session in job rendering so `claude --resume ...` points at the real Claude session instead of the parent owner marker.
- Tighten the background review and adversarial-review forwarding contracts around `send_input` notification behavior and add E2E coverage for built-in notification steering in both flows.

## v1.0.5

- Keep built-in background review jobs attached to the parent Codex session so plain `$cc:status` and `$cc:result` stay intuitive after nested rescue/review flows.
- Make `$cc:status --all` show the full job history for the current repository workspace instead of staying session-scoped.
- Harden large-diff review and hook fingerprinting so oversized `git diff` output degrades cleanly instead of failing with `ENOBUFS`.
- Clarify README guidance around review visibility, large diffs, and the difference between session-scoped status and repository-wide status.

## v1.0.4

- Make background built-in rescue/review completions steer users to `$cc:result <job-id>` instead of inlining raw child output.
- Harden reserved job-id handling by requiring real reservations, sanitizing reserved-job paths, and releasing reservations across validation and job-creation failures.
- Add regression coverage for reserved job ids, background completion steering, large diff omission, and untracked directory/symlink review context handling.
- Refresh the README to be more install-first and user-friendly for Codex users trying Claude Code for the first time.

## v1.0.3

- Refresh the README opening copy and update the bundled visual assets for launch/readme presentation.
- Add a GitHub-friendly social preview asset under `assets/social-preview.{svg,png}`.
- Add a changelog release gate so `check`, `prepack`, CI, publish, and `npm version` all fail when the current package version is missing from `CHANGELOG.md`.

## v1.0.2

- Add fallback `cc-*` skill and prompt wrappers only when Codex's official `plugin/install` path is unavailable.
- Remove stale managed fallback wrappers after official install succeeds again and during uninstall/self-cleanup.
- Clarify that marketplace-style installs which bypass the installer should run `$cc:setup` once to install hooks.
- Stabilize the concurrent polling integration assertion used in release verification.

## v1.0.1

- Install and uninstall through Codex app-server when available, with safe fallback activation on unsupported builds.
- Remove the global `cc-rescue` agent and keep only managed Codex hooks outside the plugin directory.
- Switch rescue to the built-in forwarding subagent path and harden hook self-clean behavior.
- Auto-install missing hooks during `$cc:setup`.
- Clarify background unread-result nudges and the hooks-only global state model in the README.

## v1.0.0

- Initial public release of the Claude Code plugin for Codex.
- Includes tracked review, adversarial review, rescue, status, result, cancel, and setup flows.
- Includes Codex hook integration and plugin installer automation.
