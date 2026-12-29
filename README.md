# Scan-to-PO — From Supplier Quote to Purchase Order

**Retail tail spend, digitised:** a supplier **quote** comes in as a PDF, a photo
or an e-mail, its fields are extracted, checked and released in a four-eyes
chain — and only then turned into an SAP purchase order.

![Status](https://img.shields.io/badge/status-local%20prototype%20%C2%B7%20deployment--packaged-yellow)
![Built with](https://img.shields.io/badge/built%20with-SAP%20CAP%20(Node.js)-blue)

> [Screenshot: Freestyle UI5 review app — SmartTable list with visual filter by store]
> [Screenshot: Object page with extracted line items, confidence flags and workflow actions]
> [Screenshot: Fiori Elements app — list report and object page on the same backend]
> [Screenshot: Analytical List Page — amount-by-store chart and totals for management]

---

## The scenario

A Swiss retail chain procures **store supplies and project demand** (indirect
purchasing / tail spend): shop fittings for openings and refurbishments,
equipment, services, and goods from small local suppliers who have no system
integration and still send paper or PDF quotes. Merchandise replenishment runs
fully automatically in retail — this app deliberately models the other side:
turning those unstructured quotes into a controlled, auditable SAP process.

## The process

```
Quote intake ──► Extraction ──► Review ──► Release ──► PO creation
 (Creator)       (mock DOX)     (Reviewer) (Approver)  (any user, BAPI-style)
```

Four intake channels feed the same pipeline: **PDF upload**, **photo** (several
photos are merged server-side into one PDF), a simulated **e-mail inbox**, and
five built-in **sample quotes**. The request then moves through the status
chain `Draft → Reviewed → Released → PO created`. A purchase order can only be
created from status *Released* — the release is the controlled gate of the
chain; who creates the PO afterwards is recorded, but no longer role-bound.

### Segregation of duties (enforced server-side)

| Demo user | Name | Role | May |
|---|---|---|---|
| USER01 | Anna | Creator | Create requests, upload/photo extraction, import e-mail |
| USER02 | Peter | Reviewer | Confirm low-confidence items, mark as reviewed |
| USER03 | Laura | Approver | Release |
| USER04 | Karl | Buyer | No exclusive rights — like everyone, may create the PO once released |

1. **Creator ≠ Reviewer** — whoever captured a request cannot review it.
2. **Reviewer ≠ Approver** — whoever reviewed it cannot release it.
3. Every step is stamped (who/when) and shown in the request history.

Violations are rejected by the service with HTTP 403 and a concrete message —
the UI merely reflects the rules, it does not own them.

### Review quality gates

- Line items extracted with **confidence < 0.80** are highlighted and must be
  **confirmed individually** by the reviewer before the request can be marked
  as reviewed.
- Marking as reviewed re-validates the whole document: supplier present,
  quantities > 0, no negative prices, line totals = quantity × unit price,
  item sum = header total, delivery date not in the past.
- Uploads pass a file guard first: PDF/JPG/PNG verified by **magic bytes**
  (a renamed text file is detected), max. 10 MB; rejected files leave no
  request behind. Accepted originals are stored and viewable in the detail.

### The 15-check exception catalog (runs at PO creation)

PO creation builds a BAPI-shaped payload and — like the real
`BAPI_PO_CREATE1` — returns a full **RETURN table**. All applicable checks are
collected, not just the first. Type **E** blocks creation (the request stays
*Released* and can be corrected and retried); type **W** only warns. Creation
is idempotent: a second call returns the same PO number.

| No. | Type | Check |
|---|---|---|
| 212 | E | Supplier blocked in the master record |
| 213 | E | Plant / store closed (e.g. plant 2000) |
| 214 | E | Quote expired ("valid until" in the past) |
| 215 | E | Below the supplier's minimum order value |
| 216 | E | Store budget exceeded (remaining budget per plant) |
| 217 | E | Line item without a material number (free text) |
| 218 | E | Material not found in the material master |
| 219 | E | Material not listed for this store |
| 220 | W | Quote price > 10 % above contract price |
| 221 | E | Quantity violates the packaging unit |
| 222 | E | Seasonal material outside its listing window (01 Nov – 31 Dec) |
| 223 | W | Quote currency ≠ CHF |
| 224 | W | Supplier delivery days don't cover the delivery date |
| 225 | W | Food item with a VAT rate other than 2.6 % |
| 898 | E | Total above the CHF 10'000 approval limit (competency rules) |

## Try it: five built-in samples

| # | Sample | Expected outcome |
|---|---|---|
| A | Standard quote, CHF 7'640, 3 items < 0.80 confidence | PO created (one price-deviation warning) |
| B | Quote with problems (EUR, unlisted item, free-text item, wrong pack size) | Creation blocked with 3 errors + 2 warnings — fix and retry works |
| C | Expired quote for the closed Winterthur store | Blocked: store closed + quote expired |
| D | New-store opening project, CHF 24'500 | Blocked: approval limit + store budget |
| E | Local bakery, CHF 381, food items | PO created, warnings for delivery days and VAT rate |

The local database is seeded with **17 further requests across all
statuses** (11 stores, 21 materials, 8 suppliers — all fictional sample
data), totalling CHF 19'075.

## Architektur: Ein Fundament, drei Fronten

![Architektur: Ein Fundament, drei Fronten](docs/architecture.svg)

**Das Fundament ist für alle drei gleich:** ein CAP-Backend
(`ScanToPoService`, OData V4 plus V2-Adapter), ein Datenmodell, eine
Statuskette (`Entwurf → Geprüft → Freigegeben → Bestellung angelegt`)
und ein Regelwerk, das der **Server** durchsetzt — Funktionstrennung
(Vier-Augen-Prinzip), der 15-teilige Ausnahme-Katalog und der
Datei-Guard. Keine Oberfläche kann diese Regeln umgehen, weil sie
nicht in den Oberflächen leben.

Darauf sitzen **drei Fronten**, weil im Einkauf drei Rollen mit
denselben Anträgen arbeiten, aber unterschiedliche Arbeit haben:

**Front 1 — Fiori Elements: Verwaltung / Sachbearbeitung.**
List Report + Object Page, vollständig aus CDS-Annotationen generiert
(kein eigener View-/Controller-Code). Der Standard-Arbeitsplatz für
Prüfen, Freigeben und Bestellung anlegen: viele Vorgänge, immer
derselbe Ablauf, jede Entscheidung nachvollziehbar. Vier
Selektionsfelder mit Suchhilfen (Lieferant, Status, Filiale, Quelle)
und eine Custom Action „E-Mail senden" in der Liste.

**Front 2 — Freestyle UI5: Operative Front.**
Handgebaut, weil die Erfassung in kein Standard-Layout passt:
PDF-Upload, Foto (mehrere Fotos werden zu einer PDF gemerged),
simuliertes E-Mail-Postfach und Beispiele als Eingänge; SmartTable-
Liste mit Visual Filter (Betrag pro Filiale); Positionen im Detail
inline korrigieren; E-Mail-Rückfrage an Lieferanten mit serverseitig
erzeugtem PDF-Dossier und Excel-Anhang. Dieselben Aktionen und
Regeln wie in Front 1 — eine zusätzliche Tür in denselben Prozess,
keine zweite Logik.

**Front 3 — Analytical List Page: Management / Controlling.**
Fiori-Elements-App nur zum Lesen: Säulenchart „Betrag pro Filiale"
über der Antragstabelle, Visual Filter „Betrag pro Status"; ein
Klick auf eine Säule filtert die Tabelle. Keine Bearbeitung, keine
Aktionen — Überblick und Auffälligkeiten statt Vorgänge.

| | Front 1 · Fiori Elements | Front 2 · Freestyle UI5 | Front 3 · ALP |
|---|---|---|---|
| **Rolle** | Verwaltung / Sachbearbeitung | Operative Front | Management / Controlling |
| **Floorplan** | List Report + Object Page | SmartTable-Liste + Object-Page-Detail | Chart + Tabelle |
| **Stärken** | Standard, generiert, wartungsarm | Nicht-Standard-Interaktion (Foto, Chart in der Liste, Anhänge) | Aggregation und Überblick ohne Ablenkung |
| **Grenzen** | Kein Erfassungs-Einstieg | Handgebaut = eigener Pflegeaufwand | Keine Bearbeitung, keine Detail-Navigation |
| **Endpunkt** | OData V4 | OData V2 (Liste) + V4 (Detail/Aktionen) | OData V4 (`$apply`) |

### Die drei Abläufe auf einen Blick

```mermaid
flowchart TB
    subgraph FE["Front 1 · Fiori Elements — Verwaltung / Sachbearbeitung"]
        F1["Antrag in der Liste öffnen"] --> F2["Positionen prüfen, tiefe Konfidenzen bestätigen"]
        F2 --> F3["Als geprüft markieren"] --> F4["Freigeben"] --> F5["Bestellung anlegen (BAPI-Simulation)"]
    end
    subgraph FS["Front 2 · Freestyle UI5 — Operative Front"]
        S1["Angebot erfassen: PDF · Foto · E-Mail · Beispiel"] --> S2["Extraktion (Mock) füllt Kopf und Positionen"]
        S2 --> S3["SmartTable-Liste: filtern, Visual Filter pro Filiale"]
        S3 --> S4["Detail: Positionen korrigieren, E-Mail-Rückfrage mit PDF/XLSX"]
        S4 --> S5["Workflow-Aktionen wie in Front 1"]
    end
    subgraph ALP["Front 3 · Analytical List Page — Management / Controlling"]
        A1["Aggregierte Sicht öffnen"] --> A2["Chart: Betrag pro Filiale und pro Status"]
        A2 --> A3["Säule anklicken — Tabelle wird gefiltert"]
        A3 --> A4["Auffälligkeit erkennen (nur lesen)"]
    end
    SVC[("ScanToPoService — gemeinsames CAP-Backend<br/>Regeln und Funktionstrennung serverseitig")]
    F3 -.-> SVC
    S5 -.-> SVC
    A2 -.-> SVC
```

Ausführliche Beschreibung der drei Muster — Aufbau, Ablauf in
Schritten, bewusste Grenzen, Technik-Notizen:
**[docs/three-frontends.md](docs/three-frontends.md)**.

| Layer | Implementation |
|---|---|
| Backend | SAP CAP (Node.js / CDS), service `ScanToPoService` at `/odata/v4/scan-to-po`, plus OData V2 at `/odata/v2/scan-to-po` (V2 adapter, serves the SmartTable) |
| Data model | `PurchaseRequests`, `PurchaseRequestItems`, `PurchaseOrders` (with items + RETURN lines), `SourceDocuments` (original files), `SentEmails` (demo outbox), `DemoUsers`, non-persistent `EmailInbox` |
| Frontend 1 | **Fiori Elements** (Verwaltung) — list report + object page rendered purely from CDS annotations (`app/fiori-elements/annotations.cds`), no view/controller code except the e-mail action extension |
| Frontend 2 | **Freestyle SAPUI5** (operative Front) — SmartTable list on OData V2 with a server-side `$apply` visual filter (amount by store), object-page-style detail on V4, e-mail inbox view (`app/review/webapp`) |
| Frontend 3 | **Analytical List Page** (Management) — Fiori Elements chart + table on the same service, read-only (`app/analytics`) |
| Database | SQLite locally (seed CSVs in `db/data`); SAP HANA Cloud in the production profile — pure configuration, no code fork |
| Auth | Demo users locally; XSUAA with the four business roles in the production profile (actor resolved from the JWT, SoD rules unchanged) |

## Honest status: prototype locally, production path designed

This is a **local prototype**. Extraction and PO creation run against mocks
because no SAP system and no BTP account are attached yet. The interfaces are
built against the real contracts, so going productive is configuration and
service hookup, not a rewrite:

| Concern | Local (mock) | Production target |
|---|---|---|
| Document extraction | `srv/mock-dox.js` (deterministic per sample variant) | **SAP Document Information Extraction (DOX)** with supplier templates |
| PO creation | `srv/mock-po.js` — BAPI-shaped payload + RETURN table | **`API_PURCHASEORDER_PROCESS_SRV`** (wraps `BAPI_PO_CREATE1`) via Destination + Cloud Connector |
| E-mail intake | Simulated inbox (3 fixture mails) | **SAP Integration Suite** mail monitoring with deduplication |
| Supplier inquiry e-mail | Demo outbox (`SentEmails`); PDF dossier / Excel generated server-side (`srv/pdf-dossier.js`, `srv/xlsx-export.js`) | Real SMTP sending via destination / Integration Suite |
| Master data checks | `srv/mock-masterdata.js` (plants, materials, suppliers, limits) | Released S/4 APIs: business partner, material/listing, contract prices, budgets |
| File storage | Bytes in the local database | SAP Document Management Service; **SAP Malware Scanning Service** before storage (the local guard checks type/size only — it is not a virus scan) |
| Approval workflow | In-app status chain with SoD | SAP Build Process Automation + Task Center, identities via SAP Cloud Identity Services |
| Events | — | SAP Event Mesh (PO created / creation failed / limit exceeded) |

**Deployment packaging is done and locally validated** (`mta.yaml`,
`xs-security.json` with role templates for Creator/Reviewer/Approver/Buyer,
AppRouter, HANA deployer; the MTAR build runs and its contents were verified).
What remains is account-side: provision HANA Cloud, deploy, assign role
collections, and verify the login → token → role → four-eyes flow end to end.
The exact account-day sequence is documented in `LOCAL_RUN.md` (§10).

## Run it locally

**Prerequisite: Node.js 22 LTS.** (Node 26 does not work — the native
`better-sqlite3` module fails to build there.)

```bash
npm install
npm run deploy:sqlite   # npx cds deploy --to sqlite:db.sqlite, incl. seed data
npm start               # CAP server on http://localhost:4004
```

Then open:

- Freestyle review app: <http://localhost:4004/review/webapp/index.html>
- Fiori Elements app: <http://localhost:4004/fiori-elements/webapp/index.html>
- Analytical List Page: <http://localhost:4004/analytics/webapp/index.html>
- OData service: `http://localhost:4004/odata/v4/scan-to-po` (V2: `/odata/v2/scan-to-po`)

In the Fiori Elements app, workflow actions ask for the acting demo user
(`USER01`–`USER04`) as an action parameter; the freestyle app has a user
switcher in the header. Full walkthrough, button map and troubleshooting:
**`LOCAL_RUN.md`**.

## Repository structure

```
db/schema.cds              Data model: requests, items, orders, source documents, outbox
srv/service.cds            OData V4 service definition + actions
srv/service.js             Action logic, role checks, segregation of duties
srv/mock-dox.js            Mock document extraction (5 sample variants)
srv/mock-po.js             BAPI_PO_CREATE1 simulation + 15-check catalog
srv/mock-masterdata.js     Mock master data: stores/budgets, 21 materials, 8 suppliers
srv/mock-mail.js           Simulated purchasing inbox (3 mails)
srv/pdf-dossier.js         Server-side PDF dossier (inquiry attachment + export)
srv/xlsx-export.js         Server-side Excel export of a request
app/review/webapp/         Freestyle SAPUI5 app (SmartTable list, detail, inbox)
app/fiori-elements/        Fiori Elements app (annotations only + e-mail extension)
app/analytics/             Analytical List Page app (annotations only)
docs/architecture.svg      Layered architecture diagram (three fronts, one foundation)
docs/three-frontends.md    The three front patterns in detail (roles, flows, limits)
approuter/                 SAP AppRouter (routes for the two transactional UIs + OData)
tools/make-app-zip.js      Dependency-free ZIP writer for the MTA build
examples/                  Example PO payload as sent to the S/4 API
mta.yaml                   BTP deployment descriptor (CF) — ALP not wired yet
xs-security.json           XSUAA scopes + role templates (4 business roles)
LOCAL_RUN.md               Full local run + scenario documentation (German)
```

## Tech stack

SAP CAP (Node.js, CDS) · OData V4 · SAPUI5 / Fiori Elements (SAP Horizon) ·
SQLite (local) · SAP HANA Cloud (production profile) · XSUAA · SAP AppRouter ·
Cloud MTA Build Tool

## Data & disclaimer

All data in this repository is **fictional sample data** (companies marked
"(Beispiel)", demo users USER01–USER04). No real company, supplier or personal
data is used. This is a personal portfolio project, not an SAP product.

---

## Kurzfassung (Deutsch)

**Scan-to-PO** digitalisiert den indirekten Einkauf (Tail Spend) einer
Schweizer Detailhandelskette: Ein Lieferanten-**Angebot** wird per PDF, Foto
oder E-Mail erfasst, die Felder werden extrahiert und in einer Vier-Augen-Kette
(Erfasser → Prüfer → Freigeber, Funktionstrennung serverseitig erzwungen)
geprüft und freigegeben; erst danach entsteht per BAPI-förmiger Simulation
(`BAPI_PO_CREATE1` mit vollständiger RETURN-Tabelle und 15-teiligem
Ausnahme-Katalog) eine Bestellung. **Ein Fundament, drei Fronten** auf demselben
CAP-Backend und denselben Regeln: Fiori Elements (rein
annotierungsgetrieben) für die Verwaltung, eine handgebaute
SAPUI5-App für die operative Erfassung und eine Analytical List
Page (nur Lesen) für Management und Controlling. Lokal laufen Extraktion und Bestellanlage
gegen Mocks; der Produktivpfad (DOX, `API_PURCHASEORDER_PROCESS_SRV` über
Destination/Cloud Connector, HANA Cloud, XSUAA-Rollen) ist als Zielbild
beschrieben und das BTP-Deployment ist verpackt und lokal validiert.
Start: Node 22 LTS, `npm install`, `npm run deploy:sqlite`, `npm start` —
Details in `LOCAL_RUN.md`.

## Development note

Architecture, business logic and the validation rules of this project were defined by me. The code was created with AI assistance (AI assistants and GitHub Copilot) and was reviewed, tested and accepted by me.

*Architektur, Fachlogik und Regeln stammen von mir; der Code ist KI-gestützt entstanden und von mir geprüft und abgenommen.*
