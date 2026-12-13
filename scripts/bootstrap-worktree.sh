#!/bin/sh
# Populate a refAInery worktree so its tests can run.
#
# Two things stop a fresh `git worktree add` from being testable:
#
#   1. Submodule pins are frequently commits that exist only on this machine.
#      `git submodule update --init` clones from GitHub and dies with
#      "not our ref <sha>" when the pinned commit was never pushed. This script
#      seeds each pin from the sibling checkout in the main worktree first, so
#      an unpushed pin resolves locally and the network is only a fallback.
#
#   2. node_modules is untracked, so a new worktree starts without it. Each
#      component gets its own `npm ci`. Do not symlink node_modules between
#      worktrees: two agents would then resolve one tree and race on it.
#
# Usage:
#   scripts/bootstrap-worktree.sh [WORKTREE]   # default: current directory
#
# Idempotent: safe to re-run after pulling or changing pins.

set -eu

target=$(CDPATH= cd -- "${1:-.}" && pwd)
cd "$target"

if [ ! -f .gitmodules ]; then
    echo "bootstrap: $target is not a refAInery umbrella checkout" >&2
    exit 1
fi

# The main worktree holds a populated checkout of every submodule; use it as
# the seed source so local-only pins resolve without touching the network.
common_dir=$(git rev-parse --git-common-dir)
main_worktree=$(CDPATH= cd -- "$common_dir/.." && pwd)

# Components that ship dependencies and therefore need node_modules.
needs_install() {
    [ -f "$1/package.json" ] && [ -f "$1/package-lock.json" ]
}

# A submodule counts as initialized only when it owns a .git entry. `git -C`
# cannot be used for this test: from an empty directory it walks up and finds
# the superproject, which would make an uninitialized submodule look ready.
initialized() {
    [ -e "$1/.git" ]
}

init_submodule() {
    name=$1
    path=$2
    abs="$target/$path"
    pinned=$(git ls-tree HEAD -- "$path" | awk '{print $3}')

    if [ -z "$pinned" ]; then
        echo "bootstrap: $path is not pinned in HEAD; skipping" >&2
        return 0
    fi

    current=none
    if initialized "$path"; then
        current=$(git -C "$path" rev-parse HEAD 2>/dev/null || echo none)
    fi
    if [ "$current" = "$pinned" ]; then
        echo "bootstrap: $name already at $(printf '%.7s' "$pinned")"
        return 0
    fi

    seed="$main_worktree/$path"
    have_seed=no
    [ -d "$seed/.git" ] || [ -f "$seed/.git" ] && have_seed=yes

    # Let git own the submodule gitdir. Cloning by hand into "$path/.git" makes
    # that directory the working tree instead, after which `git -C "$path"`
    # finds no gitdir and escalates to the superproject — which would check a
    # submodule commit out over the whole worktree. Never do that here.
    # protocol.file.allow is off by default for submodule clones; a local seed
    # is a file:// transport and would otherwise be refused.
    if ! initialized "$path"; then
        if [ "$have_seed" = yes ]; then
            git -c protocol.file.allow=always \
                -c "submodule.$name.url=$seed" \
                submodule update --init -- "$path" ||
                git submodule update --init -- "$path" || true
        else
            git submodule update --init -- "$path" || true
        fi
    fi

    # Refuse to continue unless "$path" really is its own repository.
    if ! initialized "$path"; then
        echo "bootstrap: $name has no git dir; not touching the superproject" >&2
        return 1
    fi
    toplevel=$(git -C "$path" rev-parse --show-toplevel 2>/dev/null || echo none)
    if [ "$toplevel" != "$abs" ]; then
        echo "bootstrap: $name resolves to $toplevel, expected $abs" >&2
        echo "bootstrap: aborting rather than checking out into another repo" >&2
        return 1
    fi

    if ! git -C "$path" cat-file -e "$pinned^{commit}" 2>/dev/null; then
        if [ "$have_seed" = yes ] &&
           git -C "$path" -c protocol.file.allow=always \
               fetch --quiet "$seed" "$pinned" 2>/dev/null; then
            :
        elif git -C "$path" fetch --quiet origin "$pinned" 2>/dev/null; then
            :
        else
            echo "bootstrap: $name pin $(printf '%.7s' "$pinned") is neither local nor on the remote" >&2
            echo "bootstrap: push it from $seed, or pin a commit that exists" >&2
            return 1
        fi
    fi

    git -C "$path" checkout --quiet --detach "$pinned"

    # Cloning from the seed leaves origin pointing at the main checkout, so a
    # push from this worktree would land in the main working copy. Restore the
    # declared remote; the pin is already local, so nothing is lost.
    remote=$(git config -f .gitmodules --get "submodule.$name.url" || true)
    if [ -n "$remote" ]; then
        git -C "$path" remote set-url origin "$remote" 2>/dev/null || true
    fi

    echo "bootstrap: $name at $(git -C "$path" rev-parse --short HEAD)"
}

git config -f .gitmodules --get-regexp '^submodule\.[^.]*\.path$' |
    sed 's/^submodule\.\([^.]*\)\.path[[:space:]]*/\1 /' |
    while read -r name path; do
        init_submodule "$name" "$path" || exit 1
    done

for component in refAInery-floor refAInery-noc refAInery-mess; do
    needs_install "$component" || continue
    if [ -d "$component/node_modules" ]; then
        echo "bootstrap: $component already has node_modules"
    else
        echo "bootstrap: npm ci in $component"
        (cd "$component" && npm ci --ignore-scripts --no-audit --no-fund >/dev/null)
    fi
done

echo "bootstrap: done"