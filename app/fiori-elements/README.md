# Fiori Elements App (List Report + Object Page)

Generated Fiori Elements UI for the Scan-to-PO service — the same
data and the same business logic as the Freestyle app in
`app/review/`, but fully annotation-driven: the app contains
no own view or controller code, only `webapp/manifest.json`,
`webapp/Component.js`, `webapp/index.html` and the annotations in
`annotations.cds`.

## Open locally

In the project root:

```bash
npx cds deploy --to sqlite:db.sqlite
npm start
```

Then: **http://localhost:4004/fiori-elements/webapp/index.html**

## What the app shows

- **List Report** on `ScanToPoService.PurchaseRequests`: supplier,
  supplier no. (vendor no. from `supplierId`), quote number, store,
  store no. (plant from `plant`), amount (currency), status with criticality,
  source, PO number; filters and value helps (supplier, store).
- **Object Page** with header field group and items table.
- **Actions** "Mark as reviewed", "Release", "Create
  purchase order" — as bound actions (`markReviewedBound`,
  `releaseBound`, `createPurchaseOrderBound`) on the entity; they
  delegate to the same service logic as the unbound actions
  of the Freestyle app, including role checks and segregation of duties.

## User context

Without a real login, Fiori Elements passes the demo user as the
action parameter `userId` (input dialog when triggering the action):
`USER01` Creator, `USER02` Reviewer, `USER03` Approver, `USER04`
Buyer. The four-eyes rules are enforced server-side —
e.g. "Mark as reviewed" with `USER01` (creator of the request) is
rejected.

## Not included (Freestyle app only)

Demo user switcher, example/upload dialog and the
mock email inbox. Details: see `LOCAL_RUN.md`, section 9.

## Why no donut chart in this app?

The FE version initially had an analytical donut via `@UI.Chart`.
The Fiori Elements macros load the **sap.chart** library for it —
and that is exactly what the public UI5 CDN (ui5.sap.com) does not serve
for the version 1.120.0 used here: in the browser, loading
`sap/chart/library-preload.json` failed with 404, the
ModuleError in `sap/fe/macros` (loadChart) left the whole app blank.
The chart was therefore removed; the FE app is now a pure
List Report + Object Page. The donut still exists in the
Freestyle app — there as `sap.suite.ui.microchart.InteractiveDonutChart`,
and that library is served by the CDN.

## Blank-page fix (standalone operation)

Three wiring details without which the app stays blank in the browser
(proven via headless render, details in `LOCAL_RUN.md` §9):
the `index.html` needs the full-height CSS
(`html, body, body > div, #container, #container-uiarea { height: 100%; }`,
otherwise the DynamicPage collapses to height 0); the manifest needs
`initialLoad: true` in the List Report `settings` plus the navigation
with the entity set key; and there is a real `Component-preload.js`,
generated with `ui5 build preload`, in the webapp folder
(regenerate it on manifest changes).
