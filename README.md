# convergeIDE

<div align="center">
	<img
		src="./src/vs/workbench/browser/parts/editor/media/slice_of_void.png"
	 	alt="convergeIDE"
		width="300"
	 	height="300"
	/>
</div>

**convergeIDE** is an open-source AI-native IDE for Mac, Windows, and Linux. Built as an independent fork of [Void](https://github.com/voideditor/void) (itself based on [VS Code](https://github.com/microsoft/vscode)), convergeIDE ships a deeply integrated AI agent that can research, plan, edit code, manage servers, and execute complex multi-step workflows -- all from a single app.

- [Repository](https://github.com/bensimkin/converge)
- [Project Board](https://github.com/bensimkin/converge/projects)
- [Discord](https://discord.gg/RSNjgaugJs)

---

## Features

### AI Agent with World-Class Shell Mastery

The convergeIDE agent goes far beyond basic code completion. It can log into a blank VPS, install packages, configure nginx, deploy projects, manage SSH keys, and troubleshoot -- all non-interactively.

- **Non-interactive shell hardening** -- automatically injects `BatchMode=yes` for SSH, `DEBIAN_FRONTEND=noninteractive` for apt, `-d` for Docker, `-n` for sudo, and blocks fully interactive commands (vim, nano, passwd, mysql_secure_installation) that would stall automation
- **Configurable command timeouts** -- per-command inactivity timeout (default 30s, max 300s) with auto-read of terminal output on timeout so the agent knows what happened
- **Self-recovery** -- per-tool error recovery tips guide the agent to try alternative approaches (e.g., switch from `edit_file` to `sed -i` after repeated failures on shell scripts)
- **System environment awareness** -- the agent knows your OS, home directory, username, architecture, hostname, shell, and temp directory; never uses placeholder paths like `/your-username`
- **Keyword-triggered routing** -- maps common phrases ("find the repo", "check the port", "show the alias") to exact shell commands for fast, reliable results even with smaller local models
- **Shell cheatsheet** -- comprehensive reference for file ops, text editing, heredocs, discovery, processes, networking, packages, users, SSH keys, and firewalls injected into the agent context
- **Placeholder and dangerous command blocking** -- rejects commands containing `your-username`, `YOUR_PASSWORD`, `example.com`, and blocks `rm -rf /`, `dd` to block devices, `mkfs`

### Plan Mode

Research first, execute second. Plan mode lets the agent study your codebase and produce a structured plan before touching any files.

- **Research phase** -- the agent uses read-only tools to gather context, then outputs a structured `<plan>` block with overview, tasks, files to modify, and warnings
- **Interactive clarifying questions** -- the `ask_question` tool renders clickable multiple-choice cards inline in chat; single or multi-select with a submit button
- **PlanCard UI** -- displays the plan with task list, file badges, warning indicators, and Approve / Reject buttons
- **Execution phase** -- after approval, the agent switches to full agent-level tools and executes the plan step by step
- **Keyboard shortcut** -- Cmd+Shift+P (Mac) / Ctrl+Shift+P (Windows/Linux) toggles between Plan and Agent modes

### Remote Execution

Manage remote servers directly from the IDE with policy-enforced SSH sessions.

- **SSH session lifecycle** -- `open_ssh_session`, `run_remote_command`, `close_ssh_session` with host/port/username configuration
- **Remote file operations** -- `write_remote_file` (base64-safe, up to 64KB), `read_remote_file`, `copy_to_remote` (SCP)
- **Host allowlisting** -- in safe mode, only explicitly allowlisted SSH hosts can be connected to
- **Non-interactive SSH** -- all remote commands use `BatchMode=yes`, `StrictHostKeyChecking=accept-new`, `ConnectTimeout=10`

### Local LLM Support (llama.cpp)

Run models locally without sending data anywhere.

- **llama.cpp integration** -- connect to a local OpenAI-compatible llama.cpp server (default `http://127.0.0.1:8080`)
- **First-class UI** -- llama.cpp appears in the provider dropdown during onboarding and in settings alongside cloud providers

### Execution Safety Modes

Two modes to match your workflow:

- **Safe mode** (default) -- every file edit, terminal command, and remote operation requires explicit user approval via clickable Approve/Reject buttons
- **YOLO mode** -- auto-approves terminal and edit operations for uninterrupted agent workflows; remote execution bypasses the host allowlist
- **Per-tool-type toggles** -- independently auto-approve edits, terminal commands, or MCP tools

### Rules & Memory System

Persistent context that shapes every agent response.

- **Rules hierarchy** -- team rules, project rules (`.convergerules`), user rules, and legacy AI instructions; all injected into the system prompt in priority order
- **Project memory** -- key facts about the current project, scored by token relevance and injected when applicable
- **User memory** -- personal preferences and patterns that persist across sessions

### PR Review Agent

On-demand pull request analysis.

- **`review_pr_changes` tool** -- diffs the current branch against a base branch, identifies changed files, and flags TODO/FIXME markers, console.log statements, potential secrets, and large-scope PRs
- **Accessible via command** -- `convergeIDE: Review PR Changes` in the command palette

### Agent Benchmark Suite

Measure and track agent quality over time.

- **Task-based evals** -- create file, refactor function, multi-file edit, lint-fix loop
- **Per-capability subscores** -- edit accuracy, multi-file consistency, recovery
- **Baseline comparison** -- `set-baseline`, `compare`, `trend` commands with auto-generated charts
- **CI gate** -- fail PRs if score drops below threshold (`AGENT_BENCH_MIN_SCORE`, max regression limits)
- **GitHub Actions workflow** -- `agent-bench-gate.yml` for automated runs

### Terminal Visibility

Agent commands are not hidden.

- **Visible terminal pane** -- when the agent runs a command, the terminal panel opens and focuses so you can watch output in real time
- **Read terminal polling** -- after timeouts, the agent automatically reads terminal output and adapts

### Tool Approval UI

Every agent action is transparent.

- **Approve/Reject buttons** -- every tool call that requires approval shows clickable buttons inline in the chat
- **Generic fallback** -- any new tool without a custom UI component gets a generic wrapper with approval controls
- **Auto-approve toggle** -- per-tool-type switches in settings for edits, terminal, and MCP tools

### Onboarding

Guided setup for new users.

- **Multi-step onboarding overlay** -- walks through provider configuration and model selection
- **Open GitHub Repository** -- quick action to clone a repo directly from the onboarding flow

### Cross-Platform

- **Mac** -- native `.app` binary via `gulp vscode-darwin-arm64` / `gulp vscode-darwin-x64`
- **Windows** -- standard Electron build
- **Linux** -- standard Electron build
- **Unified startup** -- `converge:one-app` script launches all services and the IDE in a single command

---

## Getting Started

```bash
# Clone the repo
git clone https://github.com/bensimkin/converge.git
cd converge

# Install dependencies
npm ci

# Build and run
npm run converge:one-app
```

For detailed build instructions, see [HOW_TO_CONTRIBUTE.md](./HOW_TO_CONTRIBUTE.md).

---

## Reference

convergeIDE is a fork of [Void](https://github.com/voideditor/void), which is a fork of [VS Code](https://github.com/microsoft/vscode). For a guide to the codebase, see [VOID_CODEBASE_GUIDE](./VOID_CODEBASE_GUIDE.md).

---

## License

convergeIDE is licensed under the [Apache License, Version 2.0](./LICENSE.txt).

The original VS Code codebase is licensed under the [MIT License](./LICENSE-VS-Code.txt).

See [NOTICE](./NOTICE) for full attribution.

---

## Support

Use [GitHub Issues](https://github.com/bensimkin/converge/issues) for bug reports, feature requests, and contribution discussion.
