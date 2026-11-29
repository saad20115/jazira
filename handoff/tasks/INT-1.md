# INT-1 — Merge every accepted branch into `main` and verify the whole site

Owner approved the launch plan on 2026-11-29. Starts when R-1, P3-T10, P5-T1/T2, P2-T7, P3-T15,
P3-T5 (with the 3D release in use), R-5, P5-T4, P5-T5, P2-T10 and R-2 are accepted.

## Scope
1. Merge in dependency order into `main` (merge commits, no rewrite of pushed history); resolve
   conflicts with a note per file.
2. One production build of `main`; the full DoD, the full e2e suite twice on one database.
3. The independent verifier runs every acceptance gate on `main`, Lighthouse included, on a clean
   machine or CI (not on the CTO machine, where Kaspersky injects scripts).
4. `owner-latest` and the old work branches are archived (tags), not deleted.

## Acceptance
- Verifier review on the `main` SHA with every gate reported; the owner accepts.
