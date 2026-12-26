# UI.8 actual-runtime verification

This directory contains 17 route-group scenarios and a prepared Chrome CDP smoke runner. It is not imported by production source. It does not enable readiness, mock Auth or supply a Backend contract.

Lightweight preparation:

```powershell
node apps/web/verification/run-ui8-browser.mjs --plan
node --check apps/web/verification/run-ui8-browser.mjs
```

Actual execution requires Tech Lead's heavy-window transfer, an isolated governed Backend/PG17/SMTP runtime and an explicitly approved QA-ready frontend candidate. All current route groups remain locked; `--run` refuses locked groups. A source change from `locked` to `qa-ready` requires Tech Lead authorization. Real Auth/session/role guards remain mandatory, including in Vite `--mode qa`.

Use a private JSON handoff file outside Git containing:

- `origin`: loopback Web origin; `backendHead`: exact runtime SHA.
- `chromeExecutable`: installed Chrome path; `qaModeConfirmed: true` only for a QA-mode candidate.
- `groups`: explicitly authorized subset of the 17 scenario keys.
- `candidateKind: "tv2-candidate"` for the isolated PR #71 candidate.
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

Run the same command separately from the main and TV2 candidate. The runner records candidate and Backend SHAs. It uses the existing installed `ws` verification module and never installs dependencies. Each disposable identity logs in through the actual form in a fresh browser profile. The runner records whether an Authorization header existed, never its value. It does not copy the private configuration, cookies, tokens or QR payloads into evidence. Only its own transient browser profile is removed after Chrome exits; database fixtures and evidence are retained.

The isolated member candidate also includes TV5 PR #79 (`bdfd7345`) and #80 (`d6c6379e`). Payment Mock reuses TV5 UI without transports until the Core public proxy is officially confirmed. Reports uses one TV5 page/query pipeline for both protected routes; runtime validation must include empty-period filters and session/token changes. Member snapshots and TV1 compatibility patches are recorded in separate commits. Their presence does not activate any readiness group.

The runner is prepared and syntax/plan checked only. It has not been run against the next Backend candidate. `ROUTE_SMOKE_PASS` covers direct route entry, expected heading, simple horizontal overflow, anonymous/wrong-role boundaries and screenshots at 1440px. It does not establish business-flow or cross-cluster authorization acceptance. Those remain explicitly `NOT RUN` and follow the `checks` attached to every scenario.

Before final acceptance also perform real register/email verification, refresh/logout and session A→B transitions; Manager A + Staff B access to both clusters; Reports date/empty-period/404 checks; disposable CRUD/check-in actions; customer SeatMap→Checkout→public Payment→Ticket; mobile/keyboard/Light/Dark/text-scale checks. Payment actions wait for the official Core proxy. Never invoke internal Payment APIs or put demoGrant/service credentials in the browser. A successful route smoke cannot waive any of these checks.
