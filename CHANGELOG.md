# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-07

### Changed

- Prompt DSH to ask a focused question when the purpose, target, or direction
  remains unclear after checking context. Use attachments, current conversation,
  and numbered choices to interpret short requests.
- Treat requests to pause as an instruction to stop further tool calls. Limit
  delegation phrases to the current task.
- Replace the per-turn release limit with answer-based clarification. An
  unanswered, failed, skipped, or timed-out question leaves the gate in place.

### Fixed

- Update the gate when DSH claims the user message, before prompt assembly.
  Track messages and questions by ID and associate late replies with their call.
- Confirm each detected destructive shell command for its specific working
  directory and command line. Consume the confirmation on one execution.
- Check every pipeline segment before treating a shell command as read-only.

### Tests

- 89 tests covering everyday messages, attachment handling, DSH event sequences,
  question outcomes, pausing, and command-specific confirmation.

## [0.2.0] - 2026-12-06

### Added

- Action-level allowlist: `pwsh` / `bash` are classified by command content
  instead of tool name. A command is read-only when every segment of a
  `&&` / `||` / `;` chain matches a read-only pattern and no write operation or
  redirect appears anywhere.
- Context exemptions: `answer-to-question`, `numbered-pick` (`改123`, `1和2`),
  and `continuation` (`继续`, but only after a turn that established a clear
  task) bypass the vague-signal scoring entirely.
- Every denial now carries a ready-to-use `ask_user_question` payload generated
  from the signals that fired.
- `requireOnIrreversible` is implemented: destructive commands confirm the
  landing point once per session, even when the goal is clear.
- 50-assertion test suite (`npm test`), no framework.

### Changed

- The system-prompt protocol states that read-only shell commands are allowed.

### Fixed

- `继续` was permanently classified as vague, and the gate would interrogate
  the user again immediately after it had asked a question.

## [0.1.0] - 2026-12-06

### Added

- Initial release: scoped `systemPrompt` section with the five-element task
  check, live gate state in the prompt, and a `tools/pre-execute` hard gate
  that denies side-effecting calls while the goal is vague.
- Read-only tools are never blocked; `ask_user_question` is always allowed and
  calling it lifts the gate for the rest of the turn.
- Composer note registered on `conversation.composer.dock`.
