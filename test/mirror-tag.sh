#!/usr/bin/env bash
# Push only a fast-forward and the selected new tag. Never replace a remote tag.
set -euo pipefail
[[ $# == 1 || $# == 2 ]]
tag=$1
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
# An Actions runner can point the local tag ref at the peeled commit. Fetch the
# named origin object separately and leave all local tag refs untouched.
source_tag=$(git ls-remote --refs origin "refs/tags/$tag" | cut -f1)
test -n "$source_tag"
if [[ -n "${EXPECTED_TAG_OBJECT:-}" ]]; then
  test "$source_tag" = "$EXPECTED_TAG_OBJECT"
fi
git fetch --no-tags origin "refs/tags/$tag"
tip=$(git rev-parse --verify "$source_tag^{commit}")
test "$source_tag" = "$(git rev-parse FETCH_HEAD)"
test "$tip" = "$(git rev-parse HEAD)"
github_main=$(git ls-remote origin refs/heads/main | cut -f1)
main=$(git ls-remote cnb refs/heads/main | cut -f1)
test -n "$github_main"
test -n "$main"
remote_tag=$(git ls-remote --refs cnb "refs/tags/$tag" | cut -f1)
if [[ -n "$remote_tag" && "$remote_tag" != "$source_tag" ]]; then
  echo "CNB tag already exists at a different object" >&2
  exit 1
fi

if [[ "$github_main" == "$tip" ]]; then
  git merge-base --is-ancestor "$main" "$tip"
  if [[ $# == 2 ]]; then
    # The temporary Git repository does not inherit the calling project's identity.
    # Resolve it before any remote write. Retrying a feed never creates a commit.
    project=$(cd "$(dirname "$0")/.." && pwd)
    name=$(git -C "$project" config --get user.name || test "$?" = 1)
    email=$(git -C "$project" config --get user.email || test "$?" = 1)
    if [[ -z "$name$email${GIT_AUTHOR_NAME-}${GIT_AUTHOR_EMAIL-}${GIT_COMMITTER_NAME-}${GIT_COMMITTER_EMAIL-}" ]]; then
      name='Account Doctor Mirror'
      email='account-doctor-mirror@localhost'
      echo "Using the local mirror identity for this feed commit: $name <$email>"
    fi
    export GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME-$name}" GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL-$email}"
    export GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME-$name}" GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL-$email}"
    for key in GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL; do
      if [[ ! "${!key}" =~ [^[:space:]] ]]; then
        echo "Incomplete Git identity. Set both user.name and user.email in the local project or supply $key." >&2
        exit 1
      fi
    done
    git var GIT_AUTHOR_IDENT >/dev/null
    git var GIT_COMMITTER_IDENT >/dev/null
  fi
  if [[ "$main" != "$tip" ]]; then
    git push --no-follow-tags cnb "$tip:refs/heads/main"
  fi
  if [[ -z "$remote_tag" ]]; then
    git push --no-follow-tags cnb "$source_tag:refs/tags/$tag"
  fi
  if [[ $# == 1 ]]; then
    exit 0
  fi
else
  # A prior run may have published the feed on GitHub and stopped before CNB.
  # No tag or branch writes are allowed here until we reproduce its exact tree.
  test "$#" = 2
  test "$remote_tag" = "$source_tag"
  [[ "$main" == "$tip" || "$main" == "$github_main" ]]
  git fetch --no-tags origin refs/heads/main
  test "$(git rev-parse FETCH_HEAD)" = "$github_main"
  test "$(git rev-list -1 --parents "$github_main")" = "$github_main $tip"
fi

test "$(git write-tree)" = "$(git rev-parse "$tip^{tree}")"
git diff --quiet -- updates-cnb.json
"${PYTHON:-python3}" test/release-check.py promote "$2"
git add -- updates-cnb.json

if [[ "$github_main" != "$tip" ]]; then
  verified=$(git hash-object --no-filters -- updates-cnb.json)
  test "$verified" != "$(git rev-parse "$tip:updates-cnb.json")"
  test "$verified" = "$(git rev-parse "$github_main:updates-cnb.json")"
  test "$(git write-tree)" = "$(git rev-parse "$github_main^{tree}")"
  git restore --staged --worktree -- updates-cnb.json
  # Recheck both endpoints after waiting for the live XPI.
  test "$source_tag" = "$(git ls-remote --refs origin "refs/tags/$tag" | cut -f1)"
  test "$source_tag" = "$(git ls-remote --refs cnb "refs/tags/$tag" | cut -f1)"
  test "$github_main" = "$(git ls-remote origin refs/heads/main | cut -f1)"
  test "$main" = "$(git ls-remote cnb refs/heads/main | cut -f1)"
  if [[ "$main" == "$tip" ]]; then
    git push --no-follow-tags cnb "$github_main:refs/heads/main"
  fi
elif ! git diff --cached --quiet; then
  git commit -m "chore: publish verified CNB feed for $tag"
  git push --no-follow-tags origin HEAD:refs/heads/main
  git push --no-follow-tags cnb HEAD:refs/heads/main
fi
