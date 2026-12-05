# Working on refAInery

Read the component's `AGENTS.md` before making changes. FLOOR owns managed jobs; NOC is the web/CLI frontend and module hub.

## Restarting from a managed Pi job

`REFAINERY_FLOOR=1` marks a managed FLOOR Pi RPC worker and is inherited by its tools. Check it with `test "${REFAINERY_FLOOR:-}" = 1`. It is a runtime hint, not proof of authorization.

- Finish writing changes and run the relevant tests **before** restarting. Save any notes needed to pick up the work. Restart only the component you changed, and only when the user authorized interrupting active work. The first upgrade to recovery support must wait until the old FLOOR is idle: it cannot checkpoint itself for recovery.
- For an authorized FLOOR restart from a managed job, use `systemctl --user --no-block restart refainery-native.service`. The restart must be queued by systemd, not by a shell that needs to stay alive. Expect Pi and the tool issuing the restart to be terminated. Verify the unit and the changed behavior **after** the job resumes, not in the same shell command.
- **Do not stop or kill FLOOR or the refAInery target from a managed job.** A stop kills your worker and leaves no coordinator to continue it. Do not cancel or resubmit the current goal to restart the service. After a restart, inspect actual state before retrying any tool that did not return a result; it may already have changed something.
- For NOC-only changes use `systemctl --user restart refainery-noc.service`. Managed jobs keep running while NOC reconnects. A restart of both services needs FLOOR recovery, just like a FLOOR-only restart.

FLOOR resumes compatible managed jobs from their saved run and Pi history. It does not resume at the exact instruction inside an interrupted tool or guarantee exactly-once external effects. Cancelled jobs and jobs whose saved state cannot be verified are not continued.
