# refAInery

Umbrella repository for refAInery: a local coordinator for Pi agents. Submit a
goal to a configured root agent, cancel active work, and inspect native Pi
sessions. Node owns the durable SQLite queue and workflow receipts; the
installed `pi --mode rpc` process handles model and tool execution for each
agent.

FLOOR, NOC, MESS, the requirements and the Foundry SDL2 client live in Git
submodules, each developed and released in its own repository.

| Path | Component | Repository |
| --- | --- | --- |
| `refAInery-floor/` | `FLOOR` — the factory floor: the running app checkout | [jeffreybergier/refAInery-floor](https://github.com/jeffreybergier/refAInery-floor) |
| `refAInery-noc/` | NOC — client endpoint, legacy web UI and module hub | [jeffreybergier/refAInery-noc](https://github.com/jeffreybergier/refAInery-noc) |
| `refAInery-mess/` | MESS — messages and mail | [jeffreybergier/refAInery-mess](https://github.com/jeffreybergier/refAInery-mess) |
| `refAInery-helm/` | Helm — the Foundry SDL2 client preview (iOS and WASM) | [jeffreybergier/refAInery-helm](https://github.com/jeffreybergier/refAInery-helm) |
| `refAInery-spec/` | The StrictDoc specification, requirements and traceability tooling | [jeffreybergier/refAInery-spec](https://github.com/jeffreybergier/refAInery-spec) |

## Clone

```sh
git clone --recurse-submodules git@github.com:jeffreybergier/refAInery.git
```

An existing clone: `git submodule update --init --recursive`. For local worktree
pins that haven't been pushed, use `scripts/bootstrap-worktree.sh` as described
in [AGENTS.md](AGENTS.md). Each submodule keeps its own branch and remotes;
advance a pointer here only after pushing that submodule.

## Layout

```
refAInery/
├── refAInery-floor/     submodule: the app (source/, tests/, examples/systemd/)
├── refAInery-noc/       submodule: web/API and module hub
├── refAInery-mess/      submodule: chats and mail
├── refAInery-helm/      submodule: Foundry SDL2 client (source/, scripts/, docs/)
├── refAInery-spec/      submodule: requirements, ./check, generated out/ reports
└── workspace-archive/   retired scratch directories, if any (untracked)
```

Managed Pi sessions start in the directory configured as `defaultWorkingDirectory`
in `host.json`, rather than in per-request scratch directories. Coordinator
configuration lives in `~/.config/refainery/` (override with `REFAINERY_CONFIG_DIR`)
and durable state in `~/.local/state/refainery/`.

## Check traceability

From `refAInery-spec/`:

```sh
./check
```

It uses a StrictDoc installed on the host when one is on `PATH`
(`pipx install strictdoc==0.30.1`), and otherwise falls back to a container you
build with `podman build -f Containerfile -t refainery-spec:pilot .`. Either
way it prints which one it used.

`refAInery-spec/components.json` points the `FLOOR` component at
`../refAInery-floor`. Each repository also runs the same trace check on pull
requests against the other repository's default branch.

## Run

The app is driven by user-scoped systemd units (`refainery-native.service`,
`refainery-start@.service`), which run from `refAInery-floor/` and publish on
`127.0.0.1:8000`. See `refAInery-floor/examples/systemd/`.
