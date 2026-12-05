#!/usr/bin/env bash
# Applies branch protection to main, frontend and backend.
# Usage: scripts/protect-branches.sh <owner>/<repo>
# Needs the GitHub CLI (gh) logged in as the repo admin.
set -euo pipefail
REPO="${1:?usage: protect-branches.sh owner/repo}"

# main: release branch. PR + 1 approval from any teammate with write access,
# stale approvals dismissed, conversations resolved, linear history,
# no force pushes, no deletion. Admin can bypass in an emergency.
gh api -X PUT "repos/$REPO/branches/main/protection" --input - <<'JSON'
{
  "required_status_checks": null,
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "required_approving_review_count": 1,
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false,
    "require_last_push_approval": true
  },
  "restrictions": null,
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true,
  "block_creations": false,
  "lock_branch": false
}
JSON

# frontend and backend: long-lived integration branches.
# PR + 1 approval from any teammate, no force pushes, no deletion.
for BRANCH in frontend backend; do
gh api -X PUT "repos/$REPO/branches/$BRANCH/protection" --input - <<'JSON'
{
  "required_status_checks": null,
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "required_approving_review_count": 1,
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false
  },
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON
done

# develop is retired: remove its old protection rule if it still exists.
gh api -X DELETE "repos/$REPO/branches/develop/protection" >/dev/null 2>&1 || true

# Repo-level hygiene: delete merged branches, squash merges only,
# secret scanning + push protection where the plan allows it.
gh api -X PATCH "repos/$REPO" \
  -F delete_branch_on_merge=true \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false >/dev/null
gh api -X PATCH "repos/$REPO" --input - >/dev/null <<'JSON' || echo "note: secret scanning not available on this plan/visibility"
{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}
JSON
gh api -X PUT "repos/$REPO/vulnerability-alerts" >/dev/null || true

echo "Protection applied to main, frontend and backend on $REPO"
