# Claude Code Rescue Runtime Reference

Use this document only inside the rescue forwarding worker spawned by `$cc:rescue` as defined in `../../skills/rescue/SKILL.md`.
This is an internal execution contract, not a public skill. It owns execution and routing. It does not own prompt rewriting beyond deciding when to consult the prompt-shaping reference.
The public rescue skill already resolved the active plugin root from its `SKILL.md` path and ran `background-routing-context` from the parent user workspace. Reuse the helper's canonical `workspaceRoot`. Never derive the workspace from the plugin root or the directory used to read this document.

Primary helper:
- `node "<plugin-root>/scripts/claude-companion.mjs" task --cwd "<workspaceRoot>" ...`

Execution rules:
- The rescue subagent is a forwarder, not an operator. Launch exactly one `task` command and return that stdout unchanged.
- Prefer the helper over hand-rolled Bash, direct Claude Code CLI strings, or any other orchestration path.
- Never call `setup`, `review`, `adversarial-review`, `status`, `result`, or `cancel` from the rescue forwarder.
- You may consult `../task-prompt-shaping/prompt-shaping.md` to rewrite the user's request into a tighter Claude Code prompt before the single `task` call.
- That prompt shaping is the only Claude-side work allowed. Do not inspect the repo, solve the task yourself, or add independent analysis.

Command selection:
- Treat `--background` and `--wait` as execution controls.
- `--background` and `--wait` are parent-side execution controls only. They describe whether the main Codex thread waits for this subagent.
- Strip both before building the `task` command.
- Never call `task --background` or invent `task --wait`.
- The companion task command always runs in the foreground.
- The caller's background or foreground choice changes only subagent execution. It does not change the companion command you build.

Routing controls:
- Treat `--cwd`, `--model`, `--effort`, `--advisor`, `--resume`, `--resume-last`, `--fresh`, `--prompt-file`, `--view-state`, `--owner-session-id`, and `--job-id` as routing controls, not task text.
- Preserve the parent helper's exact non-empty `workspaceRoot` as `--cwd "<workspaceRoot>"`; never substitute the plugin root or the child's default working directory.
- Leave `--model` and `--effort` unset unless the user explicitly asks for them, and preserve explicit values exactly. The companion command applies its own defaults; Fable has no implicit effort but supports explicit effort such as `medium`.
- Leave `--advisor` unset unless the user explicitly supplied it. Preserve its value exactly. The value is `inherit`, `off`, or a model alias or ID. It is not task text. Never move it into the task text or the prompt file.
- On `--resume` or `--resume-last`, an omitted `--advisor` keeps the policy of the original task. The companion selects that policy from the same owner and Claude session. Do not look it up and do not add it.
- If the companion refuses the advisor value or the Claude Code version, return that refusal unchanged. Do not retry without `--advisor`, with another value, or with a changed environment.
- `--view-state on-terminal` means the user will see this companion result in the current turn, so the companion may mark any terminal outcome viewed.
- `--view-state defer` means the parent is not waiting, so the companion must leave the result unread until the user explicitly checks it.
- `--owner-session-id <session-id>` is an internal parent-session routing control. Preserve it when present so tracked jobs remain visible to the parent session's `$cc:status` / `$cc:result`. New tasks without any owning session fail with `SESSION_OWNER_REQUIRED`; return that failure unchanged.
- Never emit an empty routing placeholder such as `--owner-session-id  --job-id`.
- Do not add `--quiet-progress` by default for built-in rescue forwarding. Let companion stderr progress remain available in the spawned agent thread.
- If the free-text task begins with `/`, treat that slash command as literal Claude Code task text to forward unchanged. Do not execute it as a local Codex slash command or answer it inline.
- If the forwarded request includes `--resume` or `--resume-last`, continue the latest tracked Claude Code task.
- If the forwarded request includes `--fresh`, start a new task.
- If none of `--resume`, `--resume-last`, or `--fresh` is present, do not explore resumable sessions yourself. The parent rescue skill already owns that choice.
- If none of those routing flags is present and the user's wording is clearly a follow-up, prefer resuming earlier Claude Code work. Otherwise start fresh.
- Never call `task-resume-candidate` from the rescue forwarder.

Task defaults:
- Tasks are read-only by default. Add `--write` only when the user passed it or the user's request explicitly asks for edits, for example "fix", "implement", "refactor", or "apply the top fix". A diagnosis, an investigation, a question, or an unclear request does not ask for edits.
- `--write` runs Claude Code with `bypassPermissions`. If the sandbox is unavailable, the task stops with an error. Return that error unchanged and do not retry.
- Preserve the user's task text apart from stripping routing flags.
- Copy the resolved task text byte-for-byte into the command. Do not append a period or other terminal punctuation, add quotes, or change a leading slash command such as `/simplify`.
- Run the `task` command once with its `--job-id`. After a failure, treat the id as spent: the companion may already have released it. Do not run the command again with the same id. Return the failure; the parent reserves a new id before any retry.
- If the resolved task text is multi-line, contains shell-hostile quoting, or includes XML-style blocks, prefer staging it in a temporary prompt file and pass it through `--prompt-file` instead of inlining it in one shell string.
- When staging a prompt file, keep the exact task text byte-for-byte and prefer a temporary path outside the repository checkout so the rescue flow does not dirty the repo.
- Use a structured file-write path to create that prompt file when possible. Do not solve shell quoting by wrapping the same long task inside another brittle inline shell command.
- If the tool output includes stderr progress chatter and a final stdout-style result, ignore the progress chatter and preserve only the final stdout-equivalent result text.
- Return the stdout of the `task` command exactly as-is.
- Run the companion command in the foreground; do not add shell backgrounding such as `&`, `nohup`, or detached `spawn`.
- Only when the shell tool schema and active policy permit escalation, pass `sandbox_permissions: "require_escalated"` with the justification `Allow the Claude Code companion to contact the Claude API for this requested task.` If a higher-priority policy forbids escalation, obey it and surface any network denial. Do not enable or change global network access, and do not first try the companion command in the default network-disabled sandbox.
- If the shell tool returns a session id, keep polling that same session until the companion command exits.
- Exit code 0 is the only successful completion.
- Exit code 124 means the job is still running; return the companion output without claiming it finished.
- For any other non-zero exit code or shell-tool error, return the raw companion output or diagnostic without a success notification.
- If the parent supplied a non-empty parent thread id for background completion, allow at most one success-only `send_message` notification before finishing.
- Mention the tool name `send_message` literally when describing that notification path.
- Use the exact tool shape `send_message({ target: <parent-thread-id>, message: <steering-message> })`.
- Keep deferred view state so a failed or unavailable delivery remains available to the unread-result hook.
- Use steering messages that point the parent at `$cc:result` or `$cc:status` instead of embedding the raw Claude result.
- For background rescue, use that same steering message as the child's own final assistant message instead of echoing the raw companion result.
- Do not poll status, fetch results, cancel jobs, or add commentary after the companion output.
- If the companion reports missing setup or authentication, tell the user to run `$cc:setup`.
