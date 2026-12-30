# Scan-to-PO — Local Run and Scenario Documentation

CAP application (Node.js / CDS, SQLite locally) with SAPUI5 review app.
Scenario: A Swiss retail chain procures **store supplies** (indirect
purchasing). A supplier **quotation** is captured, extracted, checked,
released and finally converted into a purchase order via **BAPI simulation**
(`BAPI_PO_CREATE1`). All external systems (Document Extraction, S/4 BAPI,
e-mail inbox, master data) are implemented as mocks — but the process logic
corresponds to the productive chain.

---

## 1. Starting locally

**Prerequisite: Node.js 22 LTS.** Node 26 does not work — the native
module `better-sqlite3` cannot be built with it and `npm install`
fails. Check with `node -v` (expected `v22.x`).

```bash
cd btp-scan-to-po-app
npm install
npm run deploy:sqlite        # entspricht: npx cds deploy --to sqlite:db.sqlite
npm start                    # startet den CAP-Server (cds-serve)
```

After that:

- Server start page: <http://localhost:4004>
- Review app: <http://localhost:4004/review/webapp/index.html>
- OData service: `ScanToPoService` (entities `PurchaseRequests`,
  `PurchaseRequestItems`, `EmailInbox`)

Notes:

- The SQLite file `db.sqlite` is local runtime state and is **not**
  versioned. After code changes to the model: deploy again and
  restart the server.
- The server uses port **4004**. If an old instance is still running, the
  start reports `EADDRINUSE`. Stop the old instance with `lsof -ti:4004 | xargs kill`
  (or stop the running terminal with Ctrl+C) and run `npm start` again.
- Synchronising via GitHub: changes are pushed to the private repo
  `luisabieri91-ctrl/btp-scan-to-po-app`; fetch them locally via Git pull
  and then deploy + restart.

---

## 2. Process: Quotation → Review → Release → Purchase Order

```
Angebot erfassen ──► Extraktion ──► Prüfen ──► Freigeben ──► Bestellung anlegen
 (Erfasser)          (Mock-DOX)      (Prüfer)   (Freigeber)    (jeder Benutzer, BAPI)
```

Status chain of the request: `Entwurf → Geprueft → Freigegeben →
BestellungAngelegt`. A purchase order can **only** be created from the status
`Freigegeben` — the release is the controlled gate
of the chain. Whoever creates it afterwards is no longer role-bound: **every**
demo user may press the button; what is recorded is `poCreatedBy`.

### Input channels (all run through the same extraction pipeline)

| Channel | Description |
|---|---|
| **PDF upload** | Upload the quotation as a PDF; mock extraction fills header and items. |
| **Photo** | Photograph the paper quotation (several photos are merged server-side into one PDF). Photo confidences are a flat 0.06 lower than for PDF — paper is harder to read. |
| **Examples** | Five built-in example quotations (A–E, see section 3) — can be played through immediately without a file. The standard quotation is also included as a real PDF: `app/review/webapp/sample/beispielrechnung.pdf` (quotation ANG-2026-1247, valid until 20.01.2027, delivery date 15.01.2027, net amount CHF 7'067.53 + 8.1 % VAT CHF 572.47 = CHF 7'640.00). |
| **E-mail inbox** | Simulated purchasing inbox (view "E-Mail-Eingang") with three mails: MAIL-001 = example A (Retail Bedarf AG), MAIL-002 = example E (bakery), MAIL-003 = newsletter **without** a quotation. Import creates a request with source `Email`. Mails without a quotation are rejected with 400, a second import of the same mail with 409 (no duplicate). The import status is process-local and is reset on server restart (mock behaviour). |

### Review

- Header and item fields can be edited in the detail view (quantity, unit price,
  texts, dates …), even in the status `Freigegeben` — this allows
  errors from purchase order creation to be corrected and creation to be repeated.
- Items with **confidence < 0.80** are marked yellow and must be
  **confirmed individually** by the reviewer (action `confirmItem`). Before that,
  the request cannot be marked as reviewed.
- `markReviewed` additionally validates: supplier present, quantities > 0,
  no negative prices, item total = quantity × unit price per line,
  sum of items = total amount in the header, delivery date not in the
  past. Deviations return a 400 message with a concrete cause.
- The confidences exist only at item level; for header fields the
  DOX mock provides no field confidences.

### Purchase order creation (BAPI simulation)

`createPurchaseOrder` builds a BAPI-shaped payload (`POHEADER` /
`POITEM`, company code 1000, document type NB, purchasing organisation 1000,
purchasing group **F01** store supplies, storage location 0001, plant = store from the
request) and returns — like the real `BAPI_PO_CREATE1` — a complete
**RETURN table**. Before creation, the exceptions catalogue
(section 5) runs: all applicable checks are collected, not just the
first. Type **E** blocks creation (no purchase order, status remains
`Freigegeben`, first E message is in `poError`); type **W** only warns.
Creation is idempotent: a second call returns the same
purchase order number with an S message "bereits angelegt". The RETURN table
is displayed in the detail view as MessageStrips (E red, W orange, S green).

### Completed BAPI data (field list, persistence, display)

The payload now corresponds to the full structure of `BAPI_PO_CREATE1`
(all values derived from request, items and master data):

- **POHEADER**: COMP_CODE, DOC_TYPE, VENDOR, PURCH_ORG, PUR_GROUP,
  CURRENCY — plus DOC_DATE (creation date), LANGU `DE`, PMNTTRMS as
  **payment terms code** (mapping of the request text, e.g. "30 Tage
  netto" → `ZB30`, "… Skonto" → `ZB32`; `paymentTermsCode` in
  `srv/mock-masterdata.js`) and CREATED_BY (executing user).
- **POHEADERX / POITEMX**: the X structures of the real BAPI with `X` on
  all fields that are set (without an X flag the BAPI adopts nothing).
- **POITEM**: as before plus TAX_CODE (tax code from the
  VAT rate of the item: 8.1 % → `A81`, 2.6 % → `A26`, 0 % → `A00`;
  `taxCodeFor` in `srv/mock-masterdata.js`), ITEM_CAT `0` (normal
  item), ACCTASSCAT empty (stock material), GR_PRICE = NET_PRICE,
  PREQ_NAME (creator).
- **POSCHEDULE** (new): per item a schedule line
  { PO_ITEM, SCHED_LINE `0001`, DELIVERY_DATE = delivery date of the
  request, QUANTITY }.
- **RETURN** in full **BAPIRET2** form: TYPE, ID, NUMBER, MESSAGE,
  LOG_NO, LOG_MSG_NO (sequential), MESSAGE_V1–V4, PARAMETER
  (`POHEADER` for header checks, `POITEM` for item checks),
  ROW (0 = header, otherwise item number 10/20/…) and FIELD. The
  success message is the real standard message **S / 06 / 311**
  "Normalbestellung unter der Nummer … angelegt" (purchase order number in
  MESSAGE_V1); the result additionally carries EXPURCHASEORDER.

**Persistence:** On successful creation, the purchase order is stored as its own
entity `PurchaseOrders` (header fields as columns) with the
compositions `PurchaseOrderItems` (items incl. TAX_CODE and
delivery date from the schedule line) and `PurchaseOrderReturnLines`
(complete BAPIRET2 lines) — linked 1:1 to the request
(navigation `purchaseOrder`), exposed read-only via the service.
The X structures are deliberately not stored (pure
transfer flags). The three seed purchase orders 4500000101–103 are
stored with the same payload form in the seed CSVs
(`db/data/scan2po-PurchaseOrders*.csv`).

**Display in both UIs:** The Fiori Elements object page shows a
section "Bestellung (BAPI_PO_CREATE1)" (header data facet,
item table incl. tax code + delivery date, RETURN table
with type as semantic status) — only visible if a purchase order
exists (calculated field `poFacetHidden` + `@UI.Hidden` on the
facet). The freestyle detail page shows the same section as an
ObjectPage section with identical three blocks. This means the
created purchase order can be read again at any time, not only in the
action result.

### Buttons in the UI (button map)

Every step of the chain can be executed by click — no API calls needed.
Disabled buttons show a short hint why they are locked.

**List view (start page) — Analytical List Page**

The start page is built as an Analytical List Page (light Horizon,
freestyle UI5): at the top the filter bar, below it the visual filter
(column chart by store), then the table with the workflow actions. The chart
is calculated via server-side `$apply` aggregation from
**all** requests; the
filter bar only affects the table. (Technical note: The views
use expression bindings, e.g. for the status display — for this, in the
bootstrap of `index.html`, `data-sap-ui-bindingSyntax="complex"` must be set,
otherwise the affected columns remain empty.)

| Element | Behaviour / effect |
|---|---|
| Visual filter (columns) | Amount (CHF) by store as a real UI5 control (`sap.suite.ui.microchart.ColumnMicroChart`); per store one vertical column (height ∝ total amount of the store) with a fully readable value above the column ("CHF 5'588"). The data come from a server-side `$apply` aggregation (`groupby((plant, storeName), aggregate(totalAmount with sum))`, via `$$aggregation` binding). Clicking a column sets the store filter of the table (the active column is marked with an accent frame; clicking the active column again removes the filter; the visual filter is a single-store filter); "Alle anzeigen" resets the store filter. (Until fix round 4 this was a bar chart by status, before that a donut; the columns by store are the user's explicit choice.) |
| Status display | The status is displayed in the list (column "Status") and in the detail header as `ObjectStatus` with icon and semantic colour: `Entwurf` = document/grey, `Geprüft` = checklist/blue (Information), `Freigegeben` = check mark/green (Success), `Bestellung angelegt` = order/green (Success), `Fehler` = error/red. The filter logic continues to work with the status keys (`Entwurf`, `Geprueft`, …) |
| Filter "Lieferant" | Input with value help (SAP-like): typing shows suggestions from the suppliers in the data, the value help icon opens a dialog with a search field and all values. An exact hit filters by EQ on `supplierName`, free text by Contains; empty field = no filter |
| Filter "Status" | Searchable ComboBox (Alle / Entwurf / Geprüft / Freigegeben / Bestellung angelegt / Fehler) |
| Filter "Filiale" | Input with value help like "Lieferant": suggestions and dialog show store name + plant number; the selection filters by EQ on `plant`, free text by Contains on the store name; is carried along by the visual filter (column chart) |
| Filter "Quelle" | Searchable ComboBox: Alle / PDF / Foto / E-Mail / Manuell / Beispiel. "Beispiel" = integrated example quotations (`sourceFileName` starts with `beispiel`); "PDF" = real uploads without the examples |
| Search | Text field, acts live as a Contains filter on quotation number **or** supplier |
| Sorting | Dropdown: "Erstellt am" (newest first) / "Betrag" (highest first) / "Status" |

| Button / element | Active when | Effect |
|---|---|---|
| Menu "PDF hochladen" → "Eigene PDF wählen…" | always (extraction server-side only for creator) | New request + extraction from the selected file |
| Menu "PDF hochladen" → Examples A–E | always (extraction server-side only for creator) | New request + extraction of the example scenario |
| "Foto aufnehmen" | always (extraction server-side only for creator) | Camera/file selection, photos are merged into one PDF |
| "E-Mail-Eingang" | always | Switches to the inbox view |
| Row selection (checkboxes, multiple selection) | always | Marks requests for the list actions |
| "Als geprüft markieren" (table toolbar) | as soon as at least one row is selected | One click executes the action immediately (no intermediate dialog): For each selected request in status `Entwurf`, `markReviewed` is called with the current demo user (server-side only reviewer, creator ≠ reviewer, low items must be confirmed); other statuses are skipped. Afterwards a result list per request: success or rejection message from the server |
| "Freigeben" (table toolbar) | as soon as at least one row is selected | Like "Als geprüft markieren" (one click, result list afterwards), but `release` for requests in status `Geprüft` (server-side only releaser, reviewer ≠ releaser) |
| "Bestellung anlegen" (table toolbar) | as soon as at least one row is selected | One click creates the purchase order immediately (no intermediate dialog): for each selected request in status `Freigegeben` (current demo user becomes `poCreatedBy`); other statuses are skipped. Afterwards a **result list** appears per request: purchase order number or blocking reason (not released / first RETURN E message). List is refreshed. |
| Click a row (outside the checkbox) | always | Opens the detail view (no separate "Öffnen" button in the row any more) |

**Detail view**

The detail view uses the same card layout as the list: at the top a
header card with quotation number + supplier, the status as `ObjectStatus`
(icon + colour as in the list) and the key figures amount, plant/store,
source, quotation date and PO number. Below that are the original document and
extracted header data as cards side by side, the items table
with right-aligned number columns and a total row (total amount of the
items), an actions card with the three workflow buttons including
hint texts, and the process history as its own card.

| Button | Active when | Effect |
|---|---|---|
| "Bestätigen" (per item, confidence < 0.80) | Role reviewer | Confirms the item (`confirmItem`); hint tooltip explains the role binding |
| "Als geprüft markieren" | Role reviewer **and** status `Entwurf` (otherwise hint: "Nur Prüfer (USER02), nur im Status Entwurf") | Validation + status `Geprueft` |
| "Freigeben" | Role releaser **and** status `Geprueft` (otherwise hint: "Nur Freigeber (USER03), nur im Status Geprüft") | Status `Freigegeben` |
| "Bestellung anlegen" | Status `Freigegeben` — **every** user (otherwise hint: "Ab Status Freigegeben verfügbar (jeder Benutzer)") | BAPI creation; RETURN table is displayed as MessageStrips |

**Inbox view (E-Mail-Eingang)**

| Button | Active when | Effect |
|---|---|---|
| "Importieren" (per mail with quotation) | visible as long as not imported; server-side only role creator | New request from the attachment (source `Email`), then switch to the detail view |

---

### Fix round (freestyle UI): detail navigation, value help, number columns, NEW marking, donut legend

- **Detail view did not load (regression):** In the detail view, the
  total row stood as a bare `footer` element **inside** the items table.
  `sap.m.Table` has no `footer` aggregation; the XML parser resolved the element
  as control `sap.m.footer` → module `sap/m/footer.js` does not exist (404)
  → the entire detail view failed to load, the row click appeared dead
  (error dialog also visible in the inbox view, among others). **Fix:** The
  total toolbar now stands as its own `OverflowToolbar` element **below**
  the table in the same card. Rule to remember: In XML views, never use aggregation names
  as free elements that do not exist on the control.
- **Value help (supplier/store) did not open:** The SelectDialogs were
  previously only created lazily in the `valueHelpRequest` handler and opened in the same tick
  – with items binding to the `vh` model, whose data at that
  point were often not yet loaded (population only asynchronously via
  `updateFinished` of the table). **Fix:** Dialogs are created in `onInit`,
  registered as dependents, are given the `vh` model explicitly, and
  `_openValueHelp` loads the value list on demand first and then opens.
  The value help shows suppliers with vendor no. (e.g. "Kreditor 100001")
  and stores with plant number; both dialogs have a search field.
- **New columns supplier no. / store no.:** The list now shows the
  supplier number (`supplierId`) and the store number (`plant`) as their own
  columns before the respective name. The eight suppliers of the
  (mock) supplier master have vendor numbers 100001–100008
  (`srv/mock-masterdata.js`); seed requests and new extractions carry the
  number along (enrichment in `doExtract` via `supplierIdFor`).
- **NEW marking:** Requests that arise via an input channel
  (PDF upload, photo, example, e-mail import) get server-side
  `isNew = true` and show a "NEU" badge in the list next to the
  supplier. When the detail view is opened, it calls the action
  `markSeen` and clears the marking. Seed requests have no `isNew`
  and show no badge. The badge survives a list refresh because it
  is based on the stored field.
- **Donut legend cut off:** The legend of the InteractiveDonutChart
  showed the long format ("% · CHF 9'382.45 · 3 Belege") and was cut off at the
  right card edge; the card appeared empty. **Fix:** Short
  legend format "% · CHF 9'382" (whole francs, no document count),
  fixed generous chart width (27 rem) and centred, more compact card.
- **Correction to the value help (regression caused by the above fix, then fixed):**
  The dialog construction moved into `onInit` called `oDialog.bindItems(...)`
  – this method does **not** exist on `sap.m.SelectDialog`: Its
  `items` aggregation is a forwarding aggregation (forwardBinding to
  the internal list), for which UI5 generates no `bindItems()` convenience method.
  The TypeError in `onInit` paralysed the complete list view
  (white page, console: "Failed to load component for container …
  oDialog.bindItems is not a function"). **Fix:** Items are now bound via
  `bindAggregation("items", …)` (the way the
  XML parser also uses internally for fragments), and dialog creation in
  `onInit` is protected by try/catch so that a value help error can never
  drag the view down with it again (new creation attempt at first
  opening in `_openValueHelp`). Additionally a typo in the list view
  was fixed: `showSuggestions` → `showSuggestion` (property of
  `sap.m.Input`, singular; the wrong spelling produced an
  assertion in the console).

### Fix round 2 (service + freestyle UI): invisible uploads, NaN amounts, detail polish, original document with file guard

All four points were verified by **headless browser rendering** (real UI5
in Chromium), not only by HTTP check:

- **After "Übernehmen" no new request appeared in the list**
  (success message yes, row no). Cause: The UI creates the request via
  POST on the draft-enabled entity — it lies as a **draft**
  (`IsActiveEntity=false`) in the draft table, but the list query
  only returns active instances, and nothing activated the draft.
  (The e-mail import was not affected: It INSERTs programmatically
  directly into the active table.) **Fix:** `uploadAndExtract` activates
  the draft after extraction server-side (`srv.send('SAVE', …)`,
  the programmatic draft activation of CAP; the identifying feature is
  the `draftUUID` from `findRequest`, because the programmatic
  READ response does not contain `IsActiveEntity` as a field). Verified
  via the exact API path of the UI and in rendering: Menu → Example A →
  new row appears **without reload**, with NEU badge and amount.
- **"NaN" instead of amounts** (list + detail, all amounts ≥ 1'000).
  The data situation was clean (seeds and mock extraction deliver real
  numbers, OData delivers JSON numbers). Cause in the UI: Without
  `targetType: 'any'`, the OData V4 model formats Decimal values
  **before** the custom formatter with the property type in the display locale
  ("1,312.00" en / "1.312,00" de) — `Number()` fails on the
  grouping. **Fix:** All `fmtAmount`/`fmtConfidence` bindings with
  `targetType: 'any'` (list amount, detail header, item total).
  Additionally, `doExtract` normalises all amounts/quantities/confidences
  server-side to real numbers and recalculates a missing
  item total from quantity × unit price (safeguarding all
  input channels). Rendering proof: no more "NaN" in list and detail,
  KPI basis remains CHF 10'527.
- **Detail items "not pretty"**: Column widths set
  (material text flexible, quantity 7rem, unit price 9rem, total 10rem,
  VAT 6rem, all numeric columns right-aligned), total as bold
  raw value text exactly above the total row. Confidence cell redesigned:
  percentage value ("93 %") with status colour plus **exactly one**
  state element — "Bestätigen" button only at confidence < 0.80 and
  unconfirmed, otherwise "Bestätigt" status. Button visibility runs
  via a Parts+Formatter binding with raw values, because the
  composite expression binding (`< 0.8 && !== true`) evaluated incorrectly in the real
  rendering (button visible despite 0.93).
- **Original document (Task D) + file guard**: Own uploads now send
  their bytes (Base64) along to `uploadAndExtract`. The server
  checks a **sanity guard** before extraction: whitelist
  PDF/JPG/PNG via the **magic bytes** (`%PDF-` / `FFD8FF` /
  `89504E47` — a renamed text file is recognised) and **max.
  10 MB**; on rejection a German error message (400) is returned and
  **no request** remains (the UI client checks in advance, so that
  no draft arises at all; server-side, an already created
  draft is discarded after the response via DB cleanup — a nested
  `tx()` in the request transaction blocks on SQLite, measured by test).
  Valid files end up as a `SourceDocuments` record
  (bytes in the app DB/SQLite, MIME determined from the signature) and are
  retrievable in the detail card "Original-Beleg" via media URL
  (`/odata/v4/scan-to-po/SourceDocuments(<ID>)/content`).
  Examples continue to link the stored example PDF;
  seed/e-mail requests show an honest note that no document is
  stored. Limits (demo scope): only the **first** file is
  stored (with several photos the first), storage in the local
  SQLite instead of object store, body limit of the server raised to 16 MB
  (`cds.server.body_parser.limit` in `package.json`), so that a
  10 MB file as Base64 reaches the guard at all. **Important:**
  The guard is a type/size sanity check, **not a virus scan** —
  in production the SAP Malware Scanning Service belongs before storage
  (see §7).

### Fix round 3 (freestyle UI): bar chart instead of donut

The visual filter now uses `sap.suite.ui.microchart.InteractiveBarChart`
(instead of `InteractiveDonutChart`): With only four statuses, the amounts are
more important than proportions, bar lengths are easier to compare, and the
value stands **in full** in the bar ("CHF 3'735 · 35%") — the
donut legend had shortened the amounts at the card edge to a "C".
Behaviour unchanged: Clicking a bar filters the table to
this status, clicking again or "Alle anzeigen" resets the filter;
the semantic status colour remains (colour marker on the label).
Note the API difference: The `selectionChanged` event of the BarChart
returns `selectedBars` (array) instead of segment + selected flag; the
single selection is enforced in the handler. Label column narrowed to 20 %,
so that the bars use the card width. Verified by headless rendering
(seed basis: Entwurf CHF 1'742 · 17%, Geprüft
CHF 1'121 · 11%, Freigegeben CHF 3'735 · 35%, Bestellung angelegt
CHF 3'929 · 37%, Total CHF 10'527; click on "Freigegeben" → 2 rows,
click again → 9 again).

### Fix round 4 (freestyle UI): column chart by store instead of status bars

At the user's explicit request, a vertical
column chart replaces the bar chart: The visual filter now shows the
**amount by store** as `sap.suite.ui.microchart.ColumnMicroChart`
(again only microchart library, no `sap.chart`). One column per
store with data, height ∝ total amount of the store, the full amount
stands as `displayValue` above each column ("CHF 5'588") – nothing is
cut off. The data are provided by a **server-side
`$apply` aggregation** (`groupby((plant, storeName),
aggregate(totalAmount with sum))`), requested via the
`$$aggregation` binding of the OData V4 model (UI5 1.120: the aggregate
carries the same name as the property, an `as` alias is not
supported). Click behaviour as before, only related to the store:
Clicking a column writes the store name into the
store input and filters the table to this plant (the active
column carries an accent frame via CSS class, because
`ColumnMicroChartData` knows no selected state – its
`press` event returns the clicked column directly); clicking the
active column again or "Alle anzeigen" removes the filter. The
status bar chart was completely removed (view, controller,
CSS); the status filter ComboBox in the filter bar remains
independently operable. Verified by headless rendering (seed basis:
1000 Zürich HB CHF 5'588, 3000 Bern Welle CHF 3'705, 4000 Luzern
CHF 1'234, Total CHF 10'527; click on column 1000 → 4 rows,
click again → 9 again).

### Fix round 5: No more free-text user, real error messages

The user had entered the free-text user "luisa" in the action dialog;
the server rejected the action and the UI showed only
a meaningless "Error" dialog. Two changes:

1. **Unknown users can no longer be entered:** The
   `userId` parameter of the three bound actions
   (`markReviewedBound`, `releaseBound`, `createPurchaseOrderBound`)
   now has a **value list with fixed values** on the new
   read-only entity `DemoUsers` (USER01–USER04): Fiori Elements
   thus renders the parameter in the action dialog as a selection list
   instead of a free-text field. (An enum type alone is not enough – CAP
   maps it for action parameters as `Edm.String` and FE continues to show
   a text field; checked via `$metadata` + rendering.) In the
   freestyle app the user had always been a `Select` box with
   exactly these four entries (list, detail and inbox view).
2. **Error texts are no longer swallowed:** All
   action errors of the freestyle controllers now run via a
   `fnErrorText` helper, which extracts the real German server message from
   `error.details[]` / `error.message` of the OData V4 error –
   with $batch errors, `e.message` often carries only the
   generic "Error", while the rule message (segregation of duties,
   blocked checks, unknown user) is in the error object.
   A generic "Error" is never shown alone any more.


### Fix round 6 (freestyle UI): layout in Fiori Elements style (user's request)

The freestyle app now speaks the same layout language as the
Fiori Elements app – pure view layout, **no** change in behaviour
(all controls, IDs, bindings and handlers unchanged, controller and
service untouched):

- **List = List Report** (`sap.f.DynamicPage`): Title area
  "Meine Anträge" with the demo user selection, the filter bar in the
  collapsible page header, below it the visual filter card and the
  table as before.
- **Detail = Object Page** (`sap.uxap.ObjectPageLayout`): Header with
  quotation number, store, status and the key figures (amount, plant,
  source, quotation date, PO number); sections via the anchor bar:
  **Antragsdaten** (with segregation of duties note and form),
  **Positionen**, **Original-Beleg**, **Aktionen**, **Ablauf /
  Historie**. The former cards have been transferred into the sections.
- For this, `sap.uxap` and `sap.f` are newly in the libraries of the
  freestyle manifest.
- Verified by headless rendering: List and detail render in the new
  layout; example A import (NEU row), detail navigation,
  user change + confirm item + "Als geprüft markieren"
  (status becomes Geprüft) and the column filter incl. "Alle anzeigen"
  work as before.

### Fix round 7 (freestyle UI): visual filter chart uses the card width

The user found the chart card "hässlich": The three columns stood
as a narrow block in the left third of the wide card, the rest was
empty space, and with skewed data (store Zürich HB CHF 20'868
versus Bern 3'705 / Luzern 1'234) the small columns shrank to
barely visible stubs. Cause: The `ColumnMicroChart` limits
its inner container (`.sapSuiteClMCVerticalAlignmentContainer`)
by default to max. 20 rem width and 5.875 rem height. Correction only in the
view layer (`List.view.xml` + `css/style.css`, behaviour, data and
controller unchanged):

- Control height 10 rem → **14 rem** (plot height ≈ 197 px), the
  card height hugs the content (no more `min-height` on
  the card body).
- The factory caps are lifted for this chart via CSS
  (`max-width/max-height: none`), the columns are distributed via
  `justify-content: space-around` over the full card width,
  column width max. 5 rem (value labels like "CHF 20'868" remain readable without
  ellipsis), plus a visibility lower limit for the inner bars
  (0.25 rem), so that dominated stores also remain recognisable as a short column
  – height ratios and exact labels unchanged.
- Verified by headless rendering in both data situations: Seed
  (5'588 / 3'705 / 1'234 → 197 / 131 / 43 px) and skewed
  (20'868 / 3'705 / 1'234 → 197 / 35 / 12 px); click filter and
  "Alle anzeigen" work as before (incl. active column).

### Fix round 8 (freestyle UI): design fine-tuning list + detail

At the user's request ("ästhetisch hochwertiger, wie die
FE-App") a deliberate polish pass over the whole
freestyle app – strictly in the Horizon/Fiori design language and only in
the view layer (no behaviour, binding, ID or
controller change):

- **Card grid:** The list now stands in the same card form
  (`.alpCard`) as the visual filter; uniform spacing
  (content gap 1 rem, filter bar in the same grid).
- **Table columns with fixed widths** (supplier no. 8 rem,
  store no. 7 rem, store 14 rem, amount 11 rem right-aligned with
  header line, status 12.5 rem, source 8.5 rem, PO number 10.5 rem;
  supplier flexible): no more wrapping names, no
  overly wide empty columns; comfortable row height, tabular digits
  for amounts.
- **Exactly one emphasised primary action per view:** "Freigeben" remains
  Emphasized; "Bestellung anlegen" (list + detail) is now neutral
  (Default instead of Accept green), "Bestätigen" in the items neutral
  (instead of Attention orange). The contextual button "Änderungen
  speichern" of inline editing remains unchanged.
- **Detail header:** The amount is now the leading key figure
  (1.375 rem, bold), the other header values one level quieter;
  larger key figure spacing.
- **Two-column forms:** Request data and process/history use
  `columnsL/XL = 2`; the column separation runs via headless
  `core:Title` elements (implicit containers of the SimpleForm).
  Note: `FormContainer` elements directly in the SimpleForm are in
  UI5 1.120 **not** permitted – the SimpleForm interprets them as
  form fields and the view does not load (verified by minimal test).
- **Total row of the items as column mirror:** The former
  toolbar (total via `ToolbarSpacer` at the right table edge) has been
  replaced by an HBox that replicates the column widths of the table
  (material text flexible, then 7/9/10/6/16 rem) – the
  total amount now stands exactly under the total column
  (measured by rendering: right edge 1192 px = column edge).
  The save button of inline editing has been taken over unchanged into the
  row.
- **Quiet secondary texts:** Action hints and the document hint in
  smaller, muted font (`.alpActionHint` / `.alpMutedText`).
- Verified by headless rendering (list, detail, skewed chart situation)
  and compared with the FE app: same card, typography and
  button language; column filter and detail navigation unchanged
  functional.

### Inline editing of the items (freestyle detail)

User's request: Correct values directly in the cell instead of
via a form. There is no SmartTable for this – it is an
OData V2 control, the service speaks OData V4. Implementation with the
existing stack in the items table of the freestyle detail page:

- **Where/what:** Only in status **Entwurf** do the columns **Menge**
  and **Einzelpreis** render as input fields (the material text was already
  a field before); all other statuses show plain text. Changed
  rows are marked (highlight), a button **"Änderungen
  speichern"** in the items header appears only when there are open
  changes. Until the click, nothing goes to the server (own
  update group `itemChanges` of the table binding).
- **Save path = action `correctItems`** (unbound, parameters
  `requestID` + `corrections[]`), not item PATCH: The
  OData V4 model of UI5 does not submit changes to
  child entities of an **active** draft root node
  (`submitBatch` hangs or "can only be modified via its
  root entity") – experimentally verified. The action thus follows
  the same pattern as all other mutations of the freestyle app.
- **Server remains authority:** The handler checks status (only
  Entwurf), item membership and the **packaging unit
  (rule 221)** with exactly the message of the error catalogue, calculates
  item and header totals anew and runs in a transaction –
  a rejection (HTTP 400 with German message) rolls everything
  back; the UI shows the server message in the dialog and resets the
  cells to the last saved state.
- **Direct PATCH path additionally repaired:** For header fields (and
  generic item PATCHes, e.g. from the FE draft world) the
  service now carries `@odata.draft.bypass` on `PurchaseRequests`
  and `PurchaseRequestItems`; previously CAP rejected every direct PATCH
  on active instances with 501. `before/after UPDATE` handlers
  recalculate item total and header total server-side and
  also check the packaging unit.
- **Display fix included:** The quantity/price fields are no longer
  native number inputs – these show grouped values from
  1000 (e.g. `2,000.000`) as empty; parsing/formatting is done by the
  Decimal type of the binding.
- **Verification:** Headless browser (CDP) + API checks: Entwurf →
  fields editable, saving updates total row and
  header amount (1'312 → 1'602 at quantity 6→8); Freigegeben → only text;
  quantity 2100 with packaging unit 500 → German error dialog,
  values reset, DB unchanged.

---

## 3. The five examples

| # | Example | Content | Expected result |
|---|---|---|---|
| **A** | Standard quotation | Retail Bedarf AG, store Zürich HB (plant 1000), 8 items: Einkaufswagen 10 × 189.00 (Conf 0.97), Regalelement 12 × 145.00 (0.88), POS-Terminal 2 × 1'150.00 (0.93), Preisschilder-Set 50 × 6.40 (**0.66**), Tragetaschen 500 × 0.85 (**0.74**), Einkaufskorb 40 × 12.50 (0.92), Warenschild-Halter 200 × 1.90 (0.84), Anlieferung 1 × 85.00 (**0.59**). Total **CHF 7'640.00**, 3 items < 0.80. | After confirming the 3 low items and the full chain: **Purchase order is created**. Note: The RETURN table contains a W message (POS terminal is 25 % above contract price, see check 220). |
| **B** | Quotation with problems | Retail Bedarf AG, plant 1000, quotation in **EUR**, total 5'813.45. Items: Einkaufswagen (clean), Gartenmöbel-Set (not listed → E 219), "Dekoration nach Absprache" as free text without material number (→ E 217), POS-Terminal at 1'150.00 (+25 % above contract price → W 220), Tragetaschen 537 pieces (no 100-unit → E 221). | Creation fails with 3 E + 2 W. Delete/correct faulty items (e.g. Tragetaschen to 500) and create again → **Purchase order is created**. |
| **C** | Expired / site closed | Retail Bedarf AG, **plant 2000 store Winterthur (closed)**, quotation ANG-2026-1250, valid until 15.12.2026 (expired), total CHF 756.00. | Creation fails with E 213 (site closed) + E 214 (quotation expired). |
| **D** | New store opening | Project order for store Zürich HB: Regalelemente, Einkaufswagen, POS terminals (at contract price 920.00), Kühlregal-Theke 4'850.00, Warensicherung EAS 4'500.00. Total **CHF 24'500.00**. | Chain runs cleanly, creation fails on E 898 (release limit / competence regulation) and E 216 (store budget CHF 8'000). **No purchase order.** |
| **E** | Local direct supplier | Bäckerei Muster AG, 3 food items (Gipfeli, Zopf, Sandwich-Platten), total **CHF 381.00**. Delivery date Tuesday 05.01.2027; Sandwich-Platten incorrectly captured with 8.1 % instead of 2.6 % VAT; one item < 0.80. | **Purchase order is created**, RETURN contains S + W 224 (delivery days) + W 225 (VAT rate). Corresponds to e-mail MAIL-002. |

Additionally, nine seed requests in all statuses are in `db/data/`
(`scan2po-PurchaseRequests.csv` + `scan2po-PurchaseRequestItems.csv`,
21 items). They are loaded into the SQLite DB on deploy and are
immediately playable in the list (workflow fields filled matching the status;
the three created purchase orders would have passed the checks from section 5):

| Quotation | Status | Store | Supplier | Source | Total CHF | Purchase order |
|---|---|---|---|---|---|---|
| ANG-2026-1301 | Entwurf | Zürich HB (1000) | Retail Bedarf AG | PDF | 1'312.00 | – |
| ANG-2026-1310 | Entwurf | Bern Welle (3000) | Druckerei PrintPlus AG | Foto | 430.00 | – |
| ANG-2026-0913 | Geprueft | Zürich HB (1000) | Bäckerei Muster AG | E-Mail | 381.00 | – |
| ANG-2026-0777 | Geprueft | Luzern (4000) | Elektro Steiner AG | PDF | 740.00 | – |
| ANG-2026-0450 | Freigegeben | Zürich HB (1000) | Reinigung Sauber AG | PDF | 1'440.00 | – |
| ANG-2026-1305 | Freigegeben | Bern Welle (3000) | Retail Bedarf AG | E-Mail | 2'295.00 | – |
| ANG-2026-1290 | BestellungAngelegt | Zürich HB (1000) | Retail Bedarf AG | PDF | 2'455.00 | 4500000101 (by USER04) |
| ANG-2026-0914 | BestellungAngelegt | Luzern (4000) | Bäckerei Muster AG | E-Mail | 494.00 | 4500000102 (by USER01) |
| ANG-2026-1311 | BestellungAngelegt | Bern Welle (3000) | Druckerei PrintPlus AG | Foto | 980.00 | 4500000103 (by USER03) |

---

## 4. Segregation of duties (Segregation of Duties)

The app runs with mocked auth; the UI therefore offers a selection of four
demo users, whose ID is passed as `userId` to every action and
is checked **server-side** against the role. Violations are
aborted immediately with `req.reject(403, …)` (deliberately not `req.error`, which
would only collect errors).

| User | Name | Role | May |
|---|---|---|---|
| USER01 | Anna Erfasser | Creator | Create request, upload/photo extraction, import e-mail |
| USER02 | Peter Prüfer | Reviewer | Confirm items < 0.80 (`confirmItem`), mark as reviewed |
| USER03 | Laura Freigeber | Releaser | Release |
| USER04 | Karl Einkäufer | Buyer | No exclusive rights any more — may, like everyone else, create the purchase order from `Freigegeben` onwards |

Rules (four-eyes principle):

1. **Erfasser ≠ Prüfer**: Whoever captured the request (`uploadedBy`) may
   not review it themselves.
2. **Prüfer ≠ Freigeber**: Whoever reviewed (`reviewedBy`) may not
   release it themselves.
3. **Creating a purchase order is open from release onwards**: The only precondition
   is the status `Freigegeben`. The **release is the controlled
   gate** of the chain — up to then the role and four-eyes rules apply
   strictly. After that, **every** authorised user may create the purchase order
   (in the detail button as in the list action); there is no
   buyer exclusivity any more. Who created it is in `poCreatedBy`
   and in the history.
4. Who executed which step when is in the workflow fields
   (`uploadedBy/At`, `reviewedBy/At`, `releasedBy/At`, `poCreatedBy/At`)
   and is displayed in the detail view under "Ablauf / Historie". Buttons are
   activated/deactivated depending on role and status; server errors appear
   as MessageBox.

**Technical note (draft fix):** `PurchaseRequests` is
`@odata.draft.enabled`. Newly created records lie until activation in
the **draft table**, not in the active table. All custom actions
therefore use the helper `findRequest` in `srv/service.js`: first search in the
active entity, then fall back to the drafts entity (incl.
`DraftAdministrativeData_DraftUUID` for the draft items) and execute reads/
updates against the table in which the record actually lies.
Without this fallback, freshly created requests are invisible to the actions.

---

## 5. Exceptions / error scenarios (BAPI RETURN catalogue)

Data-driven checks in `srv/mock-po.js` (function `runChecks`) with
mock master data in `srv/mock-masterdata.js`: **4 plants/stores** —
**1000** store Zürich HB (open, remaining budget CHF 8'000), **2000** store
Winterthur (closed), **3000** store Bern Welle (open, CHF 5'000),
**4000** store Luzern (open, CHF 3'000) —, **21 materials** in the
categories store supplies, IT/POS, equipment, services, print, electrical,
food and seasonal (each with listing per plant and contract price) and
**8 suppliers** with their own characteristics (among others blocked, EUR currency,
own minimum order value CHF 500, delivery days Mon/Wed/Fri, cleaning,
print and electrical trade supplier). All applicable lines are
collected; each E line prevents creation.

| No. | Type | Trigger | Message (short form) |
|---|---|---|---|
| 212 | E | Supplier blocked in the master record (characteristic `blocked`, demo supplier „Alte Handels GmbH (gesperrt)"; fallback heuristic: name contains „gesperrt") | Lieferant ist gesperrt – Bestellung kann nicht angelegt werden |
| 213 | E | Plant/store closed (plant 2000) | Betrieb … ist geschlossen — keine Bestellung möglich |
| 214 | E | `quoteValidTo` („Gültig bis") lies in the past | Angebot abgelaufen — neues Angebot anfordern |
| 215 | E | Total amount < CHF 150 (minimum order value) | Mindestbestellwert des Lieferanten nicht erreicht |
| 216 | E | Total amount > remaining budget of the store (CHF 8'000) | Budget der Filiale überschritten |
| 217 | E | Item without material number (free text) | Position ohne Materialnummer — Materialstamm prüfen |
| 218 | E | Material number not in the mock master data | Material nicht im Materialstamm gefunden |
| 219 | E | Material not listed for the plant (e.g. Gartenmöbel-Set 100008) | Material für Filiale … nicht gelistet |
| 220 | W | Quotation price > 10 % above contract price (POS-Terminal: 1'150.00 vs. 920.00 = +25 %) | Preisabweichung … % über Vertragspreis |
| 221 | E | Quantity not divisible by packaging unit (Tragetaschen 100005: only 100 units) | Nur in Verpackungseinheiten zu 100 bestellbar |
| 222 | E | Seasonally listed material outside 01.11.–31.12. (Weihnachtsbaum 100007, check against the delivery date) | Nur saisonal gelistet (01.11.–31.12.) |
| 223 | W | Quotation currency ≠ CHF (e.g. EUR in example B) | Angebot in EUR — Bestellung erfolgt in CHF, Kurs prüfen |
| 224 | W | Supplier bakery and delivery date not Mon/Wed/Fri | Lieferant liefert nur Mo/Mi/Fr — Liefertermin prüfen |
| 225 | W | Food item with VAT ≠ 2.6 % | MwSt-Satz prüfen: Lebensmittel 2.6 % erwartet |
| 898 | E | Total amount > CHF 10'000 (release limit) | Überschreitet das Freigabe-Limit — Freigabe durch Leiter Einkauf erforderlich (Kompetenzordnung) |

Success message: S / 06 / 311 "Normalbestellung unter der Nummer …
angelegt" (real standard message from BAPI_PO_CREATE1, number in
MESSAGE_V1). Idempotency: S / BAPI / 002. All RETURN lines carry the
full BAPIRET2 form incl. PARAMETER (`POHEADER`/`POITEM`) and ROW
(0 = header check, otherwise item number 10/20/…) — field list and
persistence see "Vervollständigte BAPI-Daten" in section 2.

---

## 6. Real-world relevance for retail

The process **quotation → review → release → purchase order** is
real in retail — for **indirect purchasing and project needs**
(tail spend):

- **New openings and conversions** of stores (shopfitting, refrigeration,
  POS/IT, security) are procured project-wise via quotations.
- **Local direct suppliers** (bakery, butcher, flowers, regional
  products) deliver directly to the store and quote via PDF/paper.
- **Services** (cleaning, repairs, winter service, maintenance)
  run via quotations with an approval chain.
- **Seasonal and promotional purchases** are time-critical and often not
  catalogued.

**Goods replenishment** (merchandise) works differently, however:
It runs automatically via forecasting and auto-replenishment from the
distribution centre — without quotation and without manual approval. This
scenario is deliberately **not** modelled by the app; it models the
indirect, project-related side of purchasing, in which paper and
PDF quotations from small suppliers without system connection ("long tail")
are transferred into a structured SAP process.

---

## 7. Productive architecture (target picture)

This is how the same solution would be operated productively on SAP BTP — the
process logic stays the same, the mocks are replaced by real services:

- **Entry**: Tile in **SAP Mobile Start / SAP Build Work Zone**;
  store staff capture quotations on mobile (photo), purchasing works on
  desktop. Sign-on via **SAP Cloud Identity Services (IAS)** with
  real identities and roles instead of demo users.
- **E-mail inbox**: **SAP Integration Suite** monitors the
  purchasing inbox (mail adapter / Microsoft Graph), separates attachments,
  deduplicates via the message ID and passes them to the pipeline.
- **Extraction**: **SAP Document Extraction** (real AI) replaces
  `mock-dox.js`; supplier-specific templates improve the
  recognition rate, low confidences continue to control manual
  review.
- **Checks against S/4 in real time** via released APIs instead of
  mock master data: supplier status (Business Partner, incl. blocks),
  material master and **listing**, contract prices from framework agreements,
  budget from Controlling.
- **Purchase order creation**: Call of **API_PURCHASEORDER_PROCESS_SRV**
  (OData API via `BAPI_PO_CREATE1`) in the S/4 system — real purchase order number,
  afterwards goods receipt, invoice verification and payment in the core system.
- **Approval**: Release workflow in **SAP Build Process Automation**,
  tasks in the **SAP Task Center**; the value limits of the competence regulation
  determine the approver automatically, the four-eyes principle is enforced via
  the IAS identities.
- **Events & operations**: **SAP Event Mesh** publishes events
  (purchase order created, creation failed, limit exceeded),
  **Alert Notification** and an exception cockpit ensure that
  errors do not remain lying around.
- **Documents & audit**: Original documents are in the **SAP Document
  Management Service** and are linked to the request; **before
  storage, the SAP Malware Scanning Service scans every upload**
  (the local demo only checks file type by magic bytes and size —
  that does not replace a virus scan); the
  workflow log (who, what, when) serves as an auditable
  audit log.

---

## 8. Project structure (excerpt)

| File | Content |
|---|---|
| `db/schema.cds` | Data model: `PurchaseRequests`, `PurchaseRequestItems`, `SourceDocuments` (original documents), `EmailInbox` (not persistent) |
| `srv/service.cds` | Service definition with actions (`uploadAndExtract`, `confirmItem`, `markReviewed`, `release`, `createPurchaseOrder`, `importEmail`) |
| `srv/service.js` | Action logic, role check, `findRequest` (draft fallback) |
| `srv/mock-dox.js` | Mock of document extraction (5 example variants) |
| `srv/mock-po.js` | BAPI simulation incl. RETURN exceptions catalogue |
| `srv/mock-masterdata.js` | Mock master data: 4 stores/budgets, 21 materials (listing, contract prices, packaging units, season), 8 suppliers with characteristics, limits |
| `srv/mock-mail.js` | Mock inbox (3 fixture mails, import status) |
| `app/review/webapp/` | SAPUI5 app (list, detail and inbox view) |
| `app/review/webapp/sample/beispielrechnung.pdf` | Example quotation A as PDF |
| `app/fiori-elements/` | Fiori Elements app (list report + object page, purely annotation-driven) |
| `examples/po-payload-example.json` | Example of a PO payload |

All data are fictitious example data ("(Beispiel)"), no real
company or personal data.

---

## 9. Fiori Elements version

In addition to the hand-built freestyle app there is a **generated
Fiori Elements app** on the same backend — list report + object page,
rendered completely from the annotations in `app/fiori-elements/annotations.cds`
(no own view/controller code).

### Opening (locally)

After `npx cds deploy --to sqlite:db.sqlite` and `npm start`:

**http://localhost:4004/fiori-elements/webapp/index.html**

(Freestyle app unchanged: http://localhost:4004/review/webapp/index.html)

Note on the model: `cds serve` only loads `*.cds` that lie directly in `db/`,
`srv/` or `app/`. So that the annotations of the FE app get into the
served model (and into `$metadata`), `srv/index.cds` pulls them in
via `using`.

### Included

- **List Report** with the columns supplier no.
  (vendor no., field `supplierId`), supplier, quotation number, store no.
  (plant, field `plant`), store, amount (with currency), status (with criticality: Entwurf neutral,
  Geprüft Information, Freigegeben/"Bestellung angelegt" Success),
  source and PO number; filters for supplier, status, store and
  source; value helps for supplier and store (from the
  distinct values of the service, entities `Suppliers` / `Plants`).
- ~~**Analytical donut** via `@UI.Chart`~~ **removed:** The FE macros
  load the library `sap.chart` for a chart; the public
  UI5 CDN (ui5.sap.com) does not deliver it for 1.120.0
  (`sap/chart/library-preload.json` → 404, ModuleError in
  `sap/fe/macros` loadChart, app remained white). The FE app is therefore
  a pure list report + object page; the bar chart remains reserved for the
  freestyle app (there `sap.suite.ui.microchart`, available from the CDN).
  The server-side `$apply` aggregation continues to work
  (verified by query) – only the chart lib is missing.
- **Object Page** with header field group (amount, store, source,
  quotation date, PO number, status) and items as a table.
- **Section "Bestellung (BAPI_PO_CREATE1)"** on the object page,
  as soon as a purchase order has been created: header data of the persisted
  purchase order (among others payment terms as code), items incl.
  tax code and delivery date, and the RETURN table
  (BAPIRET2) — details in section 2, "Vervollständigte BAPI-Daten".
- **The three workflow actions** as buttons in list and object page:
  "Als geprüft markieren", "Freigeben", "Bestellung anlegen".

### Default values for manual creation (FE "New Object")

The creation page of the FE app starts with almost empty fields. So that
a request can be created via "Create" without typing, the
server fills **empty** fields on creation (events `NEW`/`CREATE`, for
safety again on activation `SAVE` in `srv/service.js`).
User input always wins; no check is weakened:

| Field | Default when field is empty |
|---|---|
| Quotation number | Next free number `ANG-<Jahr>-<NNNN>` (maximum over active requests **and** drafts + 1, e.g. `ANG-2026-1312`) |
| Quotation date | Today |
| Store (plant) | `1000`; the store name (`storeName`) is supplemented from the plant |
| Source | `Manuell` (new enum value next to PDF / Photo / Email; the freestyle list shows it as „Manuell" and offers it in the source filter) |
| Status | `Entwurf` |
| Currency | `CHF` |
| Supplier | Remains empty – creation succeeds even without it (not a mandatory field, list and detail cope with it) |

### Actions and user context

Fiori Elements needs **bound** actions; the service provides the
wrappers `markReviewedBound`, `releaseBound` and
`createPurchaseOrderBound` on the entity for this. They call exactly
the same logic as the unbound actions of the freestyle app
(a common implementation per step in `srv/service.js`) —
role check and **segregation of duties apply unchanged**.

Since there is no real login in this demo, the acting
demo user is passed as **action parameter `userId`**: Fiori
Elements automatically shows an input dialog for this when the action is triggered.
Valid values: `USER01` (Anna, Erfasser), `USER02`
(Peter, Prüfer), `USER03` (Laura, Freigeber), `USER04` (Karl,
Einkäufer). Example: Marking a request as `USER01` "als geprüft markieren" is
rejected by the server with the segregation of duties message; with `USER02`
(after confirming uncertain items) it works.

### Feedback from the workflow actions (visible messages)

Every click on one of the three workflow actions shows a message in the FE app
– success as well as errors:

- **Success:** The bound actions report via `req.info(...)`
  (CAP `sap-messages`) a complete sentence that Fiori Elements
  shows as an information dialog: "Antrag wurde als geprüft markiert.",
  "Antrag wurde freigegeben." or "Bestellung **4500000123** wurde
  angelegt." (number from the real action result, not hard-coded).
- **Error:** Rule violations (segregation of duties, blocked
  checks) come back as server errors with the German message text
  and appear in the error dialog – never a bare
  "Error" again. The blocked PO case too (RETURN table with
  E messages, `poNumber = null`) is turned into a real error in the bound wrapper with
  the first blocking message; the freestyle app
  continues to use the unbound action with the soft RETURN response.
- The standard feedback from Create/Delete (draft framework)
  remains unchanged.

### Deliberately omitted (only in the freestyle app)

- Demo user switcher in the header line
- Example selection (A–E) and upload dialog
- Mock e-mail inbox

The upload/import entry remains reserved for the freestyle app; the
FE app shows all requests (incl. those created there, with
NEU marking in the freestyle list) and executes the review and
release workflow.

### White page fix (verified by headless browser rendering)

The FE app remained white in the browser, although all HTTP/module checks
were green. Proven and fixed as a threefold cause by real rendering (headless Chromium):

1. **Height 0 (the actual white page):** The hand-built
   `index.html` lacked the standard full-height CSS of the generated
   FE apps. The component UI area and the DynamicPage collapsed to
   height 0 – the app was completely built in the DOM, but invisible.
   Fix: `html, body, body > div, #container, #container-uiarea { height: 100%; }`
   in the `<style>` of `index.html`.
2. **No initial load / "NewPage" warning:** In the manifest,
   `initialLoad: true` must stand directly in the `settings` of the list report target
   (not in the `tableSettings`), and the navigation needs
   the entity set key:
   `"navigation": { "PurchaseRequests": { "detail": { "route": "PurchaseRequestsObjectPage" } } }`
   (as in the official CAP FE template). Previously the list showed
   only "To start, set the relevant filters and choose Go" and threw the
   warning "creation mode 'NewPage' … navigation configuration missing".
3. **`Component-preload.js` 404:** The only hard console error message
   (404 + MIME refusal, CAP fallback delivers HTML). Fixed by a
   real `Component-preload.js` generated with the UI5 tooling (`ui5 build preload`)
   in the webapp folder (contains component + manifest;
   regenerate on manifest changes!).

After the fix, the list renders all 9 requests immediately by headless rendering
(screenshot + DOM verified); the freestyle app renders
unchanged. Remaining console entries are standalone noise
(LREP flex 404 "Application startup continues", P13n deprecation,
`storeInnerAppStateAsync` without ushell) and block nothing.

## 10. BTP deployment (packaging prepared, no account yet)

Status: The deployment packaging is fully prepared and locally validated,
but there is still **no BTP account** – nothing has been deployed.
Goal: On account day (SAP Free Tier reply pending) the
deployment is a guided run-through instead of a new project.

### What is prepared now

| Building block | File(s) | Content |
|---|---|---|
| MTA descriptor | `mta.yaml` | Modules: CAP service (`gen/srv`), HANA deployer (`gen/db`), AppRouter, both frontends as HTML5 apps + content module. Resources: HANA (`hana`, plan `hdi-shared`), XSUAA (`application`), HTML5 Application Repository (`app-host` + `app-runtime`), Destination (`lite`, without content) |
| Profile switching | `package.json` (`cds.requires`) | Default/local: SQLite + demo auth as before. Profile `production`: DB `kind: "hana"` (driver `@cap-js/hana`) + auth `kind: "xsuaa"` (`@sap/xssec`). No code fork – only configuration |
| XSUAA role model | `xs-security.json` | Scopes + role templates for the four business roles **Erfasser, Pruefer, Freigeber, Einkaeufer** (1:1 to the demo roles USER01–USER04) |
| AppRouter | `approuter/` (`xs-app.json`, `@sap/approuter`) | Single entry point. Routes: `/review/**` → freestyle app, `/fiori-elements/**` → FE app (both from the HTML5 repo, runtime service), `/odata/v4/scan-to-po/**` → CAP service (destination `scan-to-po-srv` from the `srv-api` provides, `forwardAuthToken: true`, CSRF protection on). `authenticationMethod: "route"` (XSUAA) |
| UI ZIP helper | `tools/make-app-zip.js` | Dependency-free ZIP writer; the MTA build uses it to zip both `webapp` folders under the app names (`scan2po.review.zip`, `scan2po.fiorielements.zip`, manifest.json at the ZIP root) |

### Identity: demo locally, JWT in production (honest interim status)

- **Locally nothing changes**: The demo flow (`userId` parameter +
  `DEMO_USERS`, mocked auth) runs exactly as before – verified by smoke test
  before/after (9 requests, CHF 10'527, workflow action and
  four-eyes rejection identical).
- **In the production profile** the service reads the actor from the JWT:
  `srv/service.js` contains `resolveActor`/`actorFromJwt` for this – strictly
  additive and only active when the `production` profile runs. ID =
  `req.user.id`, role = first of the four business roles that the user
  has via role collection (`req.user.is(...)`). The four-eyes comparisons
  then run via the real user ID; the `userId` parameter is
  ineffective in production.
- **Deliberately not faked**: The assignment of real users to role
  collections happens in the BTP cockpit and can only be created with a real account
  and verified end-to-end (login → token → role →
  four-eyes with two real users). CDS-side `@requires` restrictions
  were intentionally not added – the role logic remains in the
  action handlers as locally.

### Deployment sequence on account day (exact)

Prerequisites: Subaccount + running **SAP HANA Cloud instance** (must
be created/started beforehand in the HANA Cloud cockpit – the MTA only creates
the HDI container), entitlements for `hana/hdi-shared`,
`xsuaa/application`, `html5-apps-repo` (`app-host`, `app-runtime`),
`destination/lite`; `cf` CLI logged in (`cf login`, API endpoint of the
region, org + space selected).

```bash
# 1. Build-Artefakte für das production-Profil erzeugen (gen/srv + gen/db)
CDS_ENV=production npx cds build

# 2. MTAR bauen (mbt = Cloud MTA Build Tool)
mbt build --mtar scan-to-po.mtar        # Ergebnis: mta_archives/scan-to-po.mtar

# 3. Deployen – legt in dieser Reihenfolge an: Service-Instanzen
#    (HDI-Container, XSUAA, HTML5-Repo Host/Runtime, Destination),
#    dann DB-Deployer (HDI-Deployment der Tabellen/Views), dann
#    CAP-Service, HTML5-Inhalte und zuletzt den AppRouter.
cf deploy mta_archives/scan-to-po.mtar

# 4. Prüfen
cf apps                                 # srv, db-deployer (stopped ok), approuter laufen
# Einstieg: URL der scan-to-po-approuter-App öffnen -> XSUAA-Login ->
# Freestyle-App; FE-App unter /fiori-elements/
```

### What remains account-dependent (not part of this packaging)

1. **HANA Cloud instance** provision/start and assign to the subaccount
   (the MTA only references the `hdi-shared` container).
2. **Role collections** create in the BTP cockpit (one per business role
   with the role template of the same name from `xs-security.json`) and assign to the
   real users; afterwards verify the four-eyes chain with two real
   logins (see above).
3. **DOX**: Subscribe to Document Information Extraction service + create service
   key, then replace `srv/mock-dox.js` with the real REST call
   (interface/result shape remain the same). Until then
   the extraction remains the mock even on BTP.
4. **Destination towards S/4**: Destination service instance is created via MTA,
   but without content. A destination (e.g. `S4_PO_API` via
   Cloud Connector) only arises when a real S/4 system is reachable
   – **until then purchase order creation remains the BAPI mock**, even after
   a BTP deployment.
5. **Event Mesh / Integration Suite** continue to be only the target picture (§7),
   not part of this MTA.

### Validation status of this packaging (executed here)

- JSON/YAML syntax of all new files checked (package.json,
  xs-security.json, approuter/package.json, approuter/xs-app.json,
  mta.yaml); `node --check srv/service.js` ok.
- Local smoke test (default profile, fresh seed) **before and after** the
  service change: 9 requests, total CHF 10'527,
  `createPurchaseOrder` (USER04) successful, four-eyes rejection
  (`markReviewed` by the creator) with identical message text.
  Both UIs + `$metadata` via HTTP 200.
- `CDS_ENV=production npx cds build` runs through and creates `gen/srv`
  and `gen/db` (HDB tables/views).
- `mbt build` (Cloud MTA Build Tool 1.2.75) runs through; the created
  MTAR was opened and inspected: AppRouter, DB deployer and
  service ZIPs present, and the content module now contains both
  app ZIPs (`scan2po.review.zip` with 12 files, `scan2po.fiorielements.zip`
  with 4 files, each manifest.json at the root, ZIP integrity ok).
  (First build attempt had an empty content ZIP here – fixed by
  the custom builder ZIPs above.)
- **Not** verified (needs the account): `cf deploy` itself,
  XSUAA login/token flow and the HDI deployment against a real
  HANA Cloud instance.

## 11. Fix round 9 (2026-12-29): "Not Found" dialog on the detail page without a purchase order

**Symptom:** Freestyle detail page of a released request without a
purchase order (seed request `b0000000-0000-4000-8000-000000000005`,
quotation date 18.12.2026) opened the generic error dialog of the
OData V4 model with the text "Not Found".

**Root cause:** The bindings of the purchase order section
(`SimpleForm binding="{purchaseOrder}"`, tables
`{purchaseOrder/items}` and `{purchaseOrder/returnLines}`) fired their
requests even when the section was hidden via `visible` binding
and no purchase order existed yet. The server
responds to `GET PurchaseRequests(...)/purchaseOrder/items` in this
case in OData conformity with **404** (verified by curl: navigation itself
→ 204, `$expand=purchaseOrder` → 200, `/purchaseOrder/items` → 404) –
and the V4 model turns this into the dialog. Fiori Elements was not
affected (loads via `$expand` and hides the facet via `poFacetHidden`).

**Fix** (`app/review/webapp/controller/Detail.controller.js`,
`app/review/webapp/view/Detail.view.xml`):
- SimpleForm received the ID `poForm`.
- The three purchaseOrder bindings start **suspended** (onInit) and
  are only released via `_syncPoBindings()` when a purchase order exists for the request
  (`poNumber` set). On every route change
  (`_onPatternMatched`), suspension occurs again before `bindElement`,
  the change event of the element binding synchronises afterwards.
- Found and also fixed: missing `thisArg` in the `forEach` of
  `_poBindings()` – the callback used `this.byId` with the wrong `this`
  and would have triggered a TypeError in `onInit`.

**Verification** (Headless Chrome/CDP against local server, UI5
1.120.54 via local CDN mirror, since sandbox egress does not let ui5.sap.com through directly for Chrome):
- Request …005 (Freigegeben, without PO): Page renders completely,
  **no dialog, zero purchaseOrder requests**.
- Request …007 (with PO): Purchase order section shows 4500000101 incl.
  header data (NB/1000/ZB32 …), 3 items and RETURN line
  "S / 06 / 311 – Normalbestellung unter der Nummer 4500000101
  angelegt" – resume logic takes effect.
- Navigation 007 → 005 in the same session: no dialog, no
  purchaseOrder requests, section correctly hidden.
- Remaining 404s are previously known and non-critical:
  `Component-preload.js` (normal UI5 fallback probing) and the
  `SourceDocuments(...)` probing of the original document card (is intercepted in the
  code, no dialog).

Commit: `418e1c15` on `main` (private repo), blob SHAs verified against local
files.

## 12. Experiment: SmartTable page against OData V2 (2026-12-29)

**Goal:** Independent experiment page to try out SmartTable (Grid Table) on this
project – without touching the two existing frontends
(freestyle / Fiori Elements). Decision on a
possible full migration only after this experiment.

**Implementation:**
- **V2 adapter:** `@cap-js-community/odata-v2-adapter` (v1.16.4) installed as
  cds plugin – no further configuration needed, no
  change to `srv/`. The same service is thus additionally reachable under
  **`/odata/v2/scan-to-po`** (V4 remains
  `/odata/v4/scan-to-po`). The V2 $metadata is real V2 EDMX, the
  UI annotations of the FE app are converted by the adapter as well.
- **Experiment page:** new, independent UI5 app directory
  `app/smarttable-test/webapp/` (namespace `scan2po.smarttabletest`),
  OData model points to the V2 endpoint. Page: warning banner
  ("Versuchsseite zum Ausprobieren …"), SmartFilterBar +
  `sap.ui.comp.smarttable.SmartTable` with `tableType="Table"`
  (sap.ui.table.Table) and `editable="true"`, plus buttons
  "Änderungen speichern" (`submitChanges()`) and "Änderungen
  verwerfen" (`resetChanges()`) in the custom toolbar.
- **Local annotations** (`webapp/annotations/annotations.xml`, only
  wired for this app via manifest): own `UI.LineItem`
  (request number, supplier, store, amount, status, quotation date,
  delivery date, payment terms, purchase order number), `UI.SelectionFields`
  (supplier, status, store/plant, quotation date) and `UI.HeaderInfo`.
  **Experiment result annotations:** Terms must be written fully qualified
  (`com.sap.vocabularies.UI.v1.LineItem`). The
  otherwise usual notation with `edmx:Reference` + alias
  (`UI.LineItem`) is silently discarded by the annotation parser of the V2 model
  (file is loaded but not applied) – verified by
  marker annotation. With fully qualified terms
  the local annotations overlay those of the service as expected.

**Verification** (Headless Chrome/CDP, UI5 1.120.54 via local
CDN mirror; write tests on a DB copy, seed DB unchanged –
9 requests / CHF 10'527 checked again afterwards):
- **V4 regression:** List (9 / 10'527), detail `$expand`, action
  `createPurchaseOrder` (executed on the copy: PO 4500000123
  created) – everything as before the adapter.
- **Reading/display:** SmartTable renders all 9 requests with the
  local annotations; all cells are input fields
  (grid edit mode), date fields with date picker.
- **Editing works:** Changed a value in the page
  (payment terms of request …001), clicked "Änderungen speichern"
  → `$batch` changeset with `MERGE
  PurchaseRequests(ID=guid'…',IsActiveEntity=true)` → value verified via API
  as saved. Basis is direct PATCH/MERGE
  on **active** instances, which the service allows via `@odata.draft.bypass`
  – **no draft is run through** (no
  draft isolation, no activation; changes are immediately active).
- **Personalisation:** "View Settings" dialog with Columns (9/36),
  Sort and Filter – columns can be shown/hidden as expected.
- **Filter:** SmartFilterBar (own SelectionFields) – test
  Status = Entwurf returns exactly the 3 draft requests.
- **Export:** Excel export downloads `Einkaufsanfragen.xlsx` with the
  real data (content checked).
- **Draft behaviour via V2 (verified by API, default options,
  `fixDraftRequests=false`):** The function imports
  `PurchaseRequests_draftEdit` / `_draftPrepare` / `_draftActivate`
  work (key passed as query parameter; key
  in JSON body → 400). Process draftEdit → PATCH on draft →
  draftActivate writes correctly back into the active instance and
  deletes the draft. **Drafts do not appear in list reads**
  (collection only returns the 9 active instances) – the SmartTable
  thus never shows draft rows; a draft open in parallel in the FE app
  is invisible here (and conversely direct changes
  here would not see an open FE draft).

**Opening (locally, after `npm start`):**
- Experiment page: http://localhost:4004/smarttable-test/webapp/index.html
- V2 endpoint: http://localhost:4004/odata/v2/scan-to-po
  (V2 $metadata: http://localhost:4004/odata/v2/scan-to-po/$metadata)

**Conclusion / open points for a full migration:**
- SmartTable + Grid + V2 adapter is fundamentally runnable on this service
  – incl. inline edit, personalisation, filter and export.
- Editing deliberately bypasses the draft flow (direct change on
  active instances via draft bypass). Whoever needs draft isolation with
  activation must take the FE path (V4) or wire the
  draft process via the V2 function imports themselves –
  SmartTable alone does not do that.
- Status is displayed/edited as raw code (`Geprueft` instead of
  `Geprüft`, because `statusText` is a calculated, non-editable
  field).
- Grid Table is a desktop table (no responsive/m.Table
  variant in this configuration); the freestyle app remains the better choice for
  mobile devices.
- Bound actions (review/release/create purchase order) appear
  with the server annotations as table columns; with the local
  annotations of the experiment page they are hidden – for a
  full migration they would have to be rewired as buttons/actions.
- The mta.yaml/AppRouter does not yet know the experiment page (only
  local `cds serve` operation verified, no BTP deployment).
- **Fix (2026-12-29): White screen on the user's Mac.**
  Cause: The experiment page loaded UI5 from
  `https://ui5.sap.com/1.120.0/resources/…`. In the public
  1.120.0 distribution the file
  `sap/ui/fl/write/api/FieldExtensibility.js` is missing (HTTP 404); the
  SmartTable depends via `sap/ui/mdc/p13n/P13nBuilder` on this
  module → ModuleError → white page (proven by browser console on the
  Mac; the V2 endpoint itself was fine, the
  $metadata came back completely). In the sandbox test this was not
  noticed because there the complete version 1.120.54 ran from the start
  via the local mirror. **Fixed:** Bootstrap of the
  experiment page set firmly to
  `https://ui5.sap.com/1.120.54/resources/sap-ui-core.js`
  (only `app/smarttable-test/webapp/index.html` changed). The two
  other apps (freestyle / Fiori Elements) do not use SmartTable,
  are not affected and remain unchanged on 1.120.0.
  **Verified again** (Headless Chrome against the real
  1.120.54 CDN content via the local mirror; write tests on
  a DB copy, seed DB of the real project unchanged – afterwards
  checked 9 requests / CHF 10'527 again): List renders (9 requests),
  editing → "Änderungen speichern" → `$batch` (HTTP 202,
  changeset response 200) → changed payment terms verified via API as
  saved; "View Settings" dialog (personalisation)
  opens and closes; Excel export downloads `Einkaufsanfragen.xlsx`;
  filter Status = Entwurf shows exactly the 3
  draft requests. No FieldExtensibility 404, no ModuleError.
  (The 404s that continue to occur are previously known and harmless: the
  `Component-preload.js` probe and the LREP flex endpoints
  `/sap/bc/lrep/flex/…`, without which startup expressly continues.)
  On the Mac, after `git pull`, restart the server and hard reload the page
  (Cmd+Shift+R).

## 13. SmartTable migration of the freestyle list (2026-12-29)

**Decision:** After the experiment in section 12, the user
expressly approved the SmartTable form and ordered the formal
migration ("SmartTable direkt das M Table ersetzen"). The
list of the freestyle app (`app/review/webapp`) now runs productively
on the SmartTable; the experiment page (`app/smarttable-test`) remains
unchanged, the Fiori Elements app is untouched.

**Changed files** (freestyle app only):
- `app/review/webapp/view/List.view.xml` – rebuilt:
  SmartFilterBar in the DynamicPage header, below it the visual filter
  (ColumnMicroChart, unchanged) and the SmartTable
  (`sap.ui.comp.smarttable.SmartTable`, `tableType="Table"`,
  `editable="true"`) with its own Grid Table as content
  (multiple selection + navigation row action). The custom toolbar of the
  SmartTable carries all previous actions: E-Mail-Eingang, the three
  workflow actions on the selection (Als geprüft markieren /
  Freigeben / Bestellung anlegen), Foto aufnehmen, PDF hochladen
  (menu incl. examples A–E) and "Änderungen speichern /
  verwerfen" for cell editing.
- `app/review/webapp/controller/List.controller.js` – model split
  and new wiring (see below); removed were the
  hand-built filter bar (input fields, value helps, sorting
  selection – replaced by SmartFilterBar + personalisation).
- `app/review/webapp/annotations/annotations.xml` – NEW: local
  annotations for the SmartTable (LineItem / SelectionFields /
  HeaderInfo, fully qualified terms as in the experiment). Status column
  shows `statusText` incl. criticality colour from `statusCriticality`.
- `app/review/webapp/manifest.json` – additional OData V2
  data source entry (`v2Service` + `localAnnotations`), named
  model `v2` (TwoWay, Batch) and the libs `sap.ui.comp` /
  `sap.ui.table`.
- `app/review/webapp/index.html` – Bootstrap raised to UI5 **1.120.54**
  (reason as in section 12: In the public
  1.120.0 distribution `sap/ui/fl/write/api/FieldExtensibility.js` is missing,
  without which the SmartTable remains white with ModuleError).

**Architecture: V2 list + V4 detail.**
- Smart controls need an OData V2 model as **unnamed**
  model. The list controller therefore sets in `onInit` the
  V2 model as default model **of this view** (and additionally directly
  on SmartTable/SmartFilterBar); the component default model V4
  remains reachable in the list under the name `v4` and serves
  uploads, the workflow actions (unbound actions with
  `requestID` parameter, call pattern as for e-mail import) and the
  chart aggregation. The detail view continues to run completely unchanged
  on V4 (own view, component default).
- **Navigation:** The rows of the Grid Table have a
  navigation row action (arrow at the right row end, visible on hover).
  It calls the same route as before
  (`request/{ID}/{IsActiveEntity}`). A simple click into a
  cell deliberately does NOT navigate – it should edit.
  (Implementation detail: The aggregation type is called
  `sap.ui.table.RowAction` – a class `RowActionTemplate` does not exist
  in the UI5 distribution scope, its use ends in a
  ModuleError on loading.)
- **Store filter of the visual filter:** The clicked column is
  given in `onBeforeRebindTable` as an additional `plant` filter to the
  SmartTable binding (AND link with the
  SmartFilterBar filters).
- **Status display:** Solved via the annotations – the column shows
  the calculated text (`Geprüft`, `Bestellung angelegt`) including
  criticality colouring instead of the raw code. Filtering in the
  SmartFilterBar continues via the raw code (`status`, e.g.
  `Entwurf`), because `statusText` is calculated and not intended to be filterable.
- **Cell editing:** As in the experiment – direct MERGE on the
  **active** instances via `@odata.draft.bypass`, collected in the
  V2 model and sent as $batch via "Änderungen speichern".
  No draft isolation, no activation; changes are immediately
  active. Whoever needs the draft flow takes the detail view (V4)
  or the Fiori Elements app.
- **Not taken over:** The NEU badge of the old list (field `isNew`)
  is no longer shown as a column badge in the Grid Table (the
  detail view continues to clear the marking via `markSeen`).
  The SmartTable formats amounts via the OData type according to
  browser locale (de-CH browsers show Swiss format); the old
  list had enforced de-CH firmly via formatter.

**Verification** (Headless Chrome/CDP, real keyboard/mouse inputs,
UI5 1.120.54 via local mirror; write tests on a DB copy,
seed DB of the real project checked again afterwards: 9 requests /
CHF 10'527 unchanged):
- List renders all 9 requests in the SmartTable; status column with
  texts instead of raw codes; chart above renders (3 stores,
  CHF 5'588 / 3'705 / 1'234 = 10'527).
- Personalisation: "View Settings" dialog (columns/sorting/
  filter) opens and closes.
- Excel export downloads `Anträge.xlsx` with all 9 records
  (content checked).
- Filter Status = `Entwurf` via the SmartFilterBar returns exactly
  the 2 draft requests.
- Cell edit (payment terms of a draft) → "Änderungen
  speichern" → value verified as saved via V2 API.
- Row action navigation opens the detail view (V4); there
  "Bestellung anlegen" executed on a released request →
  purchase order 4500000123 created, BAPI section incl. RETURN table
  (S / 06 / 311) is displayed, status changes to
  "Bestellung angelegt".
- No ModuleError, no FieldExtensibility 404. The other
  console entries are previously known and harmless
  (Component-preload probe, LREP flex endpoints, SourceDocuments
  existence probe of the detail view). In the unchanged
  detail view, a pre-existing, non-blocking
  FormatException message about an `enabled` expression binding continues to stand out;
  the buttons behave correctly.

**Observation on the side (pre-existing, not part of this migration):**
After saving a cell change, the service reassigns the
quotation number (in the test, ANG-2026-1301 became ANG-2026-1312 after the
payment terms edit, same ID) – the same
behaviour had already stood out in the experiment (section 12)
(there 1314 → 1315). It comes from the server number assignment on
update, not from the SmartTable.

**Rollback:** The old sap.m.Table list is not stored as a file,
but can be restored via Git history:
Status before migration = commit `4cf55cc4` (files
`app/review/webapp/view/List.view.xml` and
`app/review/webapp/controller/List.controller.js` retrieve from there;
reset manifest/index/annotations accordingly).

**Opening (locally, after `npm start`):**
- Freestyle app (now with SmartTable list):
  http://localhost:4004/review/webapp/index.html
- On the Mac, after `git pull`, restart the server and hard reload the page
  (Cmd+Shift+R).

## 14. Fix round 10 (2026-12-29): "Not Found" dialog on the FE object page without a purchase order

**Symptom:** The Fiori Elements object page of a request without a
purchase order (e.g. seed request ANG-2026-1310, ID
`b0000000-0000-4000-8000-000000000002`, status Entwurf) opened the
error dialog "Not Found" (reported on the Mac; a second example
with ID `...0009` showed the FE error page "Sorry, we can't find this
page"). Section 11 had assumed Fiori Elements was not
affected – that is only true for the purchase order header loaded via `$expand`,
not for the two table facets.

**Root cause (verified by browser trace + curl):** The
table facets `purchaseOrder/items/@UI.LineItem#PoItems` and
`purchaseOrder/returnLines/@UI.LineItem#PoReturn` create their own
list bindings, which load their contexts even when the
CollectionFacet is hidden via `@UI.Hidden` (`poFacetHidden`) –
`@UI.Hidden` in UI5 1.120 only controls visibility, not
loading. Browser console: "Failed to get contexts for
…/purchaseOrder/returnLines with start index 0 and length 10 – Error:
Communication error: 404 Not Found" and correspondingly for
`…/purchaseOrder/items`. Server-side: `GET …/purchaseOrder` → 204,
`$expand=purchaseOrder` → 200 (null), but `GET …/purchaseOrder/items`
and `…/purchaseOrder/returnLines` → **404**, as long as no purchase order
exists. Tested dead end: placing `@UI.Hidden` on each individual ReferenceFacet instead of on the
CollectionFacet also does not prevent the requests.

**Fix** (`srv/service.js`, new READ handler for
`PurchaseOrderItems` and `PurchaseOrderReturnLines`): Pre-check
instead of error interception. If the read runs via the navigation
`PurchaseRequests(.drafts)?/purchaseOrder/(items|returnLines)` and
the addressed request demonstrably has no purchase order (active instance
without `poNumber`, or a draft never yet activated – it cannot have a
persisted purchase order), the handler responds with the empty
set. All other cases (purchase order present, direct reads on the
entity sets, unknown active ID) run unchanged into the
generic handler – incl. its 404 for records that really do not
exist. Deliberately no try/catch around `next()`: After the
reject of the generic handler, the lookup query in the same
request context returns no result any more (empirically verified) – therefore
the check before delegating. The draft path
(`PurchaseRequests.drafts/purchaseOrder/...`) is covered as well, because
the FE "New Object" creation opens the object page on the draft. On
the FE app itself (annotations/manifest) nothing changes.

**Verification** (Headless Chrome/CDP, UI5 1.120.54 via local
CDN mirror, test copy with freshly deployed seed DB):
- Request …0002 (Entwurf, without PO): Object page renders completely
  (request data + items), **no dialog**, no
  contexts errors; purchase order section remains correctly hidden.
- Request …0001 (Entwurf, without PO): likewise without dialog.
- Request …0007 (with PO 4500000101): Purchase order section with header data,
  items and RETURN table as before.
- Request …0009 (in the seed with PO 4500000103): likewise error-free. (On
  the Mac …0009 is a record without PO – there the same
  empty-set path applies as with …0001/…0002.)
- List: 9 requests, no dialog.
- HTTP counter-checks: unknown active ID via navigation →
  still 404; direct read `PurchaseOrderItems` → 200; new draft
  via navigation → 200 with empty set.
- Seed basis unchanged: 9 requests / CHF 10'527 (all write tests
  only on the test copy).
- Remaining 404s are previously known and non-critical: the
  LREP flex endpoints (`/sap/bc/lrep/...`), FE continues to run without flex data.

**Distinction from section 11:** There it was the freestyle detail page;
its bindings were suspended client-side until a purchase order
exists. Here FE loads the tables independently despite the hidden facet;
the fix therefore lies server-side on the navigation.

Commit: on `main` via `b4280631` (private repo), blob SHAs verified against
the local files.

## 15. Feedback round on the SmartTable list (2026-12-29)

Occasion: Feedback after visual inspection of the migrated list
(section 13) – column chart too empty, columns too wide or
cut off, horizontal scrolling cumbersome. Three corrections
plus an action fix found in the process:

**1) Column chart "Betrag nach Filiale" – more stores.**
Eight new demo requests in the seed data (`db/data`), distributed across
six new stores (1100 Zürich Oerlikon, 1200 Genève,
5000 Basel, 6000 St. Gallen, 7000 Lausanne, 8000 Lugano,
9000 Aarau) plus one each in 1000 and 2000; status mixed
(Entwurf / Geprüft / Freigegeben), **no** new purchase orders.
In addition, the new plants in `srv/mock-masterdata.js` (with budget,
all open except the known 2000 Winterthur) and the
listing matrix for the materials used were supplemented, so that
the 15 retail checks run consistently on the new records.
The diagram aggregates server-side across all stores – it
now shows **11 columns**. **New seed basis: 17 requests /
CHF 19'075** (old: 9 / 10'527). Items: 37 (old: 21);
with purchase order still only the previous 3.

**2) Column widths redistributed** (`List.controller.js`,
`_columnWidths` + `_applyColumnWidths`, applied at every
rebind and after rendering; assignment via the
sorting/filter property of the column, not via position):
Request number 10rem, supplier no. 7.5rem, supplier 17rem
(longest name "Druckerei PrintPlus AG (Beispiel)" fits incl.
value help symbol), store no. 6.5rem, store 15rem,
amount 9.5rem, status 10rem, source 6rem, PO number 7.5rem,
payment terms 13rem, quotation date 10rem. Previously the
grid columns were evenly distributed across the table width –
hence "10…" for the numbers and the large emptiness behind the
supplier name. Additionally in `style.css`: The amount field
carries its currency code as input description; the template
gave it a rigid 20 % of the cell ("C…"). Two rules give the
code a fixed 2.6rem and the amount the rest
(`calc(100% - 2.6rem)`). Verified headless: no cut-off
input fields in request number / supplier no. / supplier /
store no. / store / quotation date, "CHF" fully visible.

**3) Horizontal scrolling: frozen columns + visible
scrollbar.** `fixedColumnCount="2"` on the inner Grid Table
(selection column + request number remain standing when scrolling right).
So that the lower scrollbar no longer slips under the
visible window edge, the page now carries
`fitContent="true"` and the table card grows via
`FlexItemData` into the remaining height (table fills the card,
`visibleRowCountMode="Auto"`); the column diagram is somewhat
flatter (11rem instead of 14rem). Verified at 1600×900 and
1280×800: scrollbar lies within the window
(at 800 px height: 782–798 px), scrolling to the end possible
(scrollLeft = maximum), request number remains visible on the left,
last column (quotation date) comes fully into the picture.
**Operating note:** The Grid Table does not support dragging/
moving the table body with the mouse (no drag pan).
Horizontal movement is via the lower scrollbar (dragging
the bar or clicking into the bar), via trackpad
horizontal swipe or Shift+mouse wheel. (In the headless test the
native scrollbar cannot be dragged via CDP mouse event –
test environment limit; the scroll area was instead driven to
the end value and proven by screenshot.)

**4) Action fix found along the way: bulk actions ineffective.**
The three actions in the toolbar (Als geprüft markieren /
Freigeben / Bestellung anlegen) skipped **every** row:
The V2 row objects contain only the LineItem fields, the
raw `status` was missing – but the controller checks `status` and
reported "übersprungen (Status: undefined)". Remedy:
`requestAtLeastFields="status"` on the SmartTable
(`List.view.xml`); the row objects now carry the status
as intended. Verified: Row ANG-2026-0450 (Freigegeben)
marked → "Bestellung anlegen" → dialog "Bestellung
4500000123 angelegt", API shows status `BestellungAngelegt`
(test copy only).

**Verification** (Headless Chrome/CDP, UI5 1.120.54 via local
CDN mirror, test copy with freshly deployed seed DB; real
seed stock untouched): List 17 rows; 11 diagram columns
(1000: 5'588 / 1100: 700 / 1200: 1'525 / 2000: 460 /
3000: 3'705 / 4000: 1'234 / 5000: 2'532 / 6000: 960 /
7000: 1'000 / 8000: 606 / 9000: 765); column filter there and
back (5000 → 1 row → 17 again); cell edit
payment terms saved (V2 API confirmed); row
navigation into the detail page with items; no
JS exceptions. Known old behaviours unchanged:
When saving a cell edit, the server renumbers the
request (e.g. …1301 → …1328) and sets the source to
"Manuell"; the "NEU" badge is still missing in the Grid Table.

**Update on the Mac:** `git pull`, redeploy seed DB
(`cds deploy --to sqlite:db.sqlite`), restart server,
hard reload page (Cmd+Shift+R) – only then are
the 17 requests and the new columns visible.

**Rollback point:** Commit `9e00ce67` (status after section 14).

## 16. Fix round 11 (2026-12-29): Row appearance of the SmartTable – input fields protrude below the row

**Report (real device, screenshot):** In the list, every
row appears bloated downwards – under the content of the cells there is
empty space, the row "sags downwards" ("der Margin unter
der Zeile ist zu gross").

**Cause (proven by DOM measurement, Headless Chrome/CDP):**
The rows of the Grid Table are 33 px high. The input fields of the
SmartTable are by default, however, 2.25 rem = 36 px high and additionally carry
0.25 rem (4 px) margin each at top and bottom
(class `sapMInputBaseHeightMargin`) – their margin box is thus
44 px high. Measured on the first data row: field box
612.5–648.5 px at row box 608–641 px, the field thus protrudes
7.5 px below its row into the following row.
On the Mac (different font metrics, possibly zoom) this
overhang drives the perceived row height further apart –
visible as empty space under each field.

**Fix (only `app/review/webapp/css/style.css`, section 16 block
directly after the amount widths from section 15):** Within the
table card (`.alpTableCard`) the input fields lose their
vertical margins (`margin-top/bottom: 0`) and are limited, together with the
content wrapper, to 2 rem (32 px) height – just under
the 33 px row. Remeasurement: Field box 608.5–640.5 px in the
row 608–641 px (overflow −0.5 px, i.e. the field now ends
within the row), text vertically centred, row height
unchanged 33 px, row spacing (pitch) unchanged 33 px.
The amount widths from section 15 continue to apply ("1,312.00
CHF" fully visible, proven in the zoom screenshot).

**Verification** (Headless Chrome/CDP, UI5 1.120.54 via local
CDN mirror, test copy with the real seed DB as a copy; real
seed stock untouched): List renders with 17 rows;
cell edit payment terms on ANG-2026-1301 set via real
keyboard/mouse events to "RH-FIX-OK", "Änderungen
speichern" clicked, V2 API confirms the saved value
(queried by ID). Known old behaviour unchanged: When
saving, the server renumbers the request (…1301 → …1328).
Before/after zoom screenshots of the table are under
`~/workspace/goals/sap/hidden_files/smarttable-rowheight-fix/`
(`before-table-zoom.png` / `final-table-zoom.png`,
`before-measure.json` with the full height anatomy).

**Update on the Mac:** `git pull`, restart server,
hard reload page (Cmd+Shift+R) – no DB redeploy needed
(only CSS changed).

**Rollback point:** Commit `2cebcaa6` (status after section 15).

## 17. E-mail enquiry with attachments + PDF export (2026-12-29)

**What the user wanted:** In the detail view of a request
(freestyle review app) to be able to ask an enquiry directly by e-mail,
without switching to a mail program – incl. attachments
(PDF dossier / Excel) and a standalone PDF export button.

**Implementation:**

- **Data model** (`db/schema.cds`): New entities `SentEmails`
  (demo outbox: recipient, subject, text, sender, timestamp,
  attachment file names, association to the request) and
  `SentEmailAttachments` (composition; file name, MIME type, bytes as
  `LargeBinary` with `@Core.MediaType` – retrieval as with the
  original documents via `GET /SentEmailAttachments(<ID>)/content`).
  `DemoUsers` newly has the column `email` (seed CSV supplemented:
  anna.erfasser@ / peter.pruefer@ / laura.freigeber@ /
  karl.einkaeufer@beispiel.ch).
- **Service** (`srv/service.cds` / `srv/service.js`): `SentEmails` and
  `SentEmailAttachments` exposed read-only; writing only via
  actions:
  - `prepareInquiry(requestID, userId)` returns subject
    ("Rückfrage zu Antrag <Nr.> – <Lieferant>"), the prefilled
    text (request data + errors/warnings encountered from the same
    exceptions catalogue `runChecks` in `srv/mock-po.js`) and the
    recipient list (4 demo users + supplier of the request,
    address derived from `srv/mock-recipients.js`).
  - `sendInquiry(requestID, userId, recipientKeys, subject, body,
    attachPdf, attachExcel)` validates (at least 1 recipient, subject
    and text not empty; sender must be a known demo user
    be, no role check – an enquiry is not a
    workflow step), creates the attachments for real and stores the mail
    including attachments in the outbox.
  - `exportRequestPdf(requestID)` returns the same dossier PDF as
    Base64 (button "Als PDF exportieren" in the detail view).
- **Attachment generation** (new dependencies `pdfkit` and `exceljs`
  in `package.json`): `srv/pdf-dossier.js` builds a one-page
  A4 dossier (request data, items with totals,
  check results, process/history, if a purchase order exists
  purchase order number + BAPI RETURN summary) – one generation for
  mail attachment AND export button. `srv/xlsx-export.js` builds the
  real .xlsx (header block + items: Pos, Material, Bezeichnung,
  Menge, Einheit, Einzelpreis, Gesamtpreis, MwSt %).
- **UI** (`Detail.view.xml` / `Detail.controller.js`): In the section
  "Aktionen" two new buttons: "E-Mail-Rückfrage"
  (sap-icon://email) and "Als PDF exportieren". The dialog
  (MultiComboBox for recipients, subject input, TextArea, checkboxes
  "PDF-Dossier anhängen" [default: on] / "Excel-Datei anhängen")
  locks "Senden" until recipients, subject and text are filled;
  success → MessageToast "E-Mail gesendet (Demo-Postausgang)". In the
  section "Ablauf / Historie" the new subsection
  "Gesendete Rückfragen" shows the mails for the request (time, sender,
  recipients, subject) with download links to the attachments.

**Verification** (Headless Chrome/CDP, test copy with freshly
deployed seed DB; real seed stock untouched: still
17 requests / CHF 19'075): Anomaly request ANG-2026-1325
(plant 2000) – dialog prefill contains "[Fehler 213] Betrieb
2000 … geschlossen"; recipients Karl Einkäufer + supplier selected,
both attachments ticked → toast, outbox row with both
attachment links, still visible after reload; API confirms
recipients "Karl Einkäufer <…>, Retail Bedarf AG <…>" and both
attachments (PDF downloaded via media URL: valid 1-page
PDF with request data; XLSX: 18 rows, item and total values
correct). Normal request ANG-2026-1301 (no hits in the catalogue)
– enquiry sent with PDF attachment only. Standalone export downloads
`Antragsdossier_ANG-2026-1325.pdf`; dossier of a request
with purchase order (ANG-2026-1290) contains the section "Bestellung
(BAPI_PO_CREATE1)" with PO number and RETURN summary.
Validation via API: without recipient → 400 "Bitte mindestens einen
Empfänger wählen.", empty text → 400. Screenshots under
`~/workspace/goals/sap/hidden_files/email-popup/`.

**Update on the Mac:** `git pull`, then
`npm install` (new dependencies pdfkit/exceljs), redeploy seed DB
(`cds deploy --to sqlite:db.sqlite` – new tables
SentEmails/SentEmailAttachments + DemoUsers column email), restart server,
hard reload page (Cmd+Shift+R).

**Rollback point:** Commit `cb852e6f` (status after section 16).

## 18. "E-Mail senden" in the Fiori Elements app (2026-12-29)

The FE app (list report) now has the same e-mail workflow as
the freestyle app (§17), as a custom action in the table toolbar
directly next to "Bestellung anlegen".

**Frontend (FE app only):**
- Manifest: Custom action `EmailSend` on the LineItem collection
  (`controlConfiguration`), press handler
  `/extension/scan2po.fiorielements.ext.ListReportExt.onEmailSend`.
- Controller extension `ext/ListReportExt.controller.js`
  (registered via
  `sap.ui5.extends.extensions."sap.ui.controllerExtensions"` with
  key `sap.fe.templates.ListReport.ListReportController`).
  It reads the selection via ExtensionAPI (`getSelectedContexts()`);
  without selection the hint "Bitte zuerst einen Antrag in der
  Liste auswählen." appears.
- Dialog `ext/EmailDialog.fragment.xml`: same structure as in
  the freestyle app (recipient MultiComboBox, subject, message,
  attachment checkboxes PDF/Excel), prefilled via the unchanged
  backend action `prepareInquiry`. Sender is fixed USER01
  (the FE app has no user switcher).
- **Default recipient is Luisa Bieri
  <luisa.bieri91@gmail.com>** (preselected, removable). Demo
  users and supplier are available for selection as before; in the field
  "Weitere E-Mail-Adresse" free addresses can be typed in
  (several separated by commas).

**Backend (small, backwards-compatible extension):**
`sendInquiry` now accepts the optional parameter
`extraRecipients: array of FreeRecipient {name, email}`.
Free recipients are validated server-side (e-mail format via
regex; invalid → HTTP 400 "Ungültige E-Mail-Adresse: …") and, like
all other recipients, written into the demo outbox `SentEmails`
(no real SMTP). The freestyle app calls the action
still without the new parameter – behaviour unchanged.
**No DB schema conversion** (only action parameter).

**Technical note (FE custom actions, UI5 1.120):** The press
string must have the form `/extension/<Modulpfad>.<Methode>`,
so that FE resolves the handler on the ExtensionAPI; the extension
must be present as a file `<Name>.controller.js` and in the manifest
registered under the name of the extended controller (here
`sap.fe.templates.ListReport.ListReportController`).
Component-preload.js was regenerated accordingly
(manifest.json embedded, `flexBundle: false`).

**Verification** (Headless Chrome/CDP, test copy with freshly
deployed seed DB; real seed stock untouched: still
17 requests / CHF 19'075): Button "E-Mail senden" in the toolbar
next to "Bestellung anlegen" visible; click without selection →
hint dialog; anomaly request ANG-2026-1325 (plant 2000)
selected → dialog with default recipient
luisa.bieri91@gmail.com, subject prefilled, message contains
"[Fehler 213] Betrieb 2000 … geschlossen"; send (PDF ticked)
→ toast "E-Mail gesendet (Demo-Postausgang)"; API confirms
outbox row with recipient "Luisa Bieri
<luisa.bieri91@gmail.com>" and attachment
`Antragsdossier_ANG-2026-1325.pdf`. The same mail is in the
freestyle app in the detail view under "Gesendete Rückfragen" visible
(common table SentEmails). Regression freestyle app:
own dialog, recipient Laura Freigeber selected, sent →
toast + second outbox row. API tests: old call form without
`extraRecipients` works; invalid free address → 400.
Screenshots under
`~/workspace/goals/sap/hidden_files/fe-email-button/`
(01 toolbar, 02 dialog prefilled, 03 toast, 04 freestyle detail
with both mails in the outbox).

**Update on the Mac:** `git pull`, restart server,
hard reload page (Cmd+Shift+R). **No `npm install` and
no `cds deploy` needed** (no new dependencies, no
table change).

**Rollback point:** Commit `8991c7b4` (status after section 17).

## 19. Analytical List Page as third frontend (2026-12-29)

New frontend `app/analytics` (app ID `scan2po.analytics`): an
**Analytical List Page** (Fiori Elements) on the same
`ScanToPoService` — column chart "Betrag pro Filiale" above the
request table, clicking a column filters the table, plus a
visual filter "Betrag pro Status" in the filter bar. No new
data model, no change to the existing apps; the
annotations are in `app/analytics/annotations.cds` and are
pulled into the served model via `srv/index.cds`.

**Opening (locally):** http://localhost:4004/analytics/webapp/index.html

### Structure

- `webapp/index.html` — Bootstrap with **UI5 1.120.54** (reason below),
  full-height CSS as with the other standalone apps.
- `webapp/Component.js` — `sap/fe/core/AppComponent`, manifest "json".
- `webapp/Component-preload.js` — created in the same bundle format as for the
  FE app (component + embedded manifest.json); on
  manifest changes regenerate.
- `webapp/manifest.json` — Target `sap.fe.templates.ListReport`
  (the ALP is a list report variant in FE V4):
  - `views.paths[0]`: primary AND secondary point to
    `com.sap.vocabularies.UI.v1.PresentationVariant#AlpMain`,
    `defaultPath: "both"` → chart on top, table below.
  - Table type set via `controlConfiguration` to `ResponsiveTable`
    (instead of AnalyticalTable — shows the 17 detail rows with
    the same columns as the list report).
  - `SelectionFields` configuration: `layout: "CompactVisual"`,
    `initialLayout: "Visual"` (filter bar starts in chart mode)
    and `filterFields.status.visualFilter.valueList =
    "com.sap.vocabularies.Common.v1.ValueList#VisualFilter"`.

### Annotations (all with qualifier, list report app untouched)

- `Analytics.AggregatedProperty #TotalAmountSum` (sum over
  `totalAmount`). OData V4 wants for FE charts a **DynamicMeasure**
  on an AggregatedProperty; a fixed measure does not work in
  the FE macros. In CAP CDS the AnnotationPath is written as a string
  (`DynamicMeasures: ['@Analytics.AggregatedProperty#…']`,
  `DynamicMeasure: '@…'` — the `![@…]` form is rejected by the compiler).
- `UI.Chart #ByPlant`: Column, dimension `plant`, DynamicMeasure
  `#TotalAmountSum` — the same evaluation as the visual filter chart
  of the freestyle app (there MicroChart over the same aggregates).
- `UI.PresentationVariant #AlpMain` with
  `Visualizations: ['@UI.Chart#ByPlant']`.
- Visual filter: `UI.Chart #ByStatus` (Bar, dimension `status`) +
  `UI.PresentationVariant #ByStatus` + qualified value list
  `Common.ValueList #VisualFilter` on the field `status`
  (CollectionPath `PurchaseRequests`,
  `PresentationVariantQualifier: 'ByStatus'`). The bar chart of the
  visual filter by system design only shows the top 3 status values
  (Freigegeben/Geprüft/Bestellung angelegt).
- `Aggregation.ApplySupported` (groupby `plant`/`status`/…,
  aggregate `totalAmount`) continues to come from
  `app/fiori-elements/annotations.cds` — the aggregation itself
  runs server-side via `$apply` and returns exactly the seed values.

### Why UI5 1.120.54 (and not 1.120.0 like the FE app)?

The FE macros load the library **sap.chart** for charts; the
public CDN does not deliver its individual files for 1.120.0
(404 → ModuleError → white page — the reason why the donut in
§9 was removed). For 1.120.54 the CDN delivers sap.chart
(verified by HTTP check of the individual files: library.js,
Chart.js, AnalyticalListPage component each 200). The ALP therefore boots
like the freestyle app with 1.120.54. Note on the sandbox:
Via the local egress proxy the 1.120.0 distribution is
additionally mutilated (library-preload.json 404, module loads
blocked by ORB), so that the unchanged FE list report app in
this sandbox currently does not render — with the same files under
1.120.54 it renders error-free (see verification), on the Mac
(direct internet) 1.120.0 is not affected.

### Verification (Headless Chrome/CDP, real rendering, seed untouched)

- `$apply` query against the running server:
  `groupby((plant),aggregate(totalAmount with sum as TotalAmountSum))`
  → 11 stores, values = seed baseline (1000: 5'588, 1100: 700,
  1200: 1'525, 2000: 460, 3000: 3'705, 4000: 1'234, 5000: 2'532,
  6000: 960, 7000: 1'000, 8000: 606, 9000: 765; sum 19'075).
- ALP renders: Column chart with **11 columns** (category axis
  1000…9000, column heights proportional to the baseline values),
  visual filter "Betrag (Summe) by Status" visible, table
  "Anträge (17)". No ModuleError (only known standalone
  noise: LREP flex 404, NewPage hint,
  `sap/chart/messages/manifest.json` 404 as i18n fallback).
- **Click on column 2000** → column is selected, chart shows
  "Details (1)", table filters to exactly 1 row:
  ANG-2026-1325, store Winterthur, CHF 460.00.
- Regression: Freestyle app renders unchanged (visual filter
  chart with the same 11 values, 17 requests); FE list report app
  renders error-free with the extended model (17 rows,
  "E-Mail senden" action present) — in the sandbox, for the CDN reason mentioned above, checked via a test copy with bootstrap 1.120.54,
  original files unchanged.
- Screenshots: `~/workspace/goals/sap/hidden_files/fe-alp/`
  (01 ALP initial, 02 after column click, 03 FE list report
  regression, 04 freestyle regression).

**Update on the Mac:** `git pull`, restart server,
hard reload page (Cmd+Shift+R). **No `npm install` and
no `cds deploy` needed** (no new dependencies, no
model/table change — only annotations + new app files).

**Still open:** The app is (like `app/smarttable-test`) not wired in
the `mta.yaml` — BTP deployment of the ALP would be a
separate step (new UI module + approuter target).

**Rollback point:** Commit `3c79c0ae` (status after section 18) —
deleting the new files `app/analytics/**` and removing the one `using` line
in `srv/index.cds` is sufficient.

## 20. Visual filter columns in Fiori standard colour (2026-12-29)

The columns of the visual filter of the freestyle app ("Betrag nach
Filiale", ColumnMicroChart) were previously grey-blue: The controller
sets `color: "Neutral"` on the `ColumnMicroChartData`, which in
sap_horizon renders as **#758ca4** — not a Fiori chart colour.

**New:** The column fill is set via CSS to the Fiori standard
chart colour — the first qualitative colour of the sap_horizon
VizFrame palette, as rendered by sap.chart (ALP, §19):
**#168eff** (measured there identically via DOM fill and pixel probe).
Hover and active (filtered) column: one level darker,
**#1272cc** (darkened by 20 %). Implementation in
`app/review/webapp/css/style.css` (`.alpColumnChart
.sapSuiteClMCInnerBar`); the `color: "Neutral"` in the controller
remains (label/semantics behaviour unchanged), the active column
additionally retains its `alpColActive` frame.

**Verification** (Headless Chrome/CDP, real rendering): All 11
columns with computed fill `rgb(22, 142, 255)` = #168eff, pixel probe
identical in the screenshot; click on column 2000 (CHF 460) →
active column `rgb(18, 114, 204)` = #1272cc, table "Anträge (1)"
with ANG-2026-1325 / Winterthur / CHF 460.00. No ModuleError.
Screenshots: `~/workspace/goals/sap/hidden_files/chart-color/`
(01 standard colour, 02 click filter).

**Update on the Mac:** `git pull`, restart server,
hard reload page (Cmd+Shift+R). No `npm install`, no
`cds deploy` (only one CSS file).

**Rollback point:** Commit `f9c06c29` (status after section 19).

## 21. SmartTable experiment page removed (2026-12-29)

At the user's express decision (2026-12-29) the
SmartTable experiment page `app/smarttable-test/` (namespace
`scan2po.smarttabletest`, see section 12) was completely deleted.
It served only as a technology experiment; the freestyle app (`app/review`)
now uses the SmartTable regularly, the experiment page is
no longer needed.

**Deleted (6 files):** `app/smarttable-test/webapp/` with
`index.html`, `Component.js`, `manifest.json`,
`view/Main.view.xml`, `controller/Main.controller.js`,
`annotations/annotations.xml`.

**Reference check:** In the entire repo (without `node_modules`) there are
no more references to `smarttable-test` / `smarttabletest` —
`package.json` (no mount needed, CAP delivers `app/` folders statically),
`srv/index.cds` (only loads fiori-elements and
analytics annotations), `mta.yaml` (never contained the experiment page)
and the server code are unchanged. Earlier mentions in this
document (sections 12, 15–16, 19) remain as history.

**Verification:** Server starts locally error-free; `/review`,
`/fiori-elements` and `/analytics` return HTTP 200, OData service
responds (`$metadata` 200); `/smarttable-test/webapp/index.html`
now returns HTTP 404.

**Update on the Mac:** `git pull` is sufficient (then restart server if necessary). No `npm install`, no `cds deploy`.

**Rollback point:** Commit `8ee59473` (status before this deletion).

## 22. FE list report: four selection fields with value helps (2026-12-29)

The Fiori Elements list report shows in the filter bar the same
four selection fields as the freestyle app: **Supplier, status,
store (plant) and source**. The field list stands as
`UI.SelectionFields` in `app/fiori-elements/annotations.cds`:

| Filter field | Entity field | Value list | Display in the filter |
|---|---|---|---|
| Supplier | `supplierName` | `Suppliers` | Multi-value input with value help dialog |
| Status | `status` | `Statuses` (new) | Multi-value input with value help dialog, readable status texts |
| Store (plant) | `plant` | `Plants` | Multi-value input with value help dialog |
| Source | `sourceType` | `Sources` (new) | Multi-value ComboBox with fixed selection list |

### Implementation

- `app/fiori-elements/annotations.cds`:
  - `status` receives `Common.Text: statusText` with
    `Common.TextArrangement: #TextOnly` and an unqualified
    `Common.ValueList` on the new entity `Statuses`
    (InOut: `status`, Out: `statusText`).
  - `sourceType` receives a `Common.ValueList` on the new entity
    `Sources` plus `Common.ValueListWithFixedValues: true`.
  - The already existing value lists for `supplierName`
    (`Suppliers`) and `plant` (`Plants`) remain unchanged.
- `srv/service.cds` (smallest necessary service intervention, no
  business logic and no data model changed): two new
  `@readonly` projections only as value list containers:
  - `Statuses`: `key status` + calculated `statusText` with the same
    case translation as in the `PurchaseRequests` projection
    (`Geprueft` → `Geprüft`, `BestellungAngelegt` → `Bestellung
    angelegt`), `group by status`.
  - `Sources`: `key sourceType`, `group by sourceType`.
  - Because the two entities compile as database views,
    after the pull a **one-time `cds deploy` is needed** (see below).
- **Why status is not a fixed-values dropdown:** On `status`
  there is additionally the qualified value list
  `Common.ValueList #VisualFilter` of the ALP app
  (`app/analytics/annotations.cds`, unchanged). UI5 requires for
  `ValueListWithFixedValues` exactly one value list per field and
  otherwise reports in the log: *"but not exactly one
  'com.sap.vocabularies.Common.v1.ValueList' for property
  /PurchaseRequests/status"* — the dropdown then remains empty
  (empirically checked, also with qualified FE value list and
  `ValueListRelevantQualifiers`). The status therefore uses the
  dialog value help like supplier/store; the ALP remains untouched.
  With `sourceType` (only one value list) the fixed
  ComboBox selection, on the other hand, works directly.

### Verification (Headless Chrome/CDP, real rendering, seed untouched)

Note sandbox: As described in §19, the FE app here only renders
in the test copy with UI5 bootstrap 1.120.54 (CDN artefact of the
sandbox); the delivered original files remain on 1.120.0,
on the Mac with direct internet unchanged correct.

- Filter bar renders all four fields: `supplierName`, `status`
  and `plant` as "Multi Value Input" with value help icon,
  `sourceType` as "Multi Value Combo Box".
- **Status:** Value help dialog shows "Items (4)" with code + text
  (BestellungAngelegt/Bestellung angelegt, Entwurf, Freigegeben,
  Geprueft/Geprüft). Selection **Freigegeben** → token in the filter field →
  after "Go" table **"Anträge (4)"** with exactly ANG-2026-0450,
  ANG-2026-1305, ANG-2026-1320, ANG-2026-1323 (congruent with
  the OData query `status eq 'Freigegeben'`).
- **Source:** Dropdown shows Email / PDF / Photo. Selection **PDF** →
  table **"Anträge (8)"** (congruent with the OData query
  `sourceType eq 'PDF'`).
- **Object page regression:** Existing request ANG-2026-1301 opens
  via route with request data + items, no "New: Antrag".
- **ALP regression:** `app/analytics` continues to render with
  "Anträge (17)" and status visual filter.
- No ModuleError, no HTTP 4xx/5xx outside the known
  standalone flex/chart i18n noise.
- Screenshots: `~/workspace/goals/sap/hidden_files/fe-selection-fields/`
  (01 filter bar with four fields, 02 status value help,
  03 status selection in dialog, 04 filtered to Freigegeben,
  05 source dropdown, 06 filtered to PDF, 07 object page,
  08 ALP regression).

**Update on the Mac:** `git pull`, then once
`npx cds deploy --to sqlite:db.sqlite` (creates the new views
`Statuses`/`Sources` in the SQLite DB — without this step
the two value lists respond with an SQL error), afterwards
restart server and hard reload page (Cmd+Shift+R).
No `npm install` needed.

**Rollback point:** Commit `a632d119` (status after section 21) —
reverting changes to `app/fiori-elements/annotations.cds` and the two
value list entities in `srv/service.cds` is sufficient.

## 23. Documentation: "Ein Fundament, drei Fronten" (2026-12-29)

**Occasion:** The user has expressly defined the operating pattern of the project
as follows and confirmed it: The three frontends are
not technology variants of the same screen, but three
surfaces for three roles on **one** common foundation —
administration/processing (Fiori Elements), operative front
(freestyle UI5), management/controlling (ALP). This round changes
**only documentation, no code** and none of the three apps.

**Changed / new:**

- **`docs/architecture.svg`** (new): Layered architecture diagram
  (German labelling) — at the top the three fronts with role and
  endpoint, in the middle the `ScanToPoService` (V4 + V2 adapter)
  with business logic and server-side rules, below that the
  data storage (SQLite locally / HANA Cloud + XSUAA in the
  productive profile) and as a dashed box the mock → target picture
  assignment (DOX, `API_PURCHASEORDER_PROCESS_SRV`, Integration
  Suite/SMTP, S/4 APIs). Checked by headless rendering.
- **`docs/three-frontends.md`** (new): The three patterns in detail —
  common foundation (service, endpoints, data model,
  status chain, rules), then per front: target role, scenario,
  structure, process in steps, deliberate limits and
  technical notes (among others why fronts 2 and 3 start with UI5 1.120.54,
  front 1 with 1.120.0; why the ALP has no editing;
  that the ALP is not yet wired in `mta.yaml`).
- **`README.md`** (rebuilt): The old section "Architecture —
  One CAP backend, two frontends" is replaced by
  **"Architektur: Ein Fundament, drei Fronten"** with embedded
  SVG, one paragraph per front (role, scenario, justification),
  a comparison table (role / floorplan / strengths / limits /
  endpoint) and a **Mermaid flow diagram** with the three
  processes (transaction, front incl. capture and enquiry,
  analysis) over the common service. The Mermaid diagram
  was checked for syntax with the official Mermaid parser (v10)
  (`mermaid.parse` → OK), so that GitHub renders it.
  Carried along: Layer table updated to three fronts + V2 endpoint +
  `SentEmails`, mock table supplemented with the
  supplier enquiry (demo outbox, PDF/XLSX server-side),
  start URLs supplemented with the ALP, repository structure supplemented with
  `app/analytics/`, `docs/` and the new `srv/` files
  (`mock-recipients.js`, `pdf-dossier.js`, `xlsx-export.js`),
  seed description corrected to the current basis
  (17 requests / 11 stores / CHF 19'075), German
  short version changed from "zwei Frontends" to "ein Fundament, drei
  Fronten".

**Honesty comparison:** The documentation describes the status
of the code at the time of this round (head before this commit):
Extraction and purchase order creation are marked as mocks, the
ALP wiring in the MTA as open, the ALP description corresponds to
§19 (chart per store + visual filter per status). No
function or behaviour change to the apps.

**Update on the Mac:** `git pull` is sufficient (only
documentation). No `npm install`, no `cds deploy`, no
server restart needed.

**Rollback point:** Commit `56e935f8` (status after section 22) —
reverting the four files of this round (README.md, LOCAL_RUN.md,
docs/architecture.svg, docs/three-frontends.md) is sufficient.

## 24. Freestyle list: nine columns read-only (2026-12-29)

**Occasion:** The user noticed in the freestyle list (SmartTable)
that practically every column shows an input field –
among others the supplier no. with cursor in the field (screenshot 17:32).
Specification: Fields that are system-generated, master data, calculated,
process-controlled or a provenance note will only be
displayed as text; they are not maintained via cell edit.

**Starting situation (verified by headless rendering):** All 11
LineItem columns rendered an editable input template
(10× `sap.m.Input`, quotation date as `sap.m.DatePicker`) – also
the calculated status display (`statusText`) and the
request number.

**Changed file** (freestyle app only):
- `app/review/webapp/controller/List.controller.js` –
  new column logic `_readOnlyProps` / `_makeReadOnlyTemplate` /
  `_applyReadOnlyColumns`, wired in `onBeforeRebindTable`
  and `onAfterRendering` (next to `_applyColumnWidths`, so that it
  also takes effect after a rebuild of the columns). For the nine
  read-only columns, the input template of the SmartTable is replaced by
  a `sap.m.Text` that takes over the value binding of the previous
  template 1:1 (path/parts incl. OData type). For the amount,
  the description binding (currency code) is added as a second part;
  the formatter joins the already type-formatted amount and
  the code together ("1,312.00 CHF" as before). No intervention
  in service, data model or annotations.

**Read-only columns** (justification):
- `quoteNumber` quotation number, `poNumber` PO number – system-generated
- `supplierId` supplier no., `supplierName` supplier,
  `plant` store no., `storeName` store – master data
- `totalAmount` amount – calculated (sum of the items)
- `statusText` status – process-controlled (only via „Als geprüft
  markieren" / „Freigeben" / „Bestellung anlegen")
- `sourceType` source – provenance note of the input channel

**Unchanged editable:** `paymentTerms` (Zahlungsbedingung,
Input) and `quoteDate` (Angebotsdatum, DatePicker) incl.
"Änderungen speichern/verwerfen". The item editing
(quantity/unit price) on the detail page is untouched.

**Verification** (Headless Chrome/CDP, real rendering, DB copy;
59 individual checks, all passed, no ModuleErrors):
- All 9 read-only columns: Template `sap.m.Text`, in the first
  three rows not a single `input`/`textarea`/`select` in the
  cells; values unchanged visible (among others amount "1,312.00 CHF").
- **Supplier no. checked separately** (the user's counter-example):
  pure text ("100001", "100004", "100002"), click into
  the cell + typing changes nothing, no input field receives the
  focus. Same for the request number.
- Workflow intact: User switched to USER02 (Prüfer), request
  ANG-2026-1322 selected, "Als geprüft markieren" executed →
  status server-side `Geprueft`. (For ANG-2026-1301 the
  server rejects the action on business grounds – unconfirmed item with
  confidence 0.71; pre-existing rule, not an error of this round.)
- Cell edit intact: Payment terms of the first row changed,
  "Änderungen speichern" → value verified as saved via API.
- Visual filter intact: Click on column 2000 Winterthur
  filters to 1 request, "Alle anzeigen" restores the 17 requests.
  All toolbar actions present.
- Screenshots: `~/workspace/goals/sap/hidden_files/list-readonly/`
  (01 list after the change, 02 after workflow + edit test;
  00 = baseline with input fields).

**Update on the Mac:** `git pull`, restart server,
hard reload page (Cmd+Shift+R). No `npm install`, no
`cds deploy` (no model/service change).

**Rollback point:** Commit `f23aed12` (status after section 23) —
retrieving `app/review/webapp/controller/List.controller.js` from there is sufficient.

## 25. ALP enriched: three visual filters as analysis perspectives (2026-12-29)

**Occasion:** User's specification (18:02): The three frontends
each have a role – FE list report + object page = transaction,
freestyle = non-standardised interaction, ALP = management/
controlling overview. The ALP should therefore show several aggregation
perspectives and totals, not just one column diagram.

**Chosen path (canonical ALP pattern):** Additional visual
filters in the filter bar. The ALP now shows three mini charts
with totals (each top values, K CHF) next to the main chart:
- "Betrag (Summe) by Lieferant" (bar, new): Retail Bedarf AG 9,
  Reinigung Sauber AG 4, Druckerei PrintPlus AG 2 (K CHF)
- "Betrag (Summe) by Status" (bar, stock from §19):
  Freigegeben 7, Geprüft 4, Bestellung angelegt 4 (K CHF)
- "Betrag (Summe) by Quelle" (bar, new): PDF 11, Email 5,
  Photo 2 (K CHF)
Main chart "Betrag pro Filiale" (11 stores) and the table
"Anträge (17)" below remain unchanged; total sum of the
seed data CHF 19'075 (sum of each visual filter axis).
Click on a visual filter bar + "Go" filters main chart
and table; click on a column of the main chart filters the
table immediately (§19 behaviour).

**Changed files** (ALP only):
- `app/analytics/annotations.cds` – new charts
  `UI.Chart #BySupplierFilter` (#Bar, dimension supplierName) and
  `UI.Chart #BySourceFilter` (#Bar, dimension sourceType) with
  PresentationVariants `#BySupplierFilter` / `#BySourceFilter`
  and qualified `Common.ValueList #VisualFilter` on
  `supplierName` and `sourceType` (CollectionPath PurchaseRequests,
  PresentationVariantQualifier per chart). Existing status
  visual filter unchanged. (The PresentationVariant #AlpMain
  additionally carries text "Filiale" and '@UI.LineItem' in the
  Visualizations – taken over from the view experiments, verified by
  rendering without behaviour change.)
- `app/analytics/webapp/manifest.json` – under
  `SelectionFields.filterFields` additionally `supplierName` and
  `sourceType` with the same visualFilter entry as `status`.
- `app/analytics/webapp/Component-preload.js` – regenerated.

**Discarded paths (empirical, do not repeat):**
1. Several view tabs via `views.paths` with `{key, annotationPath}`
   (list report multi-view): The charts render per tab (status,
   supplier, source columns and donut, values correct), but the
   table disappears completely (no table building block
   in these views) and a column selection does not filter the other
   views with it → step backwards compared to §19, discarded.
2. Several primary/secondary entries (ALP hybrid form) in
   `views.paths`: App aborts ("Error while processing building
   block FilterBar – Trailing text was found in the XML").
3. Donut as visual filter chart: FE reports "Chart type is not
   supported for visual filters. Use a line chart or a bar chart."
   → source visual filter therefore as bar like the others.
4. KPI tags (`UI.KPI` + `UI.DataPoint` on the AggregatedProperty
   + SelectionVariant): do not render in this standalone setup
   (UI5 1.120.54, without launchpad) – tested in a throwaway copy,
   cleanly discarded instead of forced. The totals stand
   instead in the three visual filters.

**Verification (headless real rendering, port 4006):**
- Start: 3 visual filters with the values mentioned above (checked against the
  seed baseline: supplier 9'054/3'925/2'175, status
  6'873/4'371/3'929, source 11'229/5'436/2'410 – display rounded
  in K CHF), main chart 11 columns with correct height ratios,
  table "Anträge (17)", no ModuleErrors.
- Column store 2000 clicked → table "Anträge (1)",
  ANG-2026-1325 (Winterthur, CHF 460).
- Visual filter supplier "Retail Bedarf AG" + Go → "Anträge (5)".
- Visual filter source "PDF" + Go → "Anträge (8)".
- Visual filter status "Freigegeben" + Go → "Anträge (4)"
  (regression test of the existing filter).
- Regression FE list report (test copy, port 4007): 17 rows,
  filter fields supplier/status present, no errors – the
  new qualified value lists of the ALP do not disturb the own
  value helps of the list report app.
- Screenshots: `~/workspace/goals/sap/hidden_files/alp-enrich/`
  (01 three visual filters, 02 click store 2000, 03 click
  supplier visual filter, 04 click source visual filter,
  05 list report regression).

**Update on the Mac:** `git pull`, restart server,
hard reload page (Cmd+Shift+R). No `npm install`, no
`cds deploy` (only annotations and manifest changed).

**Rollback point:** Commit `e6080e17` (status after section 24) —
retrieving the three ALP files from there is sufficient.

---

## 26. Launchpad start page as fourth entry (2026-12-29)

**Occasion:** User's specification (18:51): a common
main menu for the three frontends – a start page with three
modules (List / UI5 / Analytic), click leads into the respective app.

**New:** `app/home/webapp/index.html` – a purely static page
(no UI5 bootstrap, no service/model intervention). CAP delivers
the `app/` folder statically, the page needs no configuration. **URL: <http://localhost:4004/home/webapp/index.html>**

**Structure (Fiori launchpad look, Horizon light):**
- Shellbar row "Scan-to-PO" + note on the CAP service
- Title "Scan-to-PO – Startseite", subtitle "Ein Fundament,
  drei Fronten", one explanatory sentence about the common backend
- Total row from the seed baseline: **17 Anträge · CHF 19'075
  Gesamtvolumen · 11 Filialen** (no new numbers invented)
- Three tiles clickable over their whole area (narrow viewport: stacked
  one below the other):
  1. **List Report** – Verwaltung · Sachbearbeitung (Fiori
     Elements), footer "Prüfen → Freigeben → Bestellung"
  2. **UI5 Freestyle** – Operative Front (handgebautes UI5),
     footer "Erfassen → Bearbeiten → Rückfragen"
  3. **Analytical List Page** – Management · Controlling (nur
     lesend), KPI footer "17 Anträge · CHF 19'075"
- Footnote with the honest classification: Extraction and BAPI
  simulated, in production DOX or API_PURCHASEORDER_PROCESS_SRV.

**Link lesson (empirical):** The tiles link relatively with
`../../<app>/webapp/index.html`. A simple `../` is **not** enough:
The page lies under `/home/webapp/`, a `../`
lands in `/home/` → 404 ("Cannot GET /home/review/..."), occurred
in the headless test in this way and corrected. With `../../` the
sibling structure is correct locally (cds-serve) and corresponds to the
AppRouter pattern (`^/<app>/(.*)$` routes on the same level).

**Verification (headless real rendering, port 4009, proxy CDN):**
- Start page renders (desktop + narrow stacked), three tiles
  with correct hrefs.
- Tile "UI5 Freestyle" → review app as delivered: Visual
  filter (standard blue) + grid "Anträge (17)", no ModuleErrors.
- Tile "Analytical List Page" → ALP as delivered: three
  visual filters (9/4/2, 7/4/4, 11/5/2 K CHF), main chart
  "Betrag pro Filiale" (11 columns), table "Anträge (17)".
- Tile "List Report" → FE app: In the sandbox the
  known CDN artefact remains (§19/§22): The FE app boots UI5
  **1.120.0**, whose core files the sandbox proxy blocks
  (ERR_BLOCKED_BY_ORB → ModuleError, white page). Therefore, as
  in §19/§22, verified with a throwaway copy on 1.120.54:
  Click from start page → list report renders completely
  ("Anträge (17)", all 17 rows with ANG-2026 numbers, filters
  Lieferant/Status/Filiale/Quelle, actions incl. "E-Mail
  senden"), no ModuleErrors. Delivered files unchanged;
  on the user's Mac the FE app runs
  (there no proxy artefact).
- The other console messages (LrepConnector 404, FE hint
  on the sourceType value list from §22, sap/chart-messages 404 of the
  ALP) are existing stock and not caused by the start page.
- Screenshots: `~/workspace/goals/sap/hidden_files/launchpad/`
  (01 start page, 02 start page narrow, 03 FE list from the
  1.120.54 test copy, 04 freestyle, 05 ALP).

**Open (existing stock, not this round):** `mta.yaml`/`approuter`
so far only lead review + fiori-elements as HTML5 modules;
home (and analytics, cf. §19) would need for a BTP deployment
each their own module + route – add them during deployment packaging,
relative links then remain valid.

**Update on the Mac:** `git pull`, restart server,
hard reload page (Cmd+Shift+R). No `npm install`, no
`cds deploy` (only a new static file).

**Rollback point:** Commit `3b22310c` (status after section 25) —
deleting the folder `app/home/` is sufficient.

## 27. Freestyle list: amount editable again (2026-12-29)

**Occasion:** The user sent a screenshot of the
amount column at 19:56 and ordered: "改成edit" (make amount
editable again). This is a deliberate single correction to
section 24 – only this one column is taken back, the
other eight read-only columns remain as defined in §24.

**Changed file** (freestyle app only):
- `app/review/webapp/controller/List.controller.js` –
  `totalAmount` removed from `_readOnlyProps` (with explanatory
  comment at the place), the header comment of the read-only logic
  adjusted accordingly. As a result `_applyReadOnlyColumns`
  no longer replaces the SmartTable template of the amount column; it renders
  again the original `sap.m.Input` with the same binding and
  formatting as before §24. No intervention in service, data model
  or annotations; detail page (items quantity/unit price)
  unchanged.

**Status of the list after that:**
- Editable: `totalAmount` Betrag (Input), `paymentTerms`
  Zahlungsbedingung (Input), `quoteDate` Angebotsdatum
  (DatePicker) – incl. "Änderungen speichern/verwerfen".
- Read-only (unchanged §24): Antragsnummer, Lieferantennr.,
  Lieferant, Filialnr., Filiale, Status, Quelle, PO-Nummer
  (each `sap.m.Text`).

**Verification** (Headless Chrome/chrome-headless-shell, real
rendering against a DB copy on port 4011; 24 individual checks,
all passed, no ModuleErrors):
- Column templates via control tree: Amount `sap.m.Input`, the
  eight §24 columns `sap.m.Text`, payment terms `sap.m.Input`,
  quotation date `sap.m.DatePicker`. First row (ANG-2026-1301):
  Amount cell is a rendered input with value "1,312.00",
  supplier no. cell pure text "100001".
- Edit end-to-end: Amount of the first row changed via keyboard from
  1,312.00 to 1,400.50 → pending change in the V2 model →
  "Änderungen speichern" (real mouse click) → toast "Änderungen
  gespeichert." → read back via API: `totalAmount = 1400.5`.
- **Existing behaviour (not touched, only noted):** The
  save run renumbers the request as before
  (ANG-2026-1301 → ANG-2026-1328) and sets the source to
  "Manuell" – the same behaviour as with every other
  cell editing since the SmartTable migration.
- Read-only counter-check: Click into the supplier no. cell +
  typing changes nothing, cell remains pure text without input.
- Regressions: Visual filter column 2000 (Winterthur) → 1 request,
  "Alle anzeigen" → 17 requests again; all toolbar actions
  present (among others Als geprüft markieren / Freigeben /
  Bestellung anlegen / Änderungen speichern / verwerfen).
- Screenshots: `~/workspace/goals/sap/hidden_files/list-betrag-edit/`
  (01 list with editable amount, 02 after saving).

**Update on the Mac:** `git pull`, restart server,
hard reload page (Cmd+Shift+R). No `npm install`, no
`cds deploy` (no model/service change).

**Rollback point:** Commit `521224c8` (status after section 26) —
retrieving `app/review/webapp/controller/List.controller.js` from there is sufficient.

---

## 28. Root URL redirects to the launchpad start page (2026-12-29)

**Occasion:** The user sent a screenshot of the
root URL (`https://scan-to-po.onrender.com/`) at 22:23: There still stood
the dark blue standard page "Welcome to @sap/cds
Server" with the list of web applications and service endpoints –
the redesigned launchpad (§26/restyle) only hangs under
`/home/webapp/index.html`, the front door `/` continued to show the
CDS standard page ("es hat sich nichts geändert").

**Change** (exactly one new file, nothing else touched):
- `app/index.html` (new, in the `app/` folder next to `home`, `review`,
  `fiori-elements`, `analytics`): CAP delivers its own
  `./app/index.html` at the root URL instead of the generated
  welcome page (the standard page itself refers to this
  possibility: "You can replace it with a custom ./app/index.html").
  The page redirects immediately to `/home/webapp/index.html`:
  Meta refresh (0 seconds) plus `window.location.replace(...)`
  as JavaScript safeguard (replaces the history entry, so that
  the back button does not land in the redirect). For the
  case that a redirect is blocked, the page shows
  a marked fallback: plum background `#3D1745`,
  ivory text, title "Scan-to-PO" and a button "Zum
  Startbereich" to `/home/webapp/index.html`. No dependencies,
  no build step.

**Verification locally** (server on port 4004):
- `GET /` → HTTP 200 with the new redirect page (meta refresh
  + `location.replace` + fallback link in the body); the string
  "Welcome to @sap/cds" no longer occurs.
- `GET /home/webapp/index.html` → HTTP 200 (start page, target of the
  redirect).

**Live (Render):** After the push, Render deploys automatically anew;
the root URL then delivers the same redirect page and lands
on the new start page (checked via `curl`, see commit below).

**Update on the Mac:** `git pull`, restart server,
hard reload root URL. No `npm install`, no `cds deploy`
(no model/service change).

**Rollback:** Deleting `app/index.html` is sufficient – CAP then falls back to
the generated welcome page.
