# Cinebook UI refactor — integration candidate

This branch proposes a visual redesign based on Medi-Cine. It is not an approved replacement of DESIGN.md or a merge-ready shared UI. TV1 and affected feature owners must review shared UI/token/router and demo seed changes. No reference music/audio assets or playback code are included. Sky artwork: ESO/S. Brunier (CC BY 4.0); other source illustrations/poster URLs require owner/licence review before release.

## Standard local demo data

Use the repository's normal Core migrations and seed (`npm run migrate:latest -w @cinebook/core-service`, `npm run seed:run -w @cinebook/core-service`) with your local development database and existing `CORE_SEED_DEMO_PASSWORD`. See [database setup](database/README.md) and the root README for the Compose commands. The frontend reads movie data through the normal Core API. Old Docker volumes retain their data; only reset a dedicated disposable local database when you want a clean fixture.

- `08_tv3_ui_demo_catalogue.js` adds 40 demo films (22 now showing, 18 coming soon) and 22 scheduled demo showtimes on 28–30 December 2026 with the existing 2D/3D/IMAX room fixtures. The 12 original TV3 movie fixtures and existing showtimes remain for contract and booking/report tests. A fresh standard seed therefore has 52 movies, 50 public. No existing booking/seat state is overwritten.
- UUIDs and dates are fixed, and the original TV1–TV4 demo seed order is preserved. Nine upcoming films with no published runtime use a positive technical placeholder required by the existing schema; those IDs display 'Chưa công bố' and are not scheduled.
- The standard seed is demo-tier only. The optional backdrop field uses the Core movie API and additive database migration. The 40-film source catalogue contains 31 backdrops (four bundled assets and 27 external URLs); nine films have no backdrop in the source. Running the standard catalogue seed again fills missing artwork for matching fixture identities without replacing existing artwork. Third-party image URLs require connectivity.

## Validation scope

This branch needs TV1/TV3/TV4 review and full functional acceptance, including authentication flows, reserved seat/checkout/payment, reports, accessibility and canonical design-system compliance. The visual redesign alone is not evidence of those gates. Do not merge on the basis of a successful seed or frontend build.
