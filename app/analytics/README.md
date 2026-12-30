# Analytics App (Analytical List Page)

Third frontend on the same CAP service: an **Analytical List
Page** (Fiori Elements) — at the top the column chart "Amount per store",
below it the request table. A click on a column filters the
table to this store; in the filter bar there is additionally a
**Visual Filter** "Amount per status" (bar chart). Purely
annotation-driven (`annotations.cds`), no own view/
controller code.

## Open locally

In the project root `npm start`, then:
**http://localhost:4004/analytics/webapp/index.html**

No `cds deploy` and no `npm install` needed (no model change,
no new dependencies) — a server restart is enough for
`srv/index.cds` to load the new annotations.

## Why does this app start with UI5 1.120.54?

The FE macros load the **sap.chart** library for charts. The
public UI5 CDN does **not** serve sap.chart for **1.120.0**
(404 on the individual files → ModuleError → blank page; exactly what
the earlier donut in the List Report app failed on, see
`LOCAL_RUN.md` §9). For **1.120.54** the CDN does serve the
sap.chart files (verified via HTTP check) — therefore this
app, like the Freestyle app, boots with 1.120.54. The List Report app
remains unchanged on 1.120.0 (it uses no charts).

## Annotations (summary)

- `Analytics.AggregatedProperty #TotalAmountSum` — sum over
  `totalAmount`; OData V4 wants a **DynamicMeasure** for FE charts
  on such an AggregatedProperty (a fixed measure does not work).
- `UI.Chart #ByPlant` — columns, dimension `plant`, DynamicMeasure
  `#TotalAmountSum`. Server-side this runs as
  `$apply=groupby((plant),aggregate(totalAmount with sum as …))`.
- `UI.PresentationVariant #AlpMain` — referenced in the manifest as the primary
  (chart) and secondary (table) view,
  `defaultPath: "both"`. The table uses the qualifier-less
  `@UI.LineItem` of the List Report app (same columns).
- Visual filter: `UI.Chart #ByStatus` (bars, dimension `status`) +
  `UI.PresentationVariant #ByStatus` + qualified value list
  `Common.ValueList #VisualFilter` on the field `status`; the manifest
  activates it under `SelectionFields.filterFields.status.visualFilter`
  (`initialLayout: "Visual"` — the filter bar starts in chart mode).
  The bar chart of the visual filter shows the top 3 status values
  by design of the system.
- All ALP annotations carry qualifiers so that the List Report app
  remains unchanged; `Aggregation.ApplySupported` (groupability
  of `plant`/`status`, aggregatability of `totalAmount`) still comes
  from `app/fiori-elements/annotations.cds`.

Details and verification: `LOCAL_RUN.md` §19.
