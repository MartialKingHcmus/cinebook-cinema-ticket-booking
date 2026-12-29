# Cinebook Design System — UI.2

## 1. Status and authority

TV1 approved UI2-D01–UI2-D06 on 21/12/2026 through the UI.2 Design System Finalization directive. Decision status is APPROVED. Under the UI.2 Final Documentation Gate directive, TV1 confirmed review of the approved specification and independently verified all 98 contrast combinations. This records specification/documentation review; technical gate results are reported separately in the handoff. Implementation and browser/device verification remain NOT VERIFIED.

This file is the canonical design specification. Original requirements remain in [docs/00](docs/00_YEU_CAU_DO_AN_GOC_DAY_DU.md); ownership and frontend architecture remain in [docs/08](docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md). [UI Context v2](docs/UI_CONTEXT_V2_PROPOSED.md) preserves research, UI.1 approvals and historical evidence. Historical palettes, contrast tables and prototype overrides do not supersede this specification. New API/route/business contracts still require their owners' approval.

### Decision registry

| ID      | Approved decision                                                         | Verification boundary                                               |
| ------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| UI2-D01 | Canonical semantic tokens, explicit pairs and Light current-hold #514385  | Flat-color contrast checked below; runtime application NOT VERIFIED |
| UI2-D02 | One theme preference, context defaults, System resolution and persistence | Theme provider and first-paint behavior NOT IMPLEMENTED by UI.2     |
| UI2-D03 | Typography, spacing, radius, elevation, layout and motion foundations     | Font rendering, zoom and device layout NOT VERIFIED                 |
| UI2-D04 | Component variants/states, keyboard/focus and non-color seat indicators   | Component and assistive-technology behavior NOT VERIFIED            |
| UI2-D05 | Root DESIGN.md and apps/web/AGENTS.md, ownership and change governance    | Specification review CONFIRMED by TV1; runtime NOT VERIFIED         |
| UI2-D06 | Rubric ≥85/100 and mandatory hard gates                                   | Rubric APPROVED; product has not been scored or accepted            |

### Preserved UI.1 decisions

| ID      | Approved baseline                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------- |
| UI1-D01 | Midnight Cinema — Velvet Premiere                                                                 |
| UI1-D02 | Champagne & Ice: Midnight #090E17, Ivory #F5F2EB, Burgundy #4A1F2C, Glacier #B8CDE2, Gold #F5CF55 |
| UI1-D03 | Be Vietnam Pro interface typography                                                               |
| UI1-D04 | Playfair Display display typography                                                               |
| UI1-D05 | Customer default Dark                                                                             |
| UI1-D06 | Backoffice default Light                                                                          |
| UI1-D07 | Dark / Light / System support                                                                     |
| UI1-D08 | Interactive 2D SeatMap, pan/zoom/minimap, fit/reset and keyboard access                           |
| UI1-D09 | Illustrative SeatView 2.5D, not to scale                                                          |
| UI1-D10 | Authored typography/CSS placeholders; verify rights before using real assets                      |

The final approved SeatView auditorium remains dark in Dark and Light themes, with velvet seating and restrained champagne/glacier lighting. Its camera still follows the seat position. Combo and checkout in the UI.1 reference remain static concepts. A SAMPLE QR cannot check in.

## 2. Semantic tokens

Values below are opaque sRGB hex. System resolves to Dark or Light and introduces no third palette. Declare every theme-dependent token explicitly; do not rely on historical CSS inheritance. Token values are specification data, not runtime CSS already installed.

| Token                       | Dark    | Light   |
| --------------------------- | ------- | ------- |
| background                  | #090E17 | #F5F2EB |
| surface                     | #141D2A | #FFFFFF |
| surface-elevated            | #202B3B | #E9E4DA |
| foreground                  | #F1F0EB | #17202C |
| muted-foreground            | #A6AFBC | #575D65 |
| primary                     | #F5CF55 | #80510A |
| primary-foreground          | #171207 | #FFFFFF |
| signature                   | #4A1F2C | #762B40 |
| signature-foreground        | #F5F2EB | #FFFFFF |
| secondary-background        | #202B3B | #E9E4DA |
| secondary-foreground        | #B8CDE2 | #344C63 |
| border                      | #33434F | #D7E2DA |
| border-interactive          | #758396 | #7D7467 |
| focus                       | #F5CF55 | #80510A |
| surface-hover               | #263449 | #F3EADE |
| surface-active              | #35445C | #E9DAC6 |
| disabled-background         | #34434B | #E2E8E3 |
| disabled-foreground         | #C2CDD0 | #575D65 |
| success-foreground          | #A0E0C2 | #175D45 |
| warning-foreground          | #F3D18E | #734B08 |
| info-foreground             | #AFDBF3 | #245774 |
| destructive                 | #FFB4AD | #8B2826 |
| destructive-foreground      | #171207 | #FFFFFF |
| seat-available              | #B8CDE2 | #344C63 |
| seat-selected               | #F5CF55 | #80510A |
| seat-selected-foreground    | #171207 | #FFFFFF |
| seat-current-hold           | #E1BEFF | #514385 |
| seat-held                   | #F3D18E | #734B08 |
| seat-booked                 | #C2CBD3 | #4B5967 |
| seat-blocked                | #FFB4AD | #8B2826 |
| cinematic-background        | #090E17 | #090E17 |
| cinematic-foreground        | #F5F2EB | #F5F2EB |
| cinematic-action            | #F5CF55 | #F5CF55 |
| cinematic-action-foreground | #171207 | #171207 |
| ticket-background           | #4A1F2C | #4A1F2C |
| ticket-foreground           | #F5F2EB | #F5F2EB |
| ticket-footer-background    | #F5F2EB | #F5F2EB |
| ticket-footer-foreground    | #17202C | #17202C |
| qr-background               | #FFFFFF | #FFFFFF |
| qr-foreground               | #090E17 | #090E17 |

### Allowed foreground/background pairs

- foreground and muted-foreground: background, surface or surface-elevated.
- primary-foreground: primary only; primary as link text is allowed on the three base surfaces.
- signature-foreground: signature only.
- secondary-foreground: secondary-background.
- foreground: surface-hover or surface-active for neutral controls.
- disabled-foreground: disabled-background. Disabled styling does not reduce opacity of essential status text.
- success-foreground, warning-foreground, info-foreground and destructive: surface or surface-elevated for text/icons/outline feedback.
- destructive-foreground: destructive for solid destructive buttons. In an outline destructive control, destructive is the text color and surface is the background.
- seat-available/current-hold/held/booked/blocked: surface or surface-elevated as text, symbol and border colors; not arbitrary solid fills.
- seat-selected-foreground: seat-selected fill.
- cinematic-foreground: cinematic-background; cinematic-action-foreground: cinematic-action.
- ticket-foreground: ticket-background; ticket-footer-foreground: ticket-footer-background.
- qr-foreground: qr-background, with a complete quiet zone around real QR content.

A preview uses a dashed boundary; keyboard focus uses an independent solid outline with offset. Hover/pressed must not remove either. For primary/destructive/selected/cinematic solid fills, retain the paired colors on hover/press and use a same-foreground inset indicator rather than an unmeasured opacity change.

Border-interactive and focus must meet 3:1 against background, surface and surface-elevated. Focus on a solid button is drawn outside its fill onto the surrounding base surface; cinematic, signature and ticket-body regions use cinematic-action for the external focus outline. Border is decorative only and cannot identify an input, selected state or focus. Status/feedback always includes text or a symbol.

Gold remains a brand anchor; white on Gold is forbidden for informative text (about 1.51:1). Gold text on white is likewise unsuitable. Hero actions use the invariant cinematic pair. Full-card hover colors must not create unlisted muted/status text pairs.

### Token mapping for UI.3

Prototype bg → background; text → foreground; elevated → surface-elevated; muted → muted-foreground; on-primary → primary-foreground; control → border-interactive; ring → focus. Prototype danger is a feedback foreground and maps to destructive, not destructive-foreground. Prototype current maps to seat-current-hold.

Runtime text-muted currently means foreground text; preserve that meaning through a temporary alias during the reviewed migration. Runtime destructive already means the destructive color. Add its paired foreground explicitly; never retain Button text-white when changing to a Gold fill. Remove aliases only after all consumers migrate. UI.3 must inventory existing classes and components rather than copy prototype CSS wholesale.

## 3. Theme contract

Preference is unset, dark, light or system, shared across customer and backoffice within this application. Priority: a valid explicit preference; otherwise customer Dark/backoffice Light. System follows prefers-color-scheme, with Dark as fallback if OS preference is unavailable. System is an explicit user choice and takes precedence over area defaults.

Persist only the validated preference under cinebook-theme; resolved theme is derived. Read before first paint, catch unavailable storage, and continue with an in-memory preference. Listen to OS changes only while System is selected; clear that listener on leaving System. Cross-tab preference changes are synchronized when storage events are available. Route changes use area defaults only while preference remains unset. Provide Default, Dark, Light and System labels to make reset unambiguous.

Set resolved color-scheme and data-theme together. UI.1 uses a separate prototype storage key; do not silently import it into the production application. Theme persistence never stores access tokens, QR tokens or personal booking data. First paint, cross-tab changes and blocked storage require implementation tests.

## 4. Foundations

| Foundation           | Approved contract                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Interface typography | Be Vietnam Pro 400/700; Arial, sans-serif fallback                                                                                    |
| Display typography   | Playfair Display 600 for major display, 400 for film titles; Georgia, serif fallback                                                  |
| Type scale           | Metadata 12/18px, small 14/20px, body 16/24px, headings 20/28, 24/32, 32/40 and 40/48px                                               |
| Hero display         | Fluid 40–72px, line-height 1.1; preserve Vietnamese marks and wrap without clipping                                                   |
| Font loading         | Local licensed files, font-display swap; declare the actual weight/range supplied by each file                                        |
| Spacing              | 4/8/12/16/24/32/48/64px; rem equivalents relative to the user's root font                                                             |
| Radius               | Small 4px, controls/cards 8px, dialogs/tickets 12px                                                                                   |
| Elevation 0          | Surface separation and decorative border, no shadow                                                                                   |
| Elevation 1          | Light: 0 1px 3px rgba(0,0,0,.12); Dark: same geometry at .24                                                                          |
| Elevation overlay    | Light: 0 16px 48px rgba(0,0,0,.20); Dark: same geometry at .48                                                                        |
| Layout               | Max content 1200px; minimum gutters 16px mobile, 24px tablet, 40px desktop                                                            |
| Global grid          | 4 columns below 768px; 8 columns at 768–1023px; 12 columns from 1024px                                                                |
| Motion               | 120–200ms for meaningful state transitions; prefers-reduced-motion removes nonessential transforms, animated pan and smooth scrolling |
| Layer order          | Base 0, sticky 10, dropdown 20, drawer 30, dialog 40, toast 50; modal top-layer behavior takes priority over numeric z-index          |

**UI2-D03 addendum approved by TV1 (B11.2)**

Use unitless line-height 1.35 for Playfair Display film titles and major headings that can wrap. A compact display may retain 1.1 where rendering has been verified for its content and sizing. Preserve the approved font weights and fluid hero scale.

Chrome testing at 100% and 200% root text scaling found collisions at 1.30. At 1.35, 224/224 Playfair cases and 224/224 fallback cases passed the chosen ink threshold (alpha above 100). Four edge-only overlaps were recorded. The original DOM reproduction had zero intersection. Firefox and browser UI zoom were not run. Evidence covers the sampled strings and sizes.

Typography uses rem and respects text zoom. Do not request Be weights 650/750 from 400/700-only files. Additional interface weights require licensed font evidence and owner review. Playfair ranges must be verified against the supplied font before declaring them. Cormorant is research-only.

Seat silhouettes, cinema screen curves, minimap geometry, ticket perforations and typography artwork are named geometry exceptions to radius/spacing. Their dimensions belong to the component contract, not new global tokens. SeatView glow is illustration lighting, not general UI elevation.

Prototype component thresholds 680/820/1000px remain visual reference points, separate from the global grid. SeatView desktop preview/mobile sheet behavior must preserve the approved 820px transition until boundary evidence supports a reviewed change. Do not substitute framework breakpoints automatically. Test 360/390/430/768/1024/1280/1440px plus immediately before/after component transitions. Customer reflows to one column; backoffice is usable from tablet with labeled local table scrolling.

## 5. Component and accessibility contracts

Every component documents default, hover, pressed/active, focus-visible, disabled and applicable loading/invalid/read-only states. Focus is at least a 2px solid ring with 2px offset, contrasted against its adjacent surface; it is not hidden by sticky content. Essential interaction never depends on hover alone.

| Component               | Variants and behavior                                                                                                                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button                  | primary, secondary, outline, ghost, destructive; default/large/icon targets ≥44px, compact backoffice ≥32px with adequate spacing; loading preserves width, announces busy state and prevents duplicate action |
| Link/button composition | Navigation is a link, action is a button; disabled link variants need explicit activation prevention and semantics; loading semantics must survive composition                                                 |
| Input/select/search     | Visible label, helper/error linked by aria-describedby; aria-invalid for invalid input; distinguish disabled and read-only; placeholders do not replace labels                                                 |
| Dialog/drawer           | Accessible title; move focus inside, contain Tab/Shift+Tab, Escape dismisses, close returns focus to trigger or logical fallback; background inert; scroll content without hiding close/action controls        |
| Tooltip                 | Opens on hover and focus, Escape dismisses; never the only source of essential information                                                                                                                     |
| Toast/feedback          | Status text and symbol; polite announcement for results, assertive only when warranted; field errors remain beside fields and input remains available                                                          |
| Tabs/dropdown           | Semantics match action; keyboard follows tab/menu pattern only when that widget is actually used; show selected/expanded state                                                                                 |
| Showtime chip/badge     | Time, format and textual status; navigation versus filter selection is explicit; no invented availability                                                                                                      |
| Movie card              | Poster 2:3, readable external title, controlled crop/fallback, one clear principal destination; preserve licensed artwork policy                                                                               |
| Table/pagination        | Column headers, named sort controls, aria-sort where applicable; shareable filters; local horizontal scroll with label and visible indication                                                                  |
| Async states            | Stable-size loading skeleton, actionable empty/error, retry only when safe; preserve valid input and avoid showing old price as confirmed                                                                      |
| Summary/countdown       | Server price/deadline at integration; no once-per-second live announcement; notify at useful thresholds/expiry; no client extension of a hold                                                                  |
| Ticket                  | Approved Burgundy/Ivory pair and isolated light QR panel; quiet zone preserved; prototype SAMPLE clearly separate from a real server-issued QR                                                                 |

Default touch controls aim for 44×44 CSS px. WCAG 2.2 AA target size is at least 24×24px or a documented applicable exception; measure rendered targets after scaling. Pointer controls, keyboard alternatives and accessible names must remain available. Text contrast requires ≥4.5:1, large text ≥3:1, applicable non-text boundaries/focus ≥3:1. Ratios are compared unrounded.

### SeatMap and SeatView

Keep server seat layout, aisles and pairing; price, availability, hold and booking transitions remain server-owned. The approved eight-physical-seat maximum and atomic COUPLE selection/deselection follow existing business contracts. The UI.2 document introduces no new API, enum or polling decision.

Use toggle-button semantics for selectable seats, with location/type/price/status in the accessible name and aria-pressed for selection. A labeled map supports pan controls. A same-page seat-list alternative supports preview and selection through named actions and preserves pair semantics. Avoid imposing grid semantics until full grid navigation is implemented and verified. Disabled seats remain discoverable through legend/list information.

| State/type               | Non-color indicator                                                             |
| ------------------------ | ------------------------------------------------------------------------------- |
| AVAILABLE                | Open seat outline plus Available label                                          |
| SELECTED                 | Check symbol plus selected/pressed state                                        |
| CURRENT HOLD             | Distinct diamond plus You are holding label, backed by the user's server hold   |
| HELD by another customer | Lock symbol plus Held label                                                     |
| BOOKED                   | Filled/dashed seat symbol plus Booked label                                     |
| BLOCKED                  | Cross/hatch plus Unavailable label                                              |
| VIP / COUPLE             | VIP double border and label; COUPLE joined shape showing two physical positions |

Arrow controls move the map; +/− and fit/reset have named buttons; minimap has a keyboard-equivalent centering action. Pointer pan/zoom must suppress accidental seat activation while preserving page scrolling outside the map. Check target sizes after fit-to-view; an equivalent list is required when dense geometry prevents easy targeting.

Desktop hover/focus previews a seat independently of selection. Mobile opens the preview sheet; selection remains an explicit action. Quick Selection is optional and communicates its state. Closing preview preserves selection and returns focus logically. Heatmap describes an illustrative view, never availability. SeatView is always a dark auditorium in both themes, illustrative and not to scale; do not invert its screen/seats for Light mode.

Customer/backoffice share controls and state semantics. Density, default theme and task layout can differ. Combo and checkout reference screens remain static concepts until their owners implement the approved contracts.

## 6. Assets, ownership and change process

TV1 owns app shell, root routing, tokens, providers, API client and shared UI. TV2–TV5 own feature UI per docs/06 and docs/08; TV4 owns booking/SeatMap/ticket business behavior and reviews relevant shared changes. Reuse Button, AsyncState and RouteError before introducing additional shared components. Existing dependencies do not prove every shadcn/Radix component is installed.

Use Lucide from the existing stack for interface icons, with accessible labels on icon-only controls. Original CSS illustration remains permitted; avoid emoji as the production icon system. Every font/image/icon needs provenance, license, attribution conditions and active-use disposition. Rejected AI photorealistic images and unverified stock remain excluded. A source URL alone does not establish reuse rights.

A shared-design change needs a small PR: decision ID/reason, affected owners/consumers, updated tokens/contracts, visual/state/contrast evidence and migration impact. TV1 plus affected owner review before merge. Update this canonical specification and docs/08 or contracts when relevant. Do not change merged migrations, API semantics or business states to fit a visual design.

Root AGENTS.md remains applicable; [frontend AGENTS.md](apps/web/AGENTS.md) adds web-specific instructions. Implementation of UI.3 requires a separate authorized task after this final documentation review.

## 7. Rubric and acceptance

| Category                        | Points | Evidence                                                                           |
| ------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| Visual identity                 | 30     | Approved direction/palette/typography, hierarchy and permitted assets              |
| Usability and business behavior | 25     | Main tasks, server boundaries, conflict/expiry/recovery                            |
| Accessibility/responsive        | 20     | Keyboard/focus, labels/contrast, reflow and equivalent access                      |
| Consistency/design system       | 15     | Semantic tokens, variants/states, customer/backoffice alignment                    |
| Performance                     | 10     | Measured route bundle, poster/layout stability, seat responsiveness and Lighthouse |

Acceptance requires ≥85/100 AND every mandatory hard gate. Unmeasured criteria are NOT VERIFIED and cannot be given assumed passing points. Record reviewer, date, artifact/SHA, category scores and evidence.

### Mandatory hard gates

- Preserve all ten UI.1 decisions and final dark-auditorium SeatView; use only permitted assets.
- No unresolved token/pair inconsistency in the accepted artifact; required text and interaction contrast passes.
- No keyboard trap, missing essential name, inaccessible main action or hidden focus; modal management works.
- No clipped essential content or page-wide horizontal overflow at required customer sizes; local map/table scrolling remains operable.
- COUPLE/selection/hold/conflict/expiry behavior follows existing contracts; preview never silently changes selection.
- Loading/empty/error/recovery are understandable; no fixture presented as a real payment/ticket.
- Required evidence is current and reproducible; unknowns cannot be relabeled PASS.

### Documentation acceptance versus implementation verification

UI.2 documentation acceptance requires: complete registry/tokens/pairs, reproducible flat-color calculations, component/state/ownership contracts, current links, formatted sources and deterministic generated docs. TV1's six decision-group approvals and specification review are CONFIRMED. TV1 independently verified all 98 flat-color contrast combinations. Documentation gate evidence (encoding, generation, links, formatting and diff) is recorded separately in the final handoff; this approval does not accept the runtime. This task does not award the product a rubric score.

UI.3+ implementation verification additionally requires computed-style checks, all component states, browser/keyboard/assistive-technology checks, actual touch-device validation, zoom/text resizing/reflow and performance evidence. Test both themes and System preference including first paint, persistence and blocked storage. The UI.1 report's 3/3 source and ZIP regressions are historical evidence, not verification of the UI.2 token implementation.

Original performance targets remain: initial route bundle ≤250 KB gzip, homepage desktop Lighthouse Performance ≥80 with recorded environment/data, and fixed poster dimensions/lazy loading below the initial viewport. No such runtime measurements are asserted here. QR scanning, production API, screen reader and physical-device tests remain NOT VERIFIED.

## 8. Contrast evidence and limitations

Method: convert sRGB channels to linear light (c/12.92 at c≤0.04045, otherwise ((c+0.055)/1.055)^2.4); luminance = 0.2126R + 0.7152G + 0.0722B; contrast = (Lmax+0.05)/(Lmin+0.05). Apply 4.5:1 to all text pairs in section 2, and 3:1 to interaction border/focus pairs. Displayed ratios are rounded; checks use full precision.

The following results are generated from this document's token table during documentation verification; the canonical values remain in section 2.

| Foreground / background(s)                                            | Dark minimum | Light minimum | Required |
| --------------------------------------------------------------------- | -----------: | ------------: | -------: |
| foreground / background, surface, surface-elevated                    |      12.52:1 |       12.95:1 |    4.5:1 |
| muted-foreground / background, surface, surface-elevated              |       6.45:1 |        5.25:1 |    4.5:1 |
| primary / background, surface, surface-elevated                       |       9.48:1 |        5.35:1 |    4.5:1 |
| primary-foreground / primary                                          |      12.38:1 |        6.78:1 |    4.5:1 |
| signature-foreground / signature                                      |      12.33:1 |        9.59:1 |    4.5:1 |
| secondary-foreground / secondary-background                           |       8.75:1 |        7.02:1 |    4.5:1 |
| disabled-foreground / disabled-background                             |       6.31:1 |        5.35:1 |    4.5:1 |
| destructive-foreground / destructive                                  |      11.00:1 |        8.64:1 |    4.5:1 |
| seat-selected-foreground / seat-selected                              |      12.38:1 |        6.78:1 |    4.5:1 |
| cinematic-foreground / cinematic-background                           |      17.28:1 |       17.28:1 |    4.5:1 |
| cinematic-action-foreground / cinematic-action                        |      12.38:1 |       12.38:1 |    4.5:1 |
| ticket-foreground / ticket-background                                 |      12.33:1 |       12.33:1 |    4.5:1 |
| ticket-footer-foreground / ticket-footer-background                   |      14.68:1 |       14.68:1 |    4.5:1 |
| qr-foreground / qr-background                                         |      19.32:1 |       19.32:1 |    4.5:1 |
| foreground / surface-hover, surface-active                            |       8.63:1 |       11.97:1 |    4.5:1 |
| success-foreground / surface, surface-elevated                        |       9.48:1 |        6.17:1 |    4.5:1 |
| warning-foreground / surface, surface-elevated                        |       9.74:1 |        6.05:1 |    4.5:1 |
| info-foreground / surface, surface-elevated                           |       9.69:1 |        6.16:1 |    4.5:1 |
| destructive / surface, surface-elevated                               |       8.42:1 |        6.82:1 |    4.5:1 |
| seat-available / surface, surface-elevated                            |       8.75:1 |        7.02:1 |    4.5:1 |
| seat-current-hold / surface, surface-elevated                         |       8.85:1 |        6.65:1 |    4.5:1 |
| seat-held / surface, surface-elevated                                 |       9.74:1 |        6.05:1 |    4.5:1 |
| seat-booked / surface, surface-elevated                               |       8.69:1 |        5.67:1 |    4.5:1 |
| seat-blocked / surface, surface-elevated                              |       8.42:1 |        6.82:1 |    4.5:1 |
| border-interactive / background, surface, surface-elevated            |       3.70:1 |        3.63:1 |      3:1 |
| focus / background, surface, surface-elevated                         |       9.48:1 |        5.35:1 |      3:1 |
| cinematic-action / cinematic-background, signature, ticket-background |       9.15:1 |        6.37:1 |      3:1 |

Verified 98 explicit theme/pair combinations; 0 below their required threshold. Multi-background rows report the minimum, not an average. Disabled pairs are held to the same project text target even where WCAG exempts inactive controls. Decorative borders, shadows, transparent scrims, gradient/illustration pixels, font antialiasing and arbitrary image crops are excluded from the flat-color pass.

Prototype audit limitation: Light current-hold currently resolves to #E1BEFF on white (1.61:1) due to historical cascade. The approved specification is #514385 on white (8.43:1); this task does not fix or certify the prototype. UI.3 must verify computed styles in every state, including Light current-hold and foregrounds on Gold.

References: [W3C text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html), [modal focus pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/).
