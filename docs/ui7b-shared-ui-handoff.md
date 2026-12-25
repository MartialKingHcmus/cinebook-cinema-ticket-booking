# UI.7B — Shared UI handoff

Status: UI.7B.1 targeted remediation is accepted. This shared UI publication candidate is based on PR #53 merge commit `dac8b5c38e85a712a7d2003623a4cff1c224083e`; its APIs remain an unpublished local candidate until this PR passes review and CI. No verified freeze or publication is claimed. `DESIGN.md` remains canonical. TV1 owns shared component contracts; feature owners keep their feature code and behavior.

## What is available

The source adds `Select`, `Checkbox`, `Table` primitives, `Pagination`, `ConfirmDialog`, and `Skeleton`. They reuse the existing token map, `Button`, and native `Dialog`. No package was added. Admin user management is the first consumer of the new Select, Checkbox, Table, and Pagination. Its cluster assignment editor uses the existing replace-set contract and accepts UUIDs supplied by an existing trusted workflow; it does not look up or create clusters because the current Auth contract has no cluster catalogue endpoint.

The interactive showcase is available only in development at `/__dev/shared-ui`. It is not a production navigation item and is not an acceptance substitute for a feature screen.

## Imports and contracts

Imports below are relative to a feature file in `apps/web/src/features/<feature>/`.

```jsx
import { Select, Checkbox } from '../../components/ui/fields.jsx';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Skeleton } from '../../components/ui/skeleton.jsx';
```

### Select

`Select` uses the shared `Field` wrapper and native `<select>`. It accepts `label`, `id`, `description`, `error`, `className`, the normal select attributes, and either `children` or `options` (`{ value, label, disabled? }`). Use a controlled `value` and `onChange` when the value coordinates a form or shareable filter. The visible label is required for product use; helper/error text is linked through `aria-describedby` and invalid input sets `aria-invalid`.

```jsx
<Select
  label="Trạng thái"
  value={status}
  onChange={(event) => setStatus(event.target.value)}
  options={[
    { value: '', label: 'Tất cả' },
    { value: 'ACTIVE', label: 'Đang hoạt động' },
  ]}
/>
```

### Checkbox

`Checkbox` uses a native input. `checked` is the controlled value; pass `checked` and `onChange` for interactive use. `indeterminate` is an optional boolean, defaults to false, and synchronizes the native `HTMLInputElement.indeterminate` property plus `aria-checked="mixed"`. The checked value remains controlled while the visual/accessibility state is mixed. Space is left to native checkbox activation. The label target is at least 44px; description and error text use `aria-describedby`.

```jsx
<Checkbox
  label="Select all"
  checked={selection.checked}
  indeterminate={selection.indeterminate}
  onChange={(event) => setSelection({ checked: event.target.checked, indeterminate: false })}
  description="Mixed means only part of this group is selected."
/>
```

### Table and Pagination

`Table` renders semantic HTML inside a named, keyboard-focusable horizontal scroll region. Supply `label` and use `TableHead` with its default `scope="col"`; use `TableCaption` when a visible caption helps users understand the data. Add `aria-sort` only when a real sort control and current sort state exist. Do not make a page itself horizontally scroll just to fit a table.

```jsx
<Table label="Danh sách người dùng" className="min-w-[42rem]">
  <TableCaption>Member records with a local horizontal scroll area.</TableCaption>
  <TableHeader>
    <TableRow><TableHead>Email</TableHead><TableHead>Trạng thái</TableHead></TableRow>
  </TableHeader>
  <TableBody>
    {rows.map((row) => (
      <TableRow key={row.id}>
        <TableCell>{row.email}</TableCell><TableCell>{row.status}</TableCell>
      </TableRow>
    ))}
  </TableBody>
</Table>
<Pagination page={page} totalPages={totalPages} onPageChange={setPage} disabled={isFetching} />
```

`Pagination` is controlled. Props: `page`, `totalPages`, `onPageChange(nextPage)`, optional `disabled`, and optional accessible `label`. Keep shareable filters and page state in the URL. The primitive does not fetch data or invent query semantics.

### ConfirmDialog and Skeleton

`ConfirmDialog` is controlled with `open`, `onClose`, `onConfirm`, `title`, and `description`. Optional props are `confirmLabel`, `cancelLabel`, `loading`, `disabled`, `variant`, and `returnFocusRef`. It does not close itself after confirmation; the feature owns completion and recovery. While `loading`, cancel and confirm are disabled; Escape and the header close action do not close the dialog. When loading ends, the feature may close it and focus returns to its trigger when that trigger remains available. Only use it for consequential actions and give the description the actual consequence.

`Skeleton` is decorative (`aria-hidden`). Put it inside a `role="status"` region with an accessible loading label. Give its dimensions the same geometry as the content it replaces. Its animation honors `motion-reduce`; it does not announce loading by itself.

```jsx
<div role="status" aria-label="Đang tải người dùng" className="grid gap-3">
  <Skeleton className="h-5 w-2/3" />
  <Skeleton className="h-5 w-full" />
</div>
```

## Rules for consumers

- Use semantic tokens and existing `Button`, `Input`, `Textarea`, `Dialog`, `Drawer`, `Card`, `Badge`, and async state components. Do not recreate their styles in a feature.
- Keep controls keyboard-operable, visibly focused, and named. Errors must be associated with fields; disabled/pending state must be visible and must prevent duplicate actions.
- Keep tables inside their local scroll region and verify the layout at required mobile and desktop widths. Pagination is presentation only; feature/API code owns safe query behavior.
- Do not use a skeleton to hide an error or a stale price. Render the existing loading/error/empty state contract as appropriate.
- Do not treat client-side route or role visibility as authorization. The backend remains authoritative.
- Do not add a data-grid, UI framework, dependency, API field, permission, route contract, or business behavior through this handoff.

## Ownership and member review

TV1 owns these shared primitives, the development-only showcase, and the app foundation. TV2–TV5 own their feature modules and decide how and when to adopt the primitives. Review changes touching a member-owned feature with that owner. The current Admin user-management consumer is TV1-owned and uses the provisional Auth contract; it does not establish formal Auth approval.

Member adoption checklist:

- Confirm the import and props fit the feature contract; do not copy component source into the feature.
- Check visible labels, descriptions/errors, disabled/loading behavior, keyboard focus, and non-color state cues.
- Check Dark and Light themes and responsive behavior, including local table overflow.
- Add feature-level tests for its own loading, empty, error, success, and authorization states.
- Record any missing API or permission contract with its owner instead of filling it in from a mock.

## Verification boundary

This handoff describes source APIs and a local development showcase. UI fixture tests do not prove actual Auth/RBAC or backend integration. Auth remains provisional, protected routes remain fail-closed, the SeatMap source is still owned by TV4, and the Payment Result contract was technically accepted by the Tech Lead and Agent A; PR #50 is reported merged, while final UI acceptance remains deferred. Full Web results must separately disclose any PR #47 fixture failures caused by missing canonical `error.requestId`; the strict shared API parser must not be weakened to make those fixtures pass.

## UI.7B.1 status and adoption boundaries

### Component API and showcase

- The six exports documented above are candidate shared APIs. They are not yet published or versioned; use them only after the shared source is integrated into the repository baseline.
- Adoption by TV2-TV5 is optional and remains with each feature owner. If a feature adopts a component, follow the documented semantics and add feature-owned tests; do not copy the component source into the feature.
- The showcase is development-only at /__dev/shared-ui. It is demonstration source, not a public component API, production page, or substitute for feature acceptance.

### Evidence and limitations

- Browser fixture checks used Chrome 159 and a local static production build/Vite dev showcase. They are not authenticated backend E2E.
- The earlier matrix set the root document font size to 200%; it did not use browser zoom at 200%.
- At the UI.7B.1 checkpoint, showcase selectors did not measure Pagination, mixed checkbox, or selected-seat browser styles. The publication-candidate checks below close Pagination and mixed-checkbox gaps and add ConfirmDialog loading coverage. Selected-seat browser styles remain unmeasured and are outside this publication gate.
- Firefox, screen-reader, and physical-device verification have not been completed.

### Integrated failures and member ownership

- Last recorded full Web run: 263/269 passed, 6 failed. Four assertions in PR #47 MoviesAndGenresAdmin/ShowtimesManager suites failed because fixtures omitted canonical error.requestId; two failures were default-timeout failures in the all-five-page TV2 smoke harness and PricingAndCombosAdmin live quote test. Each timed-out test passed in a separate one-time targeted run. The full-run failures remain failures.
- Last recorded coverage run: 265/269 passed, 4 failed, the same three movie and one showtime fixture assertions; no full coverage percentage is claimed.
- Per Tech Lead, PR #47 fixture corrections exist at commit 9282247; do not import them until the Tech Lead accepts the final member SHA. Nam owns those fixtures.
- Per Tech Lead, Payment Result contract was accepted by Tech Lead and Agent A and PR #50 merged; final UI acceptance remains deferred.
- UI.8 Member UI Alignment is pending official handoff. TV4 owns SeatMap feature source.

### Publication gate

PR #53 is merged at accepted head `3d8fcfcfe09f3ff6c0225bfdd7798287e94a587b`; the verified local `origin/develop` merge commit is `dac8b5c38e85a712a7d2003623a4cff1c224083e`. The Tech Lead reports post-merge CI run `51746217010` with 880/880 PASS; Agent B verified the Git baseline locally and did not rerun or independently verify that remote CI. Shared UI publication still requires this candidate's own mandatory CI and reviewer decisions. Add only the development lazy route to the current `apps/web/src/app/router.jsx`; do not transplant old route configuration, member route wiring, or generated HTML.

## Shared UI publication candidate verification

Baseline: dac8b5c38e85a712a7d2003623a4cff1c224083e; branch: feat/tv1-shared-ui-publication. This is local candidate evidence, not publication or remote CI approval.

- Source includes the approved shared primitives, regression tests, development-only showcase, lazy development route, and handoff documentation. No dependency, lockfile, backend, API contract, member feature, or semantic-token changes were made.
- Full Web regression: 15 files, 104/104 tests passed. Coverage run: 15 files, 104/104 passed; statements 72.60%, branches 75.57%, functions 57.89%, lines 73.21%.
- Lint, repository format check, Web production build, OpenAPI check, docs build, docs check, and git diff check passed. OpenAPI passes with a non-blocking missing info.license warning.
- Chrome 159 dev-showcase matrix: 24 combinations across 360, 390, 768, 1024, 1280, and 1440 px; Dark and Light; 100% and 200% root text size. Horizontal overflow: 0. Four current screenshots cover 390/1440 px in both themes. Dialog and Drawer opened, Escape closed each and restored trigger focus; the mixed checkbox exposed native indeterminate plus aria-checked=mixed and Space changed it to checked; Select changed value and Pagination advanced from page 2 to page 3.
- An isolated browser fixture confirmed ConfirmDialog enters disabled/aria-busy loading, blocks confirm/cancel/header close/Escape while loading, becomes actionable after loading ends, and a second separate browser mouse click while busy does not issue another confirmation. Browser runtime exceptions and failed network requests: 0.
- Production build output under apps/web/dist/assets contains no development showcase route or showcase component markers. The generated dist/docs/index.html still includes documentation prose that mentions the route; this is not a production route or component bundle inclusion.
- These are local browser and fixture checks. They do not establish actual Auth/RBAC, backend integration, authenticated E2E, Firefox, screen-reader, or physical-device acceptance. The historical UI.7B full-Web and coverage failure counts above remain unchanged and are not converted to PASS by this candidate run.
