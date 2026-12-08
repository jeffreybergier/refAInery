# Working on refAInery

Read the component's `AGENTS.md` before making changes. FLOOR owns managed jobs; NOC is the web/CLI frontend and module hub.

## Working in a worktree

Several agents working on refAInery and its submodules at once each need their
own checkout, so that one does not move a submodule pin under another.
Create a worktree from the umbrella, then seed it:

```
git worktree add ../refainery-<topic> -b <topic>
scripts/bootstrap-worktree.sh ../refainery-<topic>
```

The script resolves each submodule pin from the main checkout, so it works even when the pinned commit is not yet pushed, and installs dependencies. It is idempotent. Plain `git submodule update --init` only succeeds once every pin exists on the remote.

A submodule pin is a bare commit SHA recorded by the umbrella, not a branch and not a directory listing. Two consequences:

- `git submodule update` moves a checkout **to** the recorded pin. It does not fetch newer work, and it will silently discard the commit a directory currently sits on.
- Recording a new pin is a commit of its own (`git add <submodule>` in the umbrella). Skip it and every fresh worktree quietly tests the older commit while your checkout runs a newer one.

Cross-repo tests need `refAInery-noc` beside `refAInery-floor`, so never bootstrap a lone component checkout when the integration suites matter.

## Testing a change

From the umbrella, one command runs every suite:

```
scripts/test-all.mjs              # floor tests, noc tests, types
scripts/test-all.mjs --with-host  # adds the host Pi suite
scripts/test-all.mjs --with-spec  # adds requirements traceability
```

It runs each suite against a `.test-env/` directory inside the checkout rather than your real XDG directories, so two checkouts can be tested at the same time, and it fails on any skipped test. Suites whose runtime is missing are reported as "not run", never as a pass.

Nothing here needs a container runtime. `--with-spec` runs StrictDoc from a host install when one is present and falls back to the `refainery-spec:pilot` image otherwise; it prints which one it used. Nothing else in the project uses containers, but traceability is still a live CI gate on FLOOR pull requests, so check it locally before opening one.

Per component, and worth running on its own while iterating:

```
cd refAInery-floor && npm test
cd refAInery-noc && npm test
```

FLOOR's cross-repo tests need the NOC checkout beside them. With the sibling genuinely absent they skip and warn; with the directory present but empty — an unbootstrapped worktree — they fail, because a run that dropped every one of them would otherwise report success. Treat any nonzero `skipped` count as something to explain before trusting a green run.

Both systemd units hardcode `WorkingDirectory` to the main checkout, so `systemctl --user restart refainery-native` from a worktree restarts the main checkout's code, not yours. It will not validate your change and it interrupts whoever the service belongs to. Verify worktree changes with tests, not by restarting a service.

## Restarting from a managed Pi job

`REFAINERY_FLOOR=1` marks a managed FLOOR Pi RPC worker and is inherited by its tools. Check it with `test "${REFAINERY_FLOOR:-}" = 1`. It is a runtime hint, not proof of authorization.

- Finish writing changes and run the relevant tests **before** restarting. Save any notes needed to pick up the work. Restart only the component you changed, and only when the user authorized interrupting active work. The first upgrade to recovery support must wait until the old FLOOR is idle: it cannot checkpoint itself for recovery.
- For an authorized FLOOR restart from a managed job, use `systemctl --user --no-block restart refainery-native.service`. The restart must be queued by systemd, not by a shell that needs to stay alive. Expect Pi and the tool issuing the restart to be terminated. Verify the unit and the changed behavior **after** the job resumes, not in the same shell command.
- **Do not stop or kill FLOOR or the refAInery target from a managed job.** A stop kills your worker and leaves no coordinator to continue it. Do not cancel or resubmit the current goal to restart the service. After a restart, inspect actual state before retrying any tool that did not return a result; it may already have changed something.
- For NOC-only changes use `systemctl --user restart refainery-noc.service`. Managed jobs keep running while NOC reconnects. A restart of both services needs FLOOR recovery, just like a FLOOR-only restart.

FLOOR resumes compatible managed jobs from their saved run and Pi history. It does not resume at the exact instruction inside an interrupted tool or guarantee exactly-once external effects. Cancelled jobs and jobs whose saved state cannot be verified are not continued.
