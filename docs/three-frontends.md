# Three Fronts, One Foundation — The Three Interaction Patterns in Detail

Scan-to-PO has **three frontends on one backend**. That is not
technology for its own sake: in purchasing, three roles work with the same
requests, but with completely different work —

- **Administration / clerical processing** reviews and releases (many
  cases, always the same, audit-proof),
- the **operational front** captures and corrects (quotes arrive as
  PDF, photo or email, follow-up questions included),
- **Management / Controlling** only wants to see where things are stuck
  (totals, distributions, anomalies — no editing).

Each of these jobs gets the surface that fits it. What
all three share is in the shared foundation; what
distinguishes them is in the three sections after that. The short version
with a comparison table is in the [README](../README.md#architecture-one-foundation-three-fronts),
the complete operating and technical documentation in
[`LOCAL_RUN.md`](../LOCAL_RUN.md).

---

## The Shared Foundation

| Building block | Status |
|---|---|
| Backend | SAP CAP (Node.js / CDS), service `ScanToPoService` |
| Endpoints | OData V4 `/odata/v4/scan-to-po` · OData V2 `/odata/v2/scan-to-po` (V2 adapter, for the SmartTable of the Freestyle app) |
| Data model | `PurchaseRequests`, `PurchaseRequestItems`, `PurchaseOrders` (with items and RETURN lines), `SourceDocuments` (original documents), `SentEmails` (demo outbox), `DemoUsers` |
| Database | SQLite locally (seed CSVs in `db/data`); SAP HANA Cloud in the production profile — configuration only |
| Status chain | `Entwurf → Geprüft → Freigegeben → Bestellung angelegt`; a purchase order can **only** arise from `Freigegeben` |
| Rules | Enforced server-side (not in the UI): segregation of duties / four-eyes principle (Creator ≠ Reviewer ≠ Approver), 15-part exception catalog at PO creation, file guard for uploads (magic bytes, max. 10 MB) |
| External systems | As mocks with real interface shapes: document extraction (`srv/mock-dox.js` → target SAP DOX), PO creation (`srv/mock-po.js`, BAPI-shaped payload + RETURN → target `API_PURCHASEORDER_PROCESS_SRV`), master data (`srv/mock-masterdata.js` → target released S/4 APIs), email (simulated inbox + demo outbox → target Integration Suite / SMTP) |

Consequence: a request created in one front is in
the other two immediately visible — with the same status, the same
items and the same history. No front can bypass the rules,
because they do not live in the fronts.

---

## Front 1 · Fiori Elements — Administration / Clerical Processing

**For whom:** Reviewers, approvers and buyers in day-to-day business.
**Scenario:** Many requests, always the same process, every decision
must be traceable. For that, the generated standard app is the
right form: no special paths, no hidden functions, new
colleagues find their way around without training.

**Structure** (`app/fiori-elements/`, generated purely from
`annotations.cds` — no view/controller code of its own,
exception: the controller extension for the email action):

- **List Report** with the columns Supplier no., Supplier,
  Quote number, Store no., Store, Amount, Status (with
  criticality), Source, PO number.
- **Four selection fields** in the filter bar — Supplier, Status,
  Store and Source, with value help or a fixed value list
  (details: `LOCAL_RUN.md` §22).
- **Object Page** with request data, items and — as soon as a
  purchase order exists — the section "Purchase Order
  (BAPI_PO_CREATE1)" with header data, items and RETURN table.
- **Custom action "Send Email"** in the list toolbar (the same
  follow-up-question function as in Front 2, §18 in `LOCAL_RUN.md`).

**Process (transaction flow):**

1. Open the list, narrow it down via the selection fields (e.g.
   Status = Geprüft).
2. Open the request; check the items. Items with
   extraction confidence < 0.80 are flagged and must be individually
   confirmed.
3. "Mark as reviewed" (reviewers only, Creator ≠ Reviewer).
4. "Release" (approvers only, Reviewer ≠ Approver) — the release
   is the controlled gate of the chain.
5. "Create purchase order" (from Freigegeben, for any user): the
   service runs the 15-part exception catalog; errors (type E)
   block with a message, warnings (type W) are displayed; on
   success the PO number together with the RETURN table is on the
   Object Page.

Since locally there is no real login, Fiori Elements asks for the demo user (`USER01`–`USER04`) as a parameter at every
action; the role check happens server-side. In the production profile the
identity comes from the JWT (XSUAA), the rules stay the same.

**Deliberately not in this front:** data capture. Upload, photo,
samples and the email inbox exist only in Front 2 — the
administration app is the review and release workplace, not the
front door.

---

## Front 2 · Freestyle UI5 — Operational Front

**For whom:** The creators and clerks to whom the
quotes actually arrive.
**Scenario:** Unstructured inputs (PDF, paper photo, email),
corrections to extracted values, follow-up questions to suppliers. That
fits into no generated standard layout — therefore hand-built,
but in the same Fiori/Horizon look as Front 1.

**Structure** (`app/review/webapp/`):

- **List:** SmartFilterBar + SmartTable (Grid Table) on the
  OData V2 endpoint, above it the **Visual Filter** — a
  column chart "Amount per Store" from server-side
  `$apply` aggregation; a click on a column filters the
  table to that store. Demo user switcher in the
  header; the three workflow actions also run as
  mass actions over the selection.
- **Detail page** (Object Page layout, OData V4): header KPIs,
  original document (the uploaded file can be retrieved again),
  request data, items, actions, process/history incl.
  "Sent follow-up questions".
- **Inbox view:** simulated purchasing inbox; emails with
  a quote are imported per click, emails without a quote and
  duplicate imports are rejected by the service.

**Process (front flow):**

1. **Capture:** Upload a PDF, take a photo (multiple photos
   are merged server-side into one PDF), choose a sample
   or import an email. Before extraction, the file guard checks
   type (magic bytes) and size (max. 10 MB); rejected files
   leave no request behind.
2. **Extract:** The extraction mock fills header and items
   incl. confidences; the new request appears with a NEW flag
   in the list.
3. **Correct:** In the detail, items in status
   `Entwurf` can be changed directly in the cell (quantity, unit price);
   saving happens via the action `correctItems` — the server
   recalculates totals and checks, among other things, the packaging unit.
4. **Ask a follow-up question:** From the detail, compose an email to the
   supplier (or a colleague); on request the system attaches a server-generated **PDF dossier** and/or an
   **Excel file**. The email lands in the demo outbox
   (`SentEmails`) and is visible in the request's history —
   in production that would be the SMTP/Integration Suite sending.
5. **Continue in the workflow:** Reviewing, releasing and creating the purchase order
   work here exactly as in Front 1 (the same actions,
   the same rules) — the front is an additional door into
   the same process, not a second logic.

**Technical notes:** The SmartTable needs an OData V2 model
(hence the V2 adapter on the same service; detail and actions
continue to run via V4). The app starts with UI5 1.120.54, because the
SmartTable needs a module that is missing in the public 1.120.0 CDN
(`LOCAL_RUN.md` §12/§13).

---

## Front 3 · Analytical List Page — Management / Controlling

**For whom:** Purchasing management and Controlling.
**Scenario:** No single request is of interest, but the
overall picture: How much money is tied up in which status? Which store
stands out? Where do the blocked cases accumulate? The ALP
answers that at a glance — and deliberately allows **no**
editing.

**Structure** (`app/analytics/`, Fiori Elements, annotations with
their own qualifiers in `annotations.cds`, so that the List Report app
remains untouched):

- **Column chart "Amount per Store"** above the table
  (dimension `plant`, sum over `totalAmount`, server-side
  `$apply`; the same values as the Visual Filter in Front 2).
- **Visual Filter "Amount per Status"** in the filter bar
  (bar chart; for system reasons shows the top 3 status values).
- **Table** below it with the same request columns as the List
  Report (ResponsiveTable with the 17 detail lines).

**Process (analysis flow):**

1. Open the ALP — chart and table show the total population
   (seed basis: 17 requests, CHF 19'075 across 11 stores).
2. Read the distribution in the chart: Which store carries the largest
   total, which status dominates?
3. Click a column — the table filters to exactly that
   store; that turns the anomaly into a concrete list.
4. Take note of the result or pass it on to clerical processing.
   **Editing happens in Front 1 or 2** — the ALP
   has no actions and no detail navigation; that is
   intentional, not a missing feature (in the launchpad that would be the
   jump via intent navigation into the transactional app).

**Technical notes:** In Fiori Elements V4 the ALP is a
List Report variant; primary and secondary views point to
the same PresentationVariant (`defaultPath: "both"` → chart and
table linked). FE charts need a **DynamicMeasure** on
an AggregatedProperty. The app starts with UI5 1.120.54, because
the chart library `sap.chart` is not delivered in the public 1.120.0 CDN
(`LOCAL_RUN.md` §9/§19). The ALP is not yet
wired into `mta.yaml` — a BTP deployment of the ALP would be a
step of its own.

---

## Comparison at a Glance

| | Front 1 · Fiori Elements | Front 2 · Freestyle UI5 | Front 3 · ALP |
|---|---|---|---|
| **Role** | Administration / Clerical Processing | Operational Front | Management / Controlling |
| **Floorplan** | List Report + Object Page | SmartTable list + Object Page detail | Chart + Table |
| **Main work** | Review, Release, Create purchase order | Capture, Correct, Follow-up questions | Observe, Find anomalies |
| **Strength** | Standard, generated, low-maintenance | Non-standard interaction (photo, chart in the list, attachments) | Aggregation and overview without distraction |
| **Limit** | No capture entry point | Hand-built = own maintenance effort | No editing, no detail navigation |
| **Endpoint** | OData V4 | OData V2 (list) + V4 (detail/actions) | OData V4 (`$apply`) |
| **UI5 version** | 1.120.0 | 1.120.54 | 1.120.54 |

All statements describe the local prototype status. Extraction
and PO creation run against mocks; the production target picture is
in `LOCAL_RUN.md` §7.
