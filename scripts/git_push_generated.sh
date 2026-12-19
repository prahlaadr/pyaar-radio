#!/bin/bash
# Push this job's commit, rebasing onto whatever landed on main in the meantime.
#
# Several jobs (sync-masterlist, crates, sources, crate-audit) each rebuild and commit the
# same generated files: docs/STATUS.md, public/data/throughlines.json and
# data/channel-manifests/. When two of them finish close together, the second one's rebase
# conflicts in those files, and the job used to fail (issues #12, #22, #48). A generated
# file needs no merge: after the rebase has brought in the other job's data, rebuild it.
#
# So: a conflict ONLY in generated files is resolved by rebuilding them. A conflict in
# anything else (masterlist.csv, a playlist snapshot, code) still stops the job, because
# that needs a person to look at it.
#
# Usage (after `git commit`):  bash scripts/git_push_generated.sh
set -u
cd "$(dirname "$0")/.."

is_generated() {
  case "$1" in
    docs/STATUS.md|public/data/throughlines.json|data/channel-manifests/*) return 0 ;;
    *) return 1 ;;
  esac
}

rebuild() {
  python scripts/export_channel_manifests.py || echo 'manifests skipped'
  python scripts/build_throughlines.py || echo 'throughlines skipped'
  python scripts/build_status.py || echo 'status skipped'
  git add docs/STATUS.md public/data/throughlines.json data/channel-manifests/
}

for i in 1 2 3 4 5; do
  if git pull --rebase --autostash origin main; then
    git push && exit 0
  else
    conflicted=$(git diff --name-only --diff-filter=U)
    if [ -z "$conflicted" ]; then
      echo "pull failed without a conflict (network?), retrying ($i)..."
      git rebase --abort 2>/dev/null
    else
      other=""
      while IFS= read -r f; do is_generated "$f" || other="$other $f"; done <<< "$conflicted"
      if [ -n "$other" ]; then
        git rebase --abort
        echo "::error::rebase conflict in files that are not generated:$other"
        exit 1
      fi
      echo "conflict only in generated files, rebuilding them:"; echo "$conflicted"
      # clear the conflict markers with this job's copy (or drop a file the other side
      # deleted), then rebuild from the data both jobs have now contributed
      while IFS= read -r f; do git checkout --theirs -- "$f" 2>/dev/null || git rm -q --cached "$f" 2>/dev/null; done <<< "$conflicted"
      rebuild
      if GIT_EDITOR=true git rebase --continue; then
        git push && exit 0
      else
        git rebase --abort 2>/dev/null
        echo "could not finish the rebase, retrying ($i)..."
      fi
    fi
  fi
  sleep 5
done
echo "::error::push failed after 5 tries"
exit 1
