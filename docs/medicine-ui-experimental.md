# Experimental Medi-Cine visual integration

This is a local experimental frontend branch, not a merge-ready or approved replacement for the Cinebook shared UI. Based on the Cinebook VNPay development branch. Reference: Youmei295/Medi-Cine, its design specification, visual code and demo catalogue. The reference illustrations and poster URLs are included for this course demo; the Milky Way image is credited to ESO/S. Brunier (CC BY 4.0). No reference music/audio files or audio playback code are included.

## Local preview
- Frontend: 127.0.0.1:15175, Core: 127.0.0.1:15011, PostgreSQL isolated preview: 127.0.0.1:15441, database cinebook_medicine_ui_test. The user's original VNPay/Core databases remain separate.
- `apps/web/src/routes/reference-catalogue.json` has 40 source demo films. The isolated seed script imports these and creates 22 demo showtimes; unknown upcoming durations use a technical placeholder only in the isolated schema and display as unpublished.
- `scripts/seed-medicine-preview.mjs` refuses any database other than the dedicated localhost fixture. `scripts/start-medicine-preview.mjs` binds Core to loopback. Private local environment configuration is gitignored; never reuse or commit credentials.
- Vite optional `CINEBOOK_PREVIEW_API_TARGET` and `VITE_API_BASE_URL=/api/v1` route the browser to the isolated Core during the local demo. `VITE_MEDICINE_DEMO_CATALOGUE=true` enables reference catalogue artwork/duration presentation.

## Validation and scope
The frontend production build passed before the final visual sleigh port. Browser checks verified the live 40-film catalogue, routes, filters, mobile fit, and visual sleigh fly/replay. The prior full frontend suite had 233/236 tests passing; further focused tests were run during revisions. Do not treat this as full business-flow acceptance. Isolated preview has catalogue, showtimes, and seat inventory; checkout/payment and integration with the latest team frontend must be separately validated. No production or shared database changes, no merge, no deployment.
