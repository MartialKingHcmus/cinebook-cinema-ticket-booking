# UI.8 actual-runtime verification

This directory contains 17 route-group scenarios and a Chrome CDP **route-smoke-only** runner. It is not imported by production source. It does not mock Auth or supply a Backend contract.

Lightweight preparation:

```powershell
node apps/web/verification/run-ui8-browser.mjs --plan
node --check apps/web/verification/run-ui8-browser.mjs
```

At candidate HEAD `240647ceb8168efaf4abe44064d6775727f7e990`, Tech Lead marked all 17 readiness groups accepted. That release-readiness decision is separate from this runner's evidence and never disables Auth, session or server-side authorization. The runner refuses groups whose runtime readiness is `locked`; a source change from `locked` to `qa-ready` requires Tech Lead authorization. Real Auth/session/role guards remain mandatory, including in Vite `--mode qa`.

Use a private JSON handoff file outside Git containing:

- `origin`: loopback Web origin; `backendHead`: exact runtime SHA.
- `chromeExecutable`: installed Chrome path; `qaModeConfirmed: true` only for a QA-mode candidate.
- `groups`: explicitly authorized subset of the 17 scenario keys.
- `candidateKind: "tv2-candidate"` to select the four TV2 scenarios on a QA build containing PR #71.
- `accounts`: disposable `customer`, `admin`, `manager`, `staff` objects with `email` and `password`. Use the Backend handoff; do not infer roles or cluster assignments.
- `resources.showtimeId` and `resources.movieTitle`: a real published showtime and its title from the disposable runtime.
- `expectedHeadings` is optional: source-derived heading prefixes for all 17 groups are already included. Override only for a reviewed source change; generic Not Found/error headings must never be accepted.

After authorization:

```powershell
$env:CINEBOOK_HEAVY_WINDOW = 'agent-b'
$env:CINEBOOK_E2E_CONFIG = '<private-runtime-handoff-json>'
$env:CINEBOOK_E2E_OUTPUT = '<evidence-directory-outside-git>'
node apps/web/verification/run-ui8-browser.mjs --run
```

Run from the verified integrated checkout. The runner records candidate and Backend SHAs. It uses the existing installed `ws` verification module and never installs dependencies. Each disposable identity logs in through the actual form in a fresh browser profile. The runner records whether an Authorization header existed, never its value. It does not copy the private configuration, cookies, tokens or QR payloads into evidence. Only its own transient browser profile is removed after Chrome exits; database fixtures and evidence are retained.

The integrated candidate includes the TV2 routes, TV5 Reports and Core public mock-payment proxy. Keep the original TV2 scenario configuration key when running those four groups. Guest proof belongs in the POST body.

The runner's `--plan` output is planning data, not a test result. For each persona it checks direct route entry, expected heading, simple horizontal overflow, anonymous/wrong-role **route entry** behavior and a screenshot at 1440px. A `ROUTE_SMOKE_PASS` is only this route-level result. It is not a business-flow E2E and does not prove API denial, ownership or cross-cluster scope. Results label `businessFlow` and `clusterScopeAuthorization` as `NOT RUN`; the `checks` attached to each scenario are the work still needed for those separate gates.

Evidence must name the exact Frontend and Backend SHAs, runtime, command and environment. Do not transfer a route-smoke result to another candidate or infer that the scenario's listed business checks ran. Mobile, keyboard, Light/Dark, text scale, CRUD, booking/payment, check-in and cluster-scope evidence are separate gates unless a result artifact explicitly records those actions.

Before final acceptance also perform real register/email verification, refresh/logout and session A→B transitions; Manager A + Staff B access to both clusters; Reports date/empty-period/404 checks; disposable CRUD/check-in actions; customer SeatMap→Checkout→public Payment→Ticket; mobile/keyboard/Light/Dark/text-scale checks. Payment actions use only the Core public proxy. Never invoke internal Payment APIs or put demoGrant/service credentials in the browser. A successful route smoke cannot waive any of these checks.
