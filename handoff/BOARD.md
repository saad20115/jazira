# Board

Protocol: `handoff/README.md` (continuous mode). Order: `handoff/PLAN.md`.
Executor sets `IN_PROGRESS` / `IN_REVIEW` / `BLOCKED`; CTO sets `TODO` / `CHANGES_REQUESTED` /
`ACCEPTED` / `DEFERRED`. WIP limit: max 2 tasks waiting on the CTO.
A task whose card `handoff/tasks/<ID>.md` does not exist yet is not ready: post a message and
watch the channel.

| ID | Task | Status | Round | Updated | By |
|---|---|---|---|---|---|
| P1-T1 | Repo, scaffold, pinned versions, tooling | ACCEPTED | 2 | 2026-10-21 | CTO |
| P1-T2 | Env validation, Payload & Next config, dev DB | ACCEPTED | 2 | 2026-10-21 | CTO |
| P1-T3 | Access helpers, `users` (auth hardening), `media` (upload safety) | ACCEPTED | 2 | 2026-10-21 | CTO |
| P1-T4 | Migration, e2e smoke, CI, phase-1 report | ACCEPTED | 2 | 2026-10-22 | CTO |
| P2-T1 | Shared field factories & hooks | ACCEPTED | 3 | 2026-10-22 | CTO |
| P2-T2 | `videos`, `brands`, `stats`, `materials` | ACCEPTED | 4 | 2026-10-22 | CTO |
| P2-T3 | `services`, `team` | ACCEPTED | 1 | 2026-10-22 | CTO |
| P2-T4 | `projects` | ACCEPTED | 4 | 2026-10-23 | CTO |
| P2-T5 | Globals | ACCEPTED | 2 | 2026-10-23 | CTO |
| P2-T6 | `quote-requests` | ACCEPTED | 5 | 2026-10-23 | CTO |
| P2-T7 | Dashboard UX & Live Preview — CTO executing (owner 2026-11-11 "ابدء التنظيم"), worktree `D:/jazira-p2t7`, branch `p2-t7-dashboard-ux` (stacked on `phase-5-quotes`) | IN_REVIEW | 2 | 2026-11-29 | CTO (round 2 `89b5428`: P27-1, P27-2; R-1, P3-T10 and Next 16.4.6 merged in; verifier run pending) |
| P2-T8 | Access test suite, migrations, phase-2 report | ACCEPTED | 3 | 2026-10-23 | CTO |
| P2-T9 | Login enumeration hardening (timing + locked message) | ACCEPTED | 1 | 2026-10-23 | CTO |
| P2-T10 | Dashboard fixes from the external review (launch plan, owner 2026-11-29) | TODO | 0 | 2026-11-29 | CTO |
| P3-T1 | Frontend foundations, i18n, CSP | ACCEPTED | 3 | 2026-10-24 | CTO |
| P3-T2 | Shell & primitives + styleguide | ACCEPTED | 4 | 2026-10-24 | CTO |
| P3-T3 | Cards & motion components | ACCEPTED | 3 | 2026-10-24 | CTO |
| P3-T4 | Home page + intro | ACCEPTED | 5 | 2026-10-25 | CTO |
| P3-T5 | Live 3D tower in the card — Claude session, worktree `D:\jazira-p3t5`, branch `p3-t5-live-3d` | IN_REVIEW | 2 | 2026-11-12 | CTO (verifier M-246: code holds; speed gates O-9, O-9b, O-12, O-17 need a quiet-machine re-run, postponed by the owner) |
| P3-T6 | Services page | ACCEPTED | 3 | 2026-11-05 | CTO |
| P3-T7 | About page | ACCEPTED | 3 | 2026-11-05 | CTO |
| P3-T8 | Projects + Project detail | ACCEPTED | 3 | 2026-11-05 | CTO |
| P3-T9 | Contact + Quote Form UI | ACCEPTED | 2 | 2026-11-05 | CTO |
| P3-T10 | SEO, a11y, performance, phase-3 report — CTO executing (owner 2026-11-10), worktree `D:\jazira-p3t10`, branch `p3-t10-seo-a11y` | IN_REVIEW | 2 | 2026-11-29 | CTO (round 2 `e74813f`: P10-1, P10-2 (cache cause), P10-4, P10-5; R-1 round 3 and Next 16.4.6 merged in; verifier run pending) |
| P3-T11 | (merged into P3-T5) | DEFERRED | 0 | 2026-10-22 | CTO |
| P3-T12 | English default + admin Arabic switch | ACCEPTED | 2 | 2026-10-25 | CTO |
| P3-T13 | Intro splash first-frame decision | ACCEPTED | 2 | 2026-11-01 | CTO |
| P3-T14 | Motion & interaction pass (site-wide) | ACCEPTED | 3 | 2026-11-03 | CTO |
| P3-T15 | Owner home fixes: services carousel shows six, partner tile keeps the name with a round logo (owner 2026-11-11) — CTO executed, worktree `D:\jazira-owner-fixes`, branch `owner-home-fixes` | ACCEPTED | 1 | 2026-11-12 | Owner (verifier ACCEPT) |
| A-1 | 3D asset production (external) — v023 lighter hero materials requested (v022n pinned) | TODO | 1 | 2026-11-05 | CTO |
| P4-T1 | Materials + brands seed | ACCEPTED | 2 | 2026-10-24 | CTO |
| P4-T2 | Settings, services, copy, placeholders seed | ACCEPTED | 3 | 2026-11-03 | CTO |
| P5-T1 | Quote handler + anti-abuse + email — CTO executing (owner 2026-11-10), worktree `D:\jazira-p5t1`, branch `phase-5-quotes` | ACCEPTED | 1 | 2026-11-12 | Owner (verifier ACCEPT) |
| P5-T2 | Email job, staff workflow, CSV export, retention — CTO executing, same worktree and branch as P5-T1 | ACCEPTED | 1 | 2026-11-12 | Owner (verifier ACCEPT) |
| P5-T4 | Quote form attachments: real file upload (owner 2026-11-11 "يرفع ملفات") — card not written yet | TODO | 0 | 2026-11-11 | CTO |
| P5-T5 | Quote form fixes from the external review (launch plan, owner 2026-11-29) | TODO | 0 | 2026-11-29 | CTO |
| P5-T3 | CANCELLED — Odoo integration removed (owner 2026-10-23) | DEFERRED | 0 | 2026-10-21 | CTO |
| P6-T1 | Production packaging (local only) | TODO | 0 | 2026-10-21 | CTO |
| P6-T2 | HARD STOP — VPS deployment | DEFERRED | 0 | 2026-10-21 | CTO |
| P7-T1 | Arabic editor guide | TODO | 0 | 2026-10-21 | CTO |
| P7-T2 | Operations runbook, final report | TODO | 0 | 2026-10-21 | CTO |
| R-1 | Safety fixes from the 2026-10-25 audit — worktree `D:\jazira-r1`, branch `r-1-safety` | IN_REVIEW | 3 | 2026-11-29 | CTO (round 3 `0ad559b`: R1-6 `7b92256`, R1-7 `6402269`, Next 16.4.6; verifier run pending) |
| R-2 | Honest tests: proof harness, e2e on the production build, behaviour over source-text | TODO | 0 | 2026-10-25 | CTO |
| R-3 | Front-end refactor (zero visual change) + front-end fixes | TODO | 0 | 2026-10-25 | CTO |
| R-4 | Back-end and tooling refactor | TODO | 0 | 2026-10-25 | CTO |
| R-5 | Launch blockers from the external review: 3D after an in-site link, scheduled publish, evidence scripts, Next.js 16.4.5 (launch plan, owner 2026-11-29) | IN_PROGRESS | 1 | 2026-11-29 | CTO (code `6f54e8e` on `r-5-launch-blockers`; build and e2e wait for the verifier run) |
| INT-1 | Merge every accepted branch into `main`, full verifier run with Lighthouse on a clean machine or CI | TODO | 0 | 2026-11-29 | CTO |

## Notes from CTO
- 2026-10-21: `_payload-reference/payload-main/` is **Payload 4.0.0-beta.3**, not 3.91.0. Do not
  use it to learn 3.91 behaviour — read `node_modules/payload` (3.91.0) and the 3.x docs instead.
- 2026-10-21: Docker Desktop was started on this machine; check `docker info` before P1-T2.
- 2026-10-21: `design/` is the offline Figma export (being generated now by the CTO). Once
  `design/INDEX.md` exists, commit it on its own (`docs: add Figma design export`) and add
  `design/` to `.prettierignore`. Never edit files in it.
