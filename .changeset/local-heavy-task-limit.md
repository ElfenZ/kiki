---
"@kiki/cli": minor
---

Add an opt-in per-service limit on how many local builds and tests run at once. Turn on `[local_heavy_tasks]` in config.toml or Settings → Models → Defaults → Concurrency limits; a matching `Bash` command then waits as a queued task you can cancel.
