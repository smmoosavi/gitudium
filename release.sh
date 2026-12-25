#!/usr/bin/env bash
# Copy to the project root and edit the PROJECT section at the bottom.
# Requires Bash, Git, jq and awk. Cargo is only needed for Rust projects.
set -euo pipefail
export GIT_LITERAL_PATHSPECS=1
export GIT_PAGER=cat
cd "$(dirname "${BASH_SOURCE[0]}")"

# --- LIB --------------------------------------------------------------------

PACKAGE_JSON=./package.json
CHANGELOG=./CHANGELOG.md
REMOTE=origin
REPOSITORY=
DRY_RUN=false
PUSH=false
RELEASE_FILES=()
RELEASE_HEAD=
RELEASE_COMMIT=

fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
usage() { echo "Usage: $0 VERSION [--dry-run | --push]"; }

parse-args() {
  VERSION=
  local arg
  for arg in "$@"; do
    case "$arg" in
      -h|--help) usage; exit 0 ;;
      --dry-run) DRY_RUN=true ;;
      --push) PUSH=true ;;
      -*) fail "Unknown option: $arg" ;;
      *) [[ -z $VERSION ]] || fail "Expected one version"; VERSION=${arg#v} ;;
    esac
  done
  [[ -n $VERSION ]] || { usage >&2; exit 1; }
  if $DRY_RUN && $PUSH; then fail "Choose either --push or --dry-run"; fi
  TAG=v$VERSION
}

set-package-json() { PACKAGE_JSON=$1; }
set-changelog() { CHANGELOG=$1; }
set-remote() { REMOTE=$1; }
set-repository() { REPOSITORY=${1%/}; }
is-prerelease() { [[ ${VERSION%%+*} == *-* ]]; }
is-stable() { ! is-prerelease; }

get-current-version() {
  jq -er '.version | if type == "string" then . else error("Missing package version") end' "${1:-$PACKAGE_JSON}"
}

check-version() {
  local LC_ALL=C version=${1-$VERSION}
  local number='(0|[1-9][0-9]*)'
  local text='[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*'
  local pre="($number|$text)" build='[0-9A-Za-z-]+'
  local pattern="^$number[.]$number[.]$number"
  pattern+="(-$pre([.]$pre)*)?"
  pattern+="([+]$build([.]$build)*)?$"
  [[ $version =~ $pattern ]] || fail "Invalid semantic version: $version"
}

# Inputs are validated. Split only the first hyphen and ignore build metadata.
version-is-newer() {
  local LC_ALL=C target=${1%%+*} current=${2%%+*} i x y
  local -a left right
  IFS=. read -r -a left <<< "${target/-/.}"
  IFS=. read -r -a right <<< "${current/-/.}"
  for ((i=0; i<${#left[@]} && i<${#right[@]}; i++)); do
    x=${left[i]}
    y=${right[i]}
    [[ $x != "$y" ]] || continue
    # Numeric identifiers precede text. Compare digit counts to avoid overflow.
    if [[ $x =~ ^[0-9]+$ ]]; then
      [[ $y =~ ^[0-9]+$ ]] || return 1
      if (( ${#x} != ${#y} )); then
        (( ${#x} > ${#y} ))
        return
      fi
    elif [[ $y =~ ^[0-9]+$ ]]; then
      return 0
    fi
    [[ $x > $y ]]
    return
  done
  # A stable release wins. Otherwise the longer prerelease wins a prefix tie.
  if (( i == 3 )); then
    (( ${#left[@]} == 3 && ${#right[@]} > 3 ))
  else
    (( ${#left[@]} > ${#right[@]} ))
  fi
}

check-version-newer() {
  local current
  if [[ ${1:-} == --current ]]; then
    current=${2-}
  else
    current=$(get-current-version "${1:-$PACKAGE_JSON}")
  fi
  check-version
  check-version "$current"
  version-is-newer "$VERSION" "$current" || fail "Version must be newer than $current"
  echo "Release $current -> $VERSION"
}

# --- Git checks ---

check-git-repo() {
  [[ $(git rev-parse --is-inside-work-tree) == true ]] || fail "Expected a Git working tree"
  [[ -z $(git rev-parse --show-prefix) ]] || fail "Place release.sh at the repository root"
}
check-git-branch() {
  BRANCH=$(git branch --show-current)
  [[ -n $BRANCH ]] || fail "Detached HEAD"
  [[ -z ${1:-} || $BRANCH == "$1" ]] || fail "Expected branch $1"
}
check-git-clean() {
  local status
  status=$(git status --porcelain)
  [[ -z $status ]] || fail "Commit or stash local changes first"
}
check-git-local-tag() {
  if git show-ref --verify --quiet "refs/tags/$TAG"; then fail "$TAG exists locally"; fi
}
check-git-remote-tag() {
  local result
  result=$(git ls-remote --tags "$REMOTE" "refs/tags/$TAG")
  [[ -z $result ]] || fail "$TAG exists on $REMOTE"
}
check-git-remote-branch() {
  local ref="refs/heads/$BRANCH" result
  result=$(git ls-remote --heads "$REMOTE" "$ref")
  [[ -n $result ]] || return 0
  git merge-base --is-ancestor "${result%%[[:space:]]*}" HEAD 2>/dev/null ||
    fail "Fetch and integrate $REMOTE/$BRANCH before releasing"
}
get-previous-tag() {
  local current
  current=$(get-current-version)
  if git show-ref --verify --quiet "refs/tags/v$current"; then echo "v$current"
  else git rev-parse --verify "refs/tags/$current" >/dev/null && echo "$current"; fi
}
get-previous-stable-tag() {
  git describe --tags --abbrev=0 --match 'v[0-9]*' --match '[0-9]*' --exclude '*-*' HEAD
}

# --- Execution and rollback ---
# Register tracked, clean files BEFORE changing them. Arbitrary build outputs
# are outside rollback. Use run for custom commands with side effects.
print-command() { printf '%q ' "$@"; printf '\n'; }
run() {
  print-command "$@"
  if ! $DRY_RUN; then "$@"; fi
}
run-in() ( cd "$1"; shift; run "$@" )

rollback() {
  local status=$?
  if [[ -n $RELEASE_HEAD && ${#RELEASE_FILES[@]} -gt 0 ]]; then
    if [[ $(git rev-parse HEAD) == "$RELEASE_HEAD" ]]; then
      git restore --source="$RELEASE_HEAD" --staged --worktree -- "${RELEASE_FILES[@]}"
      echo "Restored registered release files." >&2
    else
      echo "HEAD changed. Inspect the release files before retrying." >&2
    fi
  fi
  return "$status"
}
release-file() {
  local file=${1#./} existing
  [[ -f $file && ! -L $file ]] || fail "Expected regular file: $file"
  git ls-files --error-unmatch -- "$file" >/dev/null
  for existing in "${RELEASE_FILES[@]}"; do
    [[ $existing != "$file" ]] || return 0
  done
  git diff --quiet HEAD -- "$file" || fail "Local changes in $file"
  git diff --cached --quiet -- "$file" || fail "Staged changes in $file"
  if ! $DRY_RUN && [[ -z $RELEASE_HEAD ]]; then
    RELEASE_HEAD=$(git rev-parse HEAD)
    trap rollback EXIT
  fi
  RELEASE_FILES+=("$file")
  echo "Release file: $file"
}

# --- Manifest updates ---

# Render before writing so validation errors leave the original intact.
write-rendered() {
  local file=$1 content=$2
  if $DRY_RUN; then return; fi
  if [[ -z $(tail -c 1 "$file") ]]; then content+=$'\n'; fi
  if grep -q $'\r$' "$file"; then content=${content//$'\n'/$'\r\n'}; fi
  printf '%s' "$content" > "$file"
}

update-package-json() {
  local file=${1:-$PACKAGE_JSON} indent result
  local -a format=(-c)
  release-file "$file"
  indent=$(awk '/^[ \t]+"/ { print substr($0,1,index($0,"\"")-1); exit }' "$file")
  if [[ $indent == $'\t'* ]]; then
    format=(--tab)
  elif [[ -n $indent ]]; then
    format=(--indent "${#indent}")
  fi
  result=$(jq -es "${format[@]}" --arg version "$VERSION" '
    if length == 1 and (.[0].version | type == "string")
    then .[0] | .version = $version
    else error("Expected one package with a version string") end
  ' "$file")
  write-rendered "$file" "$result"
}

update-cargo-toml() {
  local file=${1:-./Cargo.toml} result
  release-file "$file"
  result=$(awk -v version="$VERSION" '
    { sub(/\r$/, "") }
    /^[ \t]*\[/ { active = /^[ \t]*\[(workspace\.)?package\][ \t]*(#.*)?$/ }
    active && /^[ \t]*version[ \t]*=/ {
      if (match($0, /"[^"]*"|\047[^\047]*\047/)) {
        $0 = substr($0,1,RSTART) version substr($0,RSTART+RLENGTH-1)
        count++
      }
    }
    { print }
    END { if (count != 1) exit 1 }
  ' "$file") || fail "Expected one quoted package or workspace version in $file"
  write-rendered "$file" "$result"
}
update-cargo-lock() {
  local file=${1:-./Cargo.lock}
  release-file "$file"
  run-in "$(dirname "$file")" cargo check
}

# --- Changelog ---
# Reference links keep their existing GitHub/GitLab URL. Inline links use
# set-repository or the remote URL and the previous stable tag.
check-changelog() { render-changelog check "${1:-$CHANGELOG}"; }
update-changelog() {
  local file=${1:-$CHANGELOG}
  release-file "$file"
  render-changelog update "$file"
}
render-changelog() {
  local mode=$1 file=$2 repo=$REPOSITORY base=
  if ! grep -q '^\[Unreleased\]:' "$file"; then
    if [[ -z $repo ]]; then repo=$(git remote get-url "$REMOTE"); fi
    base=$(get-previous-stable-tag)
  fi
  local result today compare=/compare/
  today=$(date -u +%F)
  case $repo in
    git@*:*) repo=${repo#git@}; repo="https://${repo/://}" ;;
    ssh://git@*) repo="https://${repo#ssh://git@}" ;;
  esac
  repo=${repo%/}
  repo=${repo%.git}
  if [[ $repo == *gitlab* ]]; then compare=/-/compare/; fi
  result=$(awk -v version="$VERSION" -v date="$today" -v base="$base" \
    -v url="$repo$compare" -v preview="$DRY_RUN" '
    function fail(message) { print message > "/dev/stderr"; exit 1 }
    {
      sub(/\r$/, "")
      lines[NR]=$0
      if (/^## \[Unreleased\]( - ReleaseDate)?[ \t]*$/) { start=NR; headers++ }
      else if (start && !stop && /^(## |<!-- next-url -->|\[Unreleased\]:)/) stop=NR
      if (index($0, "## [" version "]") == 1) duplicate=1
      if (/<!-- new release -->/) marker=NR
      if (/<!-- next-header -->/) header=NR
      if (/<!-- next-url -->/) links=NR
      if (/^\[Unreleased\]: [^ ]+\/compare\/[^ ]+[.][.][.]HEAD[ \t]*$/) {
        link=NR; count++
      }
    }
    END {
      if (headers != 1) fail("Expected one Unreleased heading")
      if (duplicate) fail("Duplicate changelog version")
      if (!stop) stop=NR+1
      first=start+1; last=stop-1
      while (first<=last && lines[first] ~ /^[ \t]*$/) first++
      while (last>=first && lines[last] ~ /^[ \t]*$/) last--
      if (first>last) fail("Add Unreleased notes")
      title="## [" version "]"
      if (base != "") {
        if (!marker || marker>=start) fail("Missing new release marker")
        if (url !~ /^https?:\/\//) fail("Set repository URL with set-repository")
        title=title "(" url base "...v" version ") (" date ")"
      } else {
        if (!header || header>=start || links<stop) fail("Missing changelog markers")
        if (count!=1 || link<stop) fail("Expected one Unreleased comparison link")
        previous=lines[link]
        sub(/^\[Unreleased\]: /,"",previous)
        sub(/[.][.][.]HEAD[ \t]*$/,"",previous)
        root=previous
        sub(/\/compare\/[^/]+$/, "/compare/",root)
        lines[link]="[Unreleased]: " root "v" version "...HEAD\n[" version "]: " previous "...v" version
        title=title " - " date
      }
      if (preview!="true") {
        for (i=1;i<=start;i++) print lines[i]
        print ""
      }
      print title "\n"
      for (i=first;i<=last;i++) print lines[i]
      if (preview!="true" && stop<=NR) {
        print ""
        for (i=stop;i<=NR;i++) print lines[i]
      }
    }
  ' "$file")
  if [[ $mode == update ]]; then
    if $DRY_RUN; then printf '%s\n' "$result"
    else write-rendered "$file" "$result"; fi
  fi
}

# --- Commit, tag and push ---

check-git-diff() { git diff --check HEAD -- "${RELEASE_FILES[@]}"; }
commit-release() {
  [[ ${#RELEASE_FILES[@]} -gt 0 ]] || fail "No release files registered"
  if ! $DRY_RUN; then
    [[ $(git rev-parse HEAD) == "$RELEASE_HEAD" ]] || fail "HEAD changed"
    check-git-diff
  fi
  run git commit --only -m "${1:-version $TAG}" -- "${RELEASE_FILES[@]}"
  trap - EXIT
  RELEASE_COMMIT=$(git rev-parse HEAD)
}
tag-release() {
  local message=${1:-$TAG}
  [[ -n $RELEASE_COMMIT ]] || fail "Call commit-release first"
  if $DRY_RUN; then print-command git tag -a "$TAG" -m "$message"; return; fi
  if ! git tag -a "$TAG" "$RELEASE_COMMIT" -m "$message"; then
    echo "Commit created. Retry tagging with:" >&2
    print-command git tag -a "$TAG" "$RELEASE_COMMIT" -m "$message" >&2
    exit 1
  fi
}
push-release() {
  local cmd=(git push --atomic "$REMOTE" "refs/heads/$BRANCH" "refs/tags/$TAG")
  if $PUSH; then run "${cmd[@]}"
  else echo "To push:"; print-command "${cmd[@]}"; fi
}
print-npm-publish() {
  local channel=latest
  if is-prerelease; then channel=next; fi
  echo "To publish from $(dirname "$PACKAGE_JSON"):"
  print-command npm publish --tag "$channel" "$@"
}

# --- PROJECT ----------------------------------------------------------------
parse-args "$@"

check-version-newer
check-git-repo
check-git-branch main
check-git-clean
check-git-local-tag
check-git-remote-tag
check-git-remote-branch

if is-stable; then
  update-changelog
fi
update-package-json

run pnpm run typecheck
run pnpm test
run pnpm run build
run pnpm run test:artifact

commit-release
tag-release
push-release
