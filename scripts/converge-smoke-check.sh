#!/usr/bin/env bash
set -euo pipefail

echo "convergeIDE smoke checks"
echo "date: $(date)"

check_has() {
  local file="$1"
  local pattern="$2"
  python3 - "$file" "$pattern" <<'PY'
import re, sys
path, pattern = sys.argv[1], sys.argv[2]
text = open(path, "r", encoding="utf-8").read()
if not re.search(pattern, text, re.MULTILINE):
    print(f"Missing required pattern in {path}: {pattern}")
    sys.exit(1)
print(f"ok: {path}")
PY
}

echo ""
echo "1) Verify security defaults in settings types"
check_has "src/vs/workbench/contrib/void/common/voidSettingsTypes.ts" "executionSafetyMode: 'safe'"
check_has "src/vs/workbench/contrib/void/common/voidSettingsTypes.ts" "enableRemoteExecution: false"
check_has "src/vs/workbench/contrib/void/common/voidSettingsTypes.ts" "enableMemory: true"

echo ""
echo "2) Verify remote execution allowlist enforcement exists"
check_has "src/vs/workbench/contrib/void/browser/remoteExecutionService.ts" "SSH allowlist"
check_has "src/vs/workbench/contrib/void/browser/remoteExecutionService.ts" "enableRemoteExecution"

echo ""
echo "3) Verify PR review command is registered"
check_has "src/vs/workbench/contrib/void/browser/sidebarActions.ts" "converge\\.prReview"
check_has "src/vs/workbench/contrib/void/browser/toolsService.ts" "review_pr_changes"

echo ""
echo "4) Verify rules + memory are injected into prompt assembly"
check_has "src/vs/workbench/contrib/void/browser/convertToLLMMessageService.ts" "resolveRulesText"
check_has "src/vs/workbench/contrib/void/browser/convertToLLMMessageService.ts" "resolveMemoryContext"
check_has "src/vs/workbench/contrib/void/common/rulesService.ts" "PROJECT RULES"
check_has "src/vs/workbench/contrib/void/common/memoryService.ts" "MEMORY CONTEXT"
check_has "src/vs/workbench/contrib/void/browser/react/src/void-settings-tsx/Settings.tsx" "RulesAndMemorySettings"

echo ""
echo "Smoke checks passed."

