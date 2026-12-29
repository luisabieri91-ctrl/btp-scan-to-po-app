# Scan-to-PO — Lokale Ausführung und Szenario-Dokumentation

CAP-Anwendung (Node.js / CDS, SQLite lokal) mit SAPUI5-Review-App.
Szenario: Eine Schweizer Detailhandelskette beschafft **Filialbedarf** (indirekter
Einkauf). Ein Lieferanten-**Angebot** wird erfasst, extrahiert, geprüft,
freigegeben und am Ende per **BAPI-Simulation** (`BAPI_PO_CREATE1`) in eine
Bestellung überführt. Alle externen Systeme (Document Extraction, S/4-BAPI,
E-Mail-Postfach, Stammdaten) sind als Mocks implementiert — die Ablauflogik
entspricht aber der produktiven Kette.

---

## 1. Lokal starten

**Voraussetzung: Node.js 22 LTS.** Node 26 funktioniert nicht — das native
Modul `better-sqlite3` lässt sich damit nicht bauen und `npm install`
schlägt fehl. Prüfen mit `node -v` (erwartet `v22.x`).

```bash
cd btp-scan-to-po-app
npm install
npm run deploy:sqlite        # entspricht: npx cds deploy --to sqlite:db.sqlite
npm start                    # startet den CAP-Server (cds-serve)
```

Danach:

- Server-Startseite: <http://localhost:4004>
- Review-App: <http://localhost:4004/review/webapp/index.html>
- OData-Service: `ScanToPoService` (Entitäten `PurchaseRequests`,
  `PurchaseRequestItems`, `EmailInbox`)

Hinweise:

- Die SQLite-Datei `db.sqlite` ist lokaler Laufzeitstand und wird **nicht**
  mitversioniert. Nach Code-Änderungen am Modell: erneut deployen und den
  Server neu starten.
- Der Server belegt Port **4004**. Läuft noch eine alte Instanz, meldet der
  Start `EADDRINUSE`. Alte Instanz beenden mit `lsof -ti:4004 | xargs kill`
  (oder das laufende Terminal mit Ctrl+C stoppen) und erneut `npm start`.
- Über GitHub synchronisieren: Änderungen werden in das private Repo
  `luisabieri91-ctrl/btp-scan-to-po-app` gepusht; lokal per Git-Pull holen
  und danach deployen + neu starten.

---

## 2. Ablauf: Angebot → Prüfung → Freigabe → Bestellung

```
Angebot erfassen ──► Extraktion ──► Prüfen ──► Freigeben ──► Bestellung anlegen
 (Erfasser)          (Mock-DOX)      (Prüfer)   (Freigeber)    (jeder Benutzer, BAPI)
```

Statuskette des Antrags: `Entwurf → Geprueft → Freigegeben →
BestellungAngelegt`. Eine Bestellung kann **nur** aus dem Status
`Freigegeben` angelegt werden — die Freigabe ist das kontrollierte Gate
der Kette. Wer sie danach anlegt, ist nicht mehr rollengebunden: **jeder**
Demo-Benutzer darf den Button drücken; aufgezeichnet wird `poCreatedBy`.

### Eingangskanäle (alle laufen durch dieselbe Extraktions-Pipeline)

| Kanal | Beschreibung |
|---|---|
| **PDF-Upload** | Angebot als PDF hochladen; Mock-Extraktion füllt Kopf und Positionen. |
| **Foto** | Papierangebot fotografieren (mehrere Fotos werden serverseitig zu einer PDF gemerged). Foto-Konfidenzen sind pauschal um 0.06 tiefer als bei PDF — Papier ist schwerer lesbar. |
| **Beispiele** | Fünf eingebaute Beispiel-Angebote (A–E, siehe Abschnitt 3) — ohne Datei sofort durchspielbar. Das Standard-Angebot liegt auch als echte PDF bei: `app/review/webapp/sample/beispielrechnung.pdf` (Angebot ANG-2026-1247, gültig bis 20.01.2027, Liefertermin 15.01.2027, Nettobetrag CHF 7'067.53 + 8.1 % MwSt CHF 572.47 = CHF 7'640.00). |
| **E-Mail-Eingang** | Simuliertes Einkaufs-Postfach (View „E-Mail-Eingang") mit drei Mails: MAIL-001 = Beispiel A (Retail Bedarf AG), MAIL-002 = Beispiel E (Bäckerei), MAIL-003 = Newsletter **ohne** Angebot. Import legt einen Antrag mit Quelle `Email` an. Mails ohne Angebot werden mit 400 abgelehnt, ein zweiter Import derselben Mail mit 409 (kein Duplikat). Der Import-Status ist prozesslokal und wird bei Server-Neustart zurückgesetzt (Mock-Verhalten). |

### Prüfung (Review)

- Kopf- und Positionsfelder sind im Detail editierbar (Menge, Einzelpreis,
  Texte, Termine …), auch noch im Status `Freigegeben` — so lassen sich
  Fehler aus der Bestellanlage korrigieren und die Anlage wiederholen.
- Positionen mit **Confidence < 0.80** sind gelb markiert und müssen vom
  Prüfer **einzeln bestätigt** werden (Aktion `confirmItem`). Vorher lässt
  sich der Antrag nicht als geprüft markieren.
- `markReviewed` validiert zusätzlich: Lieferant vorhanden, Mengen > 0,
  keine negativen Preise, Positionssumme = Menge × Einzelpreis pro Zeile,
  Summe der Positionen = Gesamtbetrag im Kopf, Lieferdatum nicht in der
  Vergangenheit. Abweichungen geben eine 400-Meldung mit konkreter Ursache.
- Die Konfidenzen existieren nur auf Positionsebene; für Kopffelder liefert
  der DOX-Mock keine Feld-Konfidenzen.

### Bestellanlage (BAPI-Simulation)

`createPurchaseOrder` baut eine BAPI-förmige Payload (`POHEADER` /
`POITEM`, Buchungskreis 1000, Belegart NB, Einkaufsorganisation 1000,
Einkäufergruppe **F01** Filialbedarf, Lagerort 0001, Werk = Filiale aus dem
Antrag) und liefert — wie das echte `BAPI_PO_CREATE1` — eine komplette
**RETURN-Tabelle** zurück. Vor der Anlage läuft der Ausnahmen-Katalog
(Abschnitt 5): alle zutreffenden Prüfungen werden gesammelt, nicht nur die
erste. Typ **E** blockiert die Anlage (keine Bestellung, Status bleibt
`Freigegeben`, erste E-Meldung steht in `poError`); Typ **W** warnt nur.
Die Anlage ist idempotent: ein zweiter Aufruf liefert dieselbe
Bestellnummer mit einer S-Meldung „bereits angelegt". Die RETURN-Tabelle
wird im Detail als MessageStrips (E rot, W orange, S grün) angezeigt.

### Vervollständigte BAPI-Daten (Feldliste, Persistenz, Anzeige)

Die Payload entspricht jetzt der vollen Struktur von `BAPI_PO_CREATE1`
(alle Werte aus Antrag, Positionen und Stammdaten abgeleitet):

- **POHEADER**: COMP_CODE, DOC_TYPE, VENDOR, PURCH_ORG, PUR_GROUP,
  CURRENCY — plus DOC_DATE (Anlagedatum), LANGU `DE`, PMNTTRMS als
  **Zahlungsbedingungs-Code** (Mapping des Antragstexts, z. B. „30 Tage
  netto" → `ZB30`, „… Skonto" → `ZB32`; `paymentTermsCode` in
  `srv/mock-masterdata.js`) und CREATED_BY (ausführender Benutzer).
- **POHEADERX / POITEMX**: die X-Strukturen des echten BAPI mit `X` auf
  allen gesetzten Feldern (ohne X-Flag übernimmt das BAPI nichts).
- **POITEM**: wie bisher plus TAX_CODE (Steuerkennzeichen aus dem
  MwSt-Satz der Position: 8.1 % → `A81`, 2.6 % → `A26`, 0 % → `A00`;
  `taxCodeFor` in `srv/mock-masterdata.js`), ITEM_CAT `0` (Normale
  Position), ACCTASSCAT leer (Lagermaterial), GR_PRICE = NET_PRICE,
  PREQ_NAME (Anleger).
- **POSCHEDULE** (neu): pro Position eine Einteilung
  { PO_ITEM, SCHED_LINE `0001`, DELIVERY_DATE = Liefertermin des
  Antrags, QUANTITY }.
- **RETURN** in voller **BAPIRET2**-Form: TYPE, ID, NUMBER, MESSAGE,
  LOG_NO, LOG_MSG_NO (fortlaufend), MESSAGE_V1–V4, PARAMETER
  (`POHEADER` für Kopfprüfungen, `POITEM` für Positionsprüfungen),
  ROW (0 = Kopf, sonst Positionsnummer 10/20/…) und FIELD. Die
  Erfolgsmeldung ist die echte Standardmeldung **S / 06 / 311**
  „Normalbestellung unter der Nummer … angelegt" (Bestellnummer in
  MESSAGE_V1); das Ergebnis führt zusätzlich EXPURCHASEORDER.

**Persistenz:** Bei erfolgreicher Anlage wird die Bestellung als eigene
Entität `PurchaseOrders` (Kopffelder als Spalten) mit den
Kompositionen `PurchaseOrderItems` (Positionen inkl. TAX_CODE und
Lieferdatum aus der Einteilung) und `PurchaseOrderReturnLines`
(komplette BAPIRET2-Zeilen) gespeichert — 1:1 zum Antrag verknüpft
(Navigation `purchaseOrder`), über den Service read-only exponiert.
Die X-Strukturen werden bewusst nicht gespeichert (reine
Übertragungs-Flags). Die drei Seed-Bestellungen 4500000101–103 sind
mit derselben Payload-Form in den Seed-CSVs
(`db/data/scan2po-PurchaseOrders*.csv`) hinterlegt.

**Anzeige in beiden UIs:** Die Fiori-Elements-Object-Page zeigt einen
Abschnitt „Bestellung (BAPI_PO_CREATE1)" (Kopfdaten-Facet,
Positionstabelle inkl. Steuerkennzeichen + Lieferdatum, RETURN-Tabelle
mit Typ als semantischem Status) — nur sichtbar, wenn eine Bestellung
existiert (berechnetes Feld `poFacetHidden` + `@UI.Hidden` auf dem
Facet). Die Freestyle-Detailseite zeigt denselben Abschnitt als
ObjectPage-Abschnitt mit identischen drei Blöcken. Damit ist die
angelegte Bestellung jederzeit wieder lesbar, nicht nur im
Aktions-Ergebnis.

### Buttons im UI (Button-Map)

Jeder Schritt der Kette ist per Klick ausführbar — keine API-Aufrufe nötig.
Deaktivierte Buttons zeigen einen kurzen Hinweis, warum sie gesperrt sind.

**Listen-View (Startseite) — Analytical List Page**

Die Startseite ist als Analytical List Page aufgebaut (helles Horizon,
Freestyle-UI5): oben die Filterleiste, darunter der Visual Filter
(Säulen-Chart nach Filiale), dann die Tabelle mit den Workflow-Aktionen. Das Chart
wird per serverseitiger `$apply`-Aggregation aus
**allen** Anträgen berechnet; die
Filterleiste wirkt nur auf die Tabelle. (Technischer Hinweis: Die Views
nutzen Expression Bindings, z. B. für die Status-Anzeige — dafür muss im
Bootstrap der `index.html` `data-sap-ui-bindingSyntax="complex"` gesetzt
sein, sonst bleiben die betroffenen Spalten leer.)

| Element | Verhalten / Wirkung |
|---|---|
| Visual Filter (Säulen) | Betrag (CHF) nach Filiale als echtes UI5-Control (`sap.suite.ui.microchart.ColumnMicroChart`); pro Filiale eine vertikale Säule (Höhe ∝ Gesamtbetrag der Filiale) mit vollständig lesbarem Wert über der Säule („CHF 5'588"). Die Daten kommen aus einer serverseitigen `$apply`-Aggregation (`groupby((plant, storeName), aggregate(totalAmount with sum))`, per `$$aggregation`-Bindung). Klick auf eine Säule setzt den Filial-Filter der Tabelle (die aktive Säule wird mit Akzent-Rahmen markiert; erneuter Klick auf die aktive Säule hebt den Filter auf; der Visual Filter ist ein Einzel-Filial-Filter); „Alle anzeigen" setzt den Filial-Filter zurück. (Bis Fix-Runde 4 war das ein Balken-Chart nach Status, davor ein Donut; die Säulen nach Filiale sind die ausdrückliche Wahl der Benutzerin.) |
| Status-Anzeige | Der Status wird in der Liste (Spalte „Status") und im Detail-Kopf als `ObjectStatus` mit Icon und semantischer Farbe angezeigt: `Entwurf` = Dokument/grau, `Geprüft` = Checkliste/blau (Information), `Freigegeben` = Haken/grün (Success), `Bestellung angelegt` = Auftrag/grün (Success), `Fehler` = Error/rot. Die Filter-Logik arbeitet weiterhin mit den Status-Schlüsseln (`Entwurf`, `Geprueft`, …) |
| Filter „Lieferant" | Input mit Suchhilfe (SAP-artig): Tippen zeigt Vorschläge aus den Lieferanten der Daten, das Suchhilfe-Icon öffnet einen Dialog mit Suchfeld und allen Werten. Exakter Treffer filtert per EQ auf `supplierName`, Freitext per Contains; leeres Feld = kein Filter |
| Filter „Status" | Durchsuchbare ComboBox (Alle / Entwurf / Geprüft / Freigegeben / Bestellung angelegt / Fehler) |
| Filter „Filiale" | Input mit Suchhilfe wie „Lieferant": Vorschläge und Dialog zeigen Filialname + Werksnummer; die Auswahl filtert per EQ auf `plant`, Freitext per Contains auf dem Filialnamen; wird vom Visual Filter (Säulen-Chart) mitgeführt |
| Filter „Quelle" | Durchsuchbare ComboBox: Alle / PDF / Foto / E-Mail / Manuell / Beispiel. „Beispiel" = integrierte Beispiel-Angebote (`sourceFileName` beginnt mit `beispiel`); „PDF" = echte Uploads ohne die Beispiele |
| Suche | Textfeld, wirkt live als Contains-Filter auf Angebotsnummer **oder** Lieferant |
| Sortieren | Dropdown: „Erstellt am" (neueste zuerst) / „Betrag" (höchster zuerst) / „Status" |

| Button / Element | Aktiv wenn | Wirkung |
|---|---|---|
| Menü „PDF hochladen" → „Eigene PDF wählen…" | immer (Extraktion serverseitig nur für Erfasser) | Neuer Antrag + Extraktion aus der gewählten Datei |
| Menü „PDF hochladen" → Beispiele A–E | immer (Extraktion serverseitig nur für Erfasser) | Neuer Antrag + Extraktion des Beispiel-Szenarios |
| „Foto aufnehmen" | immer (Extraktion serverseitig nur für Erfasser) | Kamera/Dateiauswahl, Fotos werden zu einer PDF gemerged |
| „E-Mail-Eingang" | immer | Wechselt in die Postfach-View |
| Zeilen-Auswahl (Checkboxen, Mehrfachauswahl) | immer | Markiert Anträge für die Listen-Aktionen |
| „Als geprüft markieren" (Tabellen-Toolbar) | sobald mindestens eine Zeile ausgewählt ist | Ein Klick führt die Aktion sofort aus (kein Zwischendialog): Für jeden ausgewählten Antrag im Status `Entwurf` wird `markReviewed` mit dem aktuellen Demo-Benutzer aufgerufen (serverseitig nur Prüfer, Erfasser ≠ Prüfer, tiefe Positionen müssen bestätigt sein); andere Status werden übersprungen. Danach Ergebnisliste pro Antrag: Erfolg oder Ablehnungs-Meldung des Servers |
| „Freigeben" (Tabellen-Toolbar) | sobald mindestens eine Zeile ausgewählt ist | Wie „Als geprüft markieren" (ein Klick, Ergebnisliste danach), aber `release` für Anträge im Status `Geprüft` (serverseitig nur Freigeber, Prüfer ≠ Freigeber) |
| „Bestellung anlegen" (Tabellen-Toolbar) | sobald mindestens eine Zeile ausgewählt ist | Ein Klick legt die Bestellung sofort an (kein Zwischendialog): für jeden ausgewählten Antrag im Status `Freigegeben` (aktueller Demo-Benutzer wird `poCreatedBy`); andere Status werden übersprungen. Danach erscheint eine **Ergebnisliste** pro Antrag: Bestellnummer oder Blockier-Grund (nicht freigegeben / erste RETURN-E-Meldung). Liste wird aktualisiert. |
| Zeile anklicken (ausserhalb der Checkbox) | immer | Öffnet die Detail-View (kein eigener „Öffnen"-Button mehr in der Zeile) |

**Detail-View**

Die Detail-View nutzt dasselbe Karten-Layout wie die Liste: oben eine
Kopfkarte mit Angebotsnummer + Lieferant, dem Status als `ObjectStatus`
(Icon + Farbe wie in der Liste) und den Kennzahlen Betrag, Werk/Filiale,
Quelle, Angebotsdatum und PO-Nummer. Darunter liegen Original-Beleg und
extrahierte Kopfdaten als Karten nebeneinander, die Positionen-Tabelle
mit rechtsbündigen Zahlen-Spalten und einer Summenzeile (Gesamtbetrag der
Positionen), eine Aktions-Karte mit den drei Workflow-Buttons samt
Hinweistexten sowie die Ablauf-Historie als eigene Karte.

| Button | Aktiv wenn | Wirkung |
|---|---|---|
| „Bestätigen" (pro Position, Confidence < 0.80) | Rolle Prüfer | Bestätigt die Position (`confirmItem`); Hinweis-Tooltip erklärt die Rollenbindung |
| „Als geprüft markieren" | Rolle Prüfer **und** Status `Entwurf` (Hinweis sonst: „Nur Prüfer (USER02), nur im Status Entwurf") | Validierung + Status `Geprueft` |
| „Freigeben" | Rolle Freigeber **und** Status `Geprueft` (Hinweis sonst: „Nur Freigeber (USER03), nur im Status Geprüft") | Status `Freigegeben` |
| „Bestellung anlegen" | Status `Freigegeben` — **jeder** Benutzer (Hinweis sonst: „Ab Status Freigegeben verfügbar (jeder Benutzer)") | BAPI-Anlage; RETURN-Tabelle wird als MessageStrips angezeigt |

**Postfach-View (E-Mail-Eingang)**

| Button | Aktiv wenn | Wirkung |
|---|---|---|
| „Importieren" (pro Mail mit Angebot) | sichtbar, solange nicht importiert; serverseitig nur Rolle Erfasser | Neuer Antrag aus dem Anhang (Quelle `Email`), danach Wechsel in die Detail-View |

---

### Fix-Runde (Freestyle-UI): Detail-Navigation, Suchhilfe, Nummern-Spalten, NEU-Markierung, Donut-Legende

- **Detail-Ansicht lud nicht (Regression):** In der Detail-View stand die
  Summenzeile als nacktes `footer`-Element **innerhalb** der Positionen-Tabelle.
  `sap.m.Table` hat keine `footer`-Aggregation; der XML-Parser löste das Element
  als Control `sap.m.footer` auf → Modul `sap/m/footer.js` existiert nicht (404)
  → die gesamte Detail-View schlug beim Laden fehl, der Zeilen-Klick wirkte tot
  (Fehlerdialog u. a. auch in der Postfach-View sichtbar). **Fix:** Die
  Summen-Toolbar steht jetzt als eigenes `OverflowToolbar`-Element **unterhalb**
  der Tabelle in derselben Karte. Merksatz: In XML-Views nie Aggregations-Namen
  als freie Elemente verwenden, die es am Control nicht gibt.
- **Suchhilfe (Lieferant/Filiale) öffnete nicht:** Die SelectDialogs wurden
  vorher erst im `valueHelpRequest`-Handler lazy erzeugt und im selben Tick
  geöffnet – mit Items-Bindung auf das `vh`-Modell, dessen Daten zu dem
  Zeitpunkt oft noch nicht geladen waren (Befüllung nur asynchron über
  `updateFinished` der Tabelle). **Fix:** Dialoge werden in `onInit` angelegt,
  als Dependents registriert, bekommen das `vh`-Modell explizit gesetzt, und
  `_openValueHelp` lädt die Werteliste bei Bedarf erst nach und öffnet dann.
  Die Suchhilfe zeigt Lieferanten mit Kreditor-Nr. (z. B. „Kreditor 100001")
  und Filialen mit Werksnummer; beide Dialoge haben ein Suchfeld.
- **Neue Spalten Lieferantennr. / Filialnr.:** Die Liste zeigt jetzt die
  Lieferantennummer (`supplierId`) und die Filialnummer (`plant`) als eigene
  Spalten vor dem jeweiligen Namen. Die acht Lieferanten des
  (Mock-)Lieferantenstamms haben Kreditor-Nummern 100001–100008
  (`srv/mock-masterdata.js`); Seed-Anträge und neue Extraktionen führen die
  Nummer mit (Anreicherung in `doExtract` über `supplierIdFor`).
- **NEU-Markierung:** Anträge, die über einen Eingangskanal entstehen
  (PDF-Upload, Foto, Beispiel, E-Mail-Import), bekommen serverseitig
  `isNew = true` und zeigen in der Liste ein „NEU"-Badge neben dem
  Lieferanten. Beim Öffnen der Detailansicht ruft diese die Aktion
  `markSeen` auf und löscht die Markierung. Seed-Anträge haben kein `isNew`
  und zeigen kein Badge. Das Badge übersteht einen Listen-Refresh, weil es
  auf dem gespeicherten Feld basiert.
- **Donut-Legende abgeschnitten:** Die Legende des InteractiveDonutChart
  zeigte das lange Format („% · CHF 9'382.45 · 3 Belege") und wurde am
  rechten Kartenrand abgeschnitten; die Karte wirkte leer. **Fix:** Kurzes
  Legenden-Format „% · CHF 9'382" (ganze Franken, keine Beleg-Anzahl),
  feste grosszügige Chart-Breite (27 rem) und zentrierte, kompaktere Karte.
- **Korrektur zur Suchhilfe (Regression durch obigen Fix, danach behoben):**
  Der in `onInit` verlagerte Dialog-Aufbau rief `oDialog.bindItems(...)`
  auf – diese Methode existiert an `sap.m.SelectDialog` **nicht**: Dessen
  `items`-Aggregation ist eine Forwarding-Aggregation (forwardBinding auf
  die interne Liste), für die UI5 keine `bindItems()`-Convenience-Methode
  generiert. Der TypeError in `onInit` legte die komplette Listenansicht
  lahm (weisse Seite, Console: „Failed to load component for container …
  oDialog.bindItems is not a function"). **Fix:** Items werden jetzt per
  `bindAggregation("items", …)` gebunden (der Weg, den auch der
  XML-Parser für Fragmente intern nutzt), und die Dialog-Anlage in
  `onInit` ist per try/catch abgesichert, damit ein Suchhilfe-Fehler nie
  wieder die View mitreissen kann (erneuter Anlage-Versuch beim ersten
  Öffnen in `_openValueHelp`). Zusätzlich Tippfehler in der List-View
  behoben: `showSuggestions` → `showSuggestion` (Eigenschaft von
  `sap.m.Input`, Einzahl; die falsche Schreibweise erzeugte eine
  Assertion in der Console).

### Fix-Runde 2 (Service + Freestyle-UI): unsichtbare Uploads, NaN-Beträge, Detail-Politur, Original-Beleg mit Datei-Guard

Alle vier Punkte wurden per **Headless-Browser-Render** (echtes UI5
im Chromium) verifiziert, nicht nur per HTTP-Check:

- **Nach „Übernehmen" erschien kein neuer Antrag in der Liste**
  (Erfolgsmeldung ja, Zeile nein). Ursache: Das UI legt den Antrag per
  POST auf der draft-fähigen Entität an — er liegt als **Draft**
  (`IsActiveEntity=false`) in der Draft-Tabelle, die Listen-Query
  liefert aber nur aktive Instanzen, und nichts aktivierte den Draft.
  (Der E-Mail-Import war nicht betroffen: Er INSERTet programmatisch
  direkt in die aktive Tabelle.) **Fix:** `uploadAndExtract` aktiviert
  den Draft nach der Extraktion serverseitig (`srv.send('SAVE', …)`,
  die programmatische Draft-Aktivierung von CAP; Erkennungsmerkmal ist
  die `draftUUID` aus `findRequest`, weil die programmatische
  READ-Antwort `IsActiveEntity` nicht als Feld enthält). Verifiziert
  über den exakten API-Pfad des UI und im Render: Menü → Beispiel A →
  neue Zeile erscheint **ohne Reload**, mit NEU-Badge und Betrag.
- **„NaN" statt Beträgen** (Liste + Detail, alle Beträge ≥ 1'000).
  Die Datenlage war sauber (Seeds und Mock-Extraktion liefern echte
  Zahlen, OData liefert JSON-Zahlen). Ursache im UI: Ohne
  `targetType: 'any'` formatiert das OData-V4-Modell Decimal-Werte
  **vor** dem Custom-Formatter mit dem Property-Typ im Anzeige-Locale
  vor („1,312.00" en / „1.312,00" de) — `Number()` scheitert an der
  Gruppierung. **Fix:** Alle `fmtAmount`-/`fmtConfidence`-Bindings mit
  `targetType: 'any'` (Listen-Betrag, Detail-Kopf, Positions-Gesamt).
  Zusätzlich normalisiert `doExtract` alle Beträge/Mengen/Konfidenzen
  serverseitig auf echte Zahlen und rechnet eine fehlende
  Positionssumme aus Menge × Einzelpreis nach (Absicherung aller
  Eingangskanäle). Render-Beweis: kein „NaN" mehr in Liste und Detail,
  KPI-Basis bleibt CHF 10'527.
- **Detail-Positionen „nicht schön"**: Spaltenbreiten gesetzt
  (Materialtext flexibel, Menge 7rem, Einzelpreis 9rem, Gesamt 10rem,
  MwSt 6rem, alle numerischen Spalten rechtsbündig), Gesamt als fetter
  Rohwert-Text exakt über der Summenzeile. Confidence-Zelle neu:
  Prozentwert („93 %") mit Statusfarbe plus **genau ein**
  Zustands-Element — „Bestätigen"-Button nur bei Confidence < 0.80 und
  unbestätigt, sonst „Bestätigt"-Status. Die Button-Sichtbarkeit läuft
  über einen Parts+Formatter-Binding mit Rohwerten, weil die
  zusammengesetzte Expression Binding (`< 0.8 && !== true`) im echten
  Render falsch auswertete (Button trotz 0.93 sichtbar).
- **Original-Beleg (Task D) + Datei-Guard**: Eigene Uploads senden
  jetzt ihre Bytes (Base64) an `uploadAndExtract` mit. Der Server
  prüft vor der Extraktion einen **Sanity-Guard**: Whitelist
  PDF/JPG/PNG über die **Magic Bytes** (`%PDF-` / `FFD8FF` /
  `89504E47` — eine umbenannte Textdatei wird erkannt) und **max.
  10 MB**; bei Ablehnung kommt eine deutsche Fehlermeldung (400) und
  es bleibt **kein Antrag** zurück (der UI-Client prüft vorab, sodass
  gar kein Draft entsteht; serverseitig wird ein bereits angelegter
  Draft nach der Antwort per DB-Cleanup verworfen — ein verschachteltes
  `tx()` in der Request-Transaktion blockiert auf SQLite, per Test
  nachgemessen). Gültige Dateien landen als `SourceDocuments`-Datensatz
  (Bytes in der App-DB/SQLite, MIME aus der Signatur bestimmt) und sind
  in der Detailkarte „Original-Beleg" per Media-URL
  (`/odata/v4/scan-to-po/SourceDocuments(<ID>)/content`) wieder
  abrufbar. Beispiele verlinken weiterhin das hinterlegte Beispiel-PDF;
  Seed-/E-Mail-Anträge zeigen einen ehrlichen Hinweis, dass kein Beleg
  gespeichert ist. Grenzen (Demo-Scope): nur die **erste** Datei wird
  gespeichert (bei mehreren Fotos das erste), Ablage in der lokalen
  SQLite statt Object Store, Body-Limit des Servers auf 16 MB angehoben
  (`cds.server.body_parser.limit` in `package.json`), damit eine
  10-MB-Datei als Base64 den Guard überhaupt erreicht. **Wichtig:**
  Der Guard ist eine Typ-/Grössen-Sanity-Prüfung, **kein Virenscan** —
  produktiv gehört der SAP Malware Scanning Service vor die Ablage
  (siehe §7).

### Fix-Runde 3 (Freestyle-UI): Balken-Chart statt Donut

Der Visual Filter nutzt jetzt `sap.suite.ui.microchart.InteractiveBarChart`
(statt `InteractiveDonutChart`): Bei nur vier Status sind die Beträge
wichtiger als Anteile, Balkenlängen vergleichen sich besser, und der
Wert steht **vollständig** im Balken („CHF 3'735 · 35%") — die
Donut-Legende hatte die Beträge am Kartenrand auf ein „C" gekürzt.
Verhalten unverändert: Klick auf einen Balken filtert die Tabelle auf
diesen Status, erneuter Klick bzw. „Alle anzeigen" setzt den Filter
zurück; die semantische Statusfarbe bleibt (Farbmarker am Label).
Achtung API-Unterschied: Der `selectionChanged`-Event des BarChart
liefert `selectedBars` (Array) statt Segment + selected-Flag; die
Einzel-Auswahl wird im Handler erzwungen. Label-Spalte auf 20 %
verengt, damit die Balken die Kartenbreite nutzen. Per Headless-Render
verifiziert (Seed-Basis: Entwurf CHF 1'742 · 17%, Geprüft
CHF 1'121 · 11%, Freigegeben CHF 3'735 · 35%, Bestellung angelegt
CHF 3'929 · 37%, Total CHF 10'527; Klick auf „Freigegeben" → 2 Zeilen,
erneuter Klick → wieder 9).

### Fix-Runde 4 (Freestyle-UI): Säulen-Chart nach Filiale statt Status-Balken

Auf ausdrücklichen Wunsch der Benutzerin ersetzt ein vertikales
Säulen-Chart das Balken-Chart: Der Visual Filter zeigt jetzt den
**Betrag nach Filiale** als `sap.suite.ui.microchart.ColumnMicroChart`
(wieder nur Microchart-Bibliothek, kein `sap.chart`). Eine Säule pro
Filiale mit Daten, Höhe ∝ Gesamtbetrag der Filiale, der volle Betrag
steht als `displayValue` über jeder Säule („CHF 5'588") – nichts wird
abgeschnitten. Die Daten liefert eine **serverseitige
`$apply`-Aggregation** (`groupby((plant, storeName),
aggregate(totalAmount with sum))`), angefordert über die
`$$aggregation`-Bindung des OData-V4-Modells (UI5 1.120: das Aggregat
trägt denselben Namen wie die Eigenschaft, ein `as`-Alias wird nicht
unterstützt). Klick-Verhalten wie bisher, nur auf die Filiale
bezogen: Klick auf eine Säule schreibt den Filialnamen ins
Filiale-Input und filtert die Tabelle auf dieses Werk (die aktive
Säule trägt einen Akzent-Rahmen per CSS-Klasse, weil
`ColumnMicroChartData` keinen Selected-Zustand kennt – sein
`press`-Event liefert die geklickte Säule direkt); erneuter Klick auf
die aktive Säule oder „Alle anzeigen" hebt den Filter auf. Das
Status-Balken-Chart wurde vollständig entfernt (View, Controller,
CSS); die Status-Filter-ComboBox in der Filterleiste bleibt
unabhängig bedienbar. Per Headless-Render verifiziert (Seed-Basis:
1000 Zürich HB CHF 5'588, 3000 Bern Welle CHF 3'705, 4000 Luzern
CHF 1'234, Total CHF 10'527; Klick auf Säule 1000 → 4 Zeilen,
erneuter Klick → wieder 9).

### Fix-Runde 5: Kein Freitext-Benutzer mehr, echte Fehlermeldungen

Die Benutzerin hatte im Aktionsdialog den Freitext-Benutzer „luisa"
eingegeben; der Server lehnte die Aktion ab und die UI zeigte nur
einen nichtssagenden „Error"-Dialog. Zwei Änderungen:

1. **Unbekannte Benutzer sind nicht mehr eingebbar:** Der
   `userId`-Parameter der drei gebundenen Aktionen
   (`markReviewedBound`, `releaseBound`, `createPurchaseOrderBound`)
   hat jetzt eine **Werteliste mit festen Werten** auf der neuen
   Read-only-Entität `DemoUsers` (USER01–USER04): Fiori Elements
   rendert den Parameter im Aktionsdialog damit als Auswahlliste
   statt als Freitextfeld. (Ein Enum-Typ allein reicht nicht – CAP
   bildet ihn für Aktionsparameter als `Edm.String` ab und FE zeigt
   weiter ein Textfeld; geprüft per `$metadata` + Render.) In der
   Freestyle-App war der Benutzer schon immer eine `Select`-Box mit
   genau diesen vier Einträgen (Listen-, Detail- und Postfach-View).
2. **Fehlertexte werden nicht mehr verschluckt:** Alle
   Aktions-Fehler der Freestyle-Controller laufen jetzt über einen
   `fnErrorText`-Helfer, der die echte deutsche Server-Meldung aus
   `error.details[]` / `error.message` des OData-V4-Fehlers zieht –
   bei $batch-Fehlern trägt `e.message` nämlich oft nur das
   generische „Error", während die Regel-Meldung (Funktionstrennung,
   blockierte Prüfungen, unbekannter Benutzer) im Fehlerobjekt
   steckt. Ein generisches „Error" wird nie mehr allein angezeigt.

### Fix-Runde 6 (Freestyle-UI): Layout im Fiori-Elements-Stil (Wunsch der Benutzerin)

Die Freestyle-App spricht jetzt dieselbe Layout-Sprache wie die
Fiori-Elements-App – reines View-Layout, **keine** Verhaltensänderung
(alle Controls, IDs, Bindings und Handler unverändert, Controller und
Service unberührt):

- **Liste = List Report** (`sap.f.DynamicPage`): Titelbereich
  „Meine Anträge" mit der Demo-Benutzer-Auswahl, die Filterleiste im
  einklappbaren Seitenkopf, darunter die Visual-Filter-Karte und die
  Tabelle wie bisher.
- **Detail = Object Page** (`sap.uxap.ObjectPageLayout`): Kopf mit
  Angebotsnummer, Filiale, Status und den Kennzahlen (Betrag, Werk,
  Quelle, Angebotsdatum, PO-Nummer); Abschnitte über die Ankerleiste:
  **Antragsdaten** (mit Funktionstrennungs-Hinweis und Formular),
  **Positionen**, **Original-Beleg**, **Aktionen**, **Ablauf /
  Historie**. Die früheren Karten sind in die Abschnitte überführt.
- Dafür stehen `sap.uxap` und `sap.f` neu in den Libraries des
  Freestyle-Manifests.
- Per Headless-Render verifiziert: Liste und Detail rendern im neuen
  Layout; Beispiel-A-Import (NEU-Zeile), Detail-Navigation,
  Benutzerwechsel + Position bestätigen + „Als geprüft markieren"
  (Status wird Geprüft) und der Säulen-Filter inkl. „Alle anzeigen"
  funktionieren wie vorher.

### Fix-Runde 7 (Freestyle-UI): Visual-Filter-Chart nutzt die Kartenbreite

Die Benutzerin fand die Chart-Karte „hässlich": Die drei Säulen standen
als schmaler Block im linken Drittel der breiten Karte, der Rest war
Leerraum, und bei schiefer Datenlage (Filiale Zürich HB CHF 20'868
gegenüber Bern 3'705 / Luzern 1'234) schrumpften die kleinen Säulen zu
kaum sichtbaren Stummeln. Ursache: Das `ColumnMicroChart` begrenzt
seinen inneren Container (`.sapSuiteClMCVerticalAlignmentContainer`)
ab Werk auf max. 20 rem Breite und 5,875 rem Höhe. Korrektur nur in der
View-Schicht (`List.view.xml` + `css/style.css`, Verhalten, Daten und
Controller unverändert):

- Control-Höhe 10 rem → **14 rem** (Plot-Höhe ≈ 197 px), die
  Kartenhöhe schmiegt sich an den Inhalt (kein `min-height` mehr auf
  dem Karten-Body).
- Die Werks-Caps werden für dieses Chart per CSS aufgehoben
  (`max-width/max-height: none`), die Säulen verteilen sich per
  `justify-content: space-around` über die volle Kartenbreite,
  Säulenbreite max. 5 rem (Wert-Labels wie „CHF 20'868" bleiben ohne
  Ellipse lesbar), dazu eine Sichtbarkeits-Untergrenze der Innenbalken
  (0,25 rem), damit auch dominierte Filialen als kurze Säule erkennbar
  bleiben – Höhenverhältnisse und exakte Labels unverändert.
- Per Headless-Render in beiden Datenlagen verifiziert: Seed
  (5'588 / 3'705 / 1'234 → 197 / 131 / 43 px) und schief
  (20'868 / 3'705 / 1'234 → 197 / 35 / 12 px); Klick-Filter und
  „Alle anzeigen" funktionieren wie vorher (inkl. aktiver Säule).

### Fix-Runde 8 (Freestyle-UI): Design-Feinschliff Liste + Detail

Auf Wunsch der Benutzerin („ästhetisch hochwertiger, wie die
FE-App") ein bewusster Politur-Durchgang über die ganze
Freestyle-App – strikt in der Horizon-/Fiori-Formensprache und nur in
der View-Schicht (keine Verhaltens-, Binding-, ID- oder
Controller-Änderung):

- **Karten-Raster:** Die Liste steht jetzt in derselben Kartenform
  (`.alpCard`) wie der Visual Filter; einheitliche Abstände
  (Inhalts-Gap 1 rem, Filterleiste im selben Raster).
- **Tabellen-Spalten mit festen Breiten** (Lieferantennr. 8 rem,
  Filialnr. 7 rem, Filiale 14 rem, Betrag 11 rem rechtsbündig mit
  Kopfzeile, Status 12,5 rem, Quelle 8,5 rem, PO-Nummer 10,5 rem;
  Lieferant flexibel): keine umbrechenden Namen mehr, keine
  überbreiten Leerspalten; bequeme Zeilenhöhe, tabellarische Ziffern
  für Beträge.
- **Genau eine betonte Primäraktion pro View:** „Freigeben" bleibt
  Emphasized; „Bestellung anlegen" (Liste + Detail) ist jetzt neutral
  (Default statt Accept-Grün), „Bestätigen" in den Positionen neutral
  (statt Attention-Orange). Der kontextuelle Button „Änderungen
  speichern" der Inline-Editierung bleibt unverändert.
- **Detail-Kopf:** Der Betrag ist jetzt die führende Kennzahl
  (1,375 rem, fett), die übrigen Kopfwerte eine Stufe ruhiger;
  grösserer Kennzahlen-Abstand.
- **Formulare zweispaltig:** Antragsdaten und Ablauf/Historie nutzen
  `columnsL/XL = 2`; die Spaltentrennung läuft über kopflose
  `core:Title`-Elemente (implizite Container der SimpleForm).
  Achtung: `FormContainer`-Elemente direkt in der SimpleForm sind in
  UI5 1.120 **nicht** zulässig – die SimpleForm interpretiert sie als
  Formularfelder und die View lädt nicht (per Minimal-Test verifiziert).
- **Summenzeile der Positionen als Spalten-Spiegel:** Die frühere
  Toolbar (Summe per `ToolbarSpacer` am rechten Tabellenrand) ist
  durch eine HBox ersetzt, die die Spaltenbreiten der Tabelle
  nachbildet (Materialtext flexibel, dann 7/9/10/6/16 rem) – der
  Gesamtbetrag steht jetzt exakt unter der Gesamt-Spalte
  (per Render vermessen: rechte Kante 1192 px = Spaltenkante).
  Der Speichern-Button der Inline-Editierung ist unverändert in die
  Zeile übernommen.
- **Ruhige Sekundärtexte:** Aktions-Hinweise und der Beleg-Hinweis in
  kleinerer, gedämpfter Schrift (`.alpActionHint` / `.alpMutedText`).
- Per Headless-Render verifiziert (Liste, Detail, schiefe Chart-Lage)
  und mit der FE-App verglichen: gleiche Karten-, Typo- und
  Button-Sprache; Säulen-Filter und Detail-Navigation unverändert
  funktionsfähig.

### Inline-Editierung der Positionen (Freestyle-Detail)

Wunsch der Benutzerin: Werte direkt in der Zelle korrigieren statt
über ein Formular. Eine SmartTable gibt es dafür nicht – sie ist ein
OData-V2-Control, der Service spricht OData V4. Umsetzung mit dem
vorhandenen Stack in der Positionen-Tabelle der Freestyle-Detailseite:

- **Wo/was:** Nur im Status **Entwurf** rendern die Spalten **Menge**
  und **Einzelpreis** als Eingabefelder (der Materialtext war schon
  vorher ein Feld); alle anderen Status zeigen reinen Text. Geänderte
  Zeilen werden markiert (Highlight), ein Button **„Änderungen
  speichern"** in der Positionen-Kopfzeile erscheint nur bei offenen
  Änderungen. Bis zum Klick geht nichts an den Server (eigene
  Update-Gruppe `itemChanges` der Tabellen-Bindung).
- **Speicherweg = Aktion `correctItems`** (ungebunden, Parameter
  `requestID` + `corrections[]`), nicht Positions-PATCH: Das
  OData-V4-Modell von UI5 submittet keine Änderungen an
  Kind-Entitäten eines **aktiven** Draft-Wurzelknotens
  (`submitBatch` bleibt hängen bzw. „can only be modified via its
  root entity") – experimentell verifiziert. Die Aktion folgt damit
  demselben Muster wie alle anderen Mutationen der Freestyle-App.
- **Server bleibt Autorität:** Der Handler prüft Status (nur
  Entwurf), Positions-Zugehörigkeit und die **Verpackungseinheit
  (Regel 221)** mit exakt der Meldung des Fehlerkatalogs, berechnet
  Positions- und Kopfsummen neu und läuft in einer Transaktion –
  eine Ablehnung (HTTP 400 mit deutscher Meldung) rollt alles
  zurück; das UI zeigt die Server-Meldung im Dialog und setzt die
  Zellen auf den zuletzt gespeicherten Stand zurück.
- **Direkt-PATCH-Pfad zusätzlich repariert:** Für Kopf-Felder (und
  generische Positions-PATCHes, z. B. aus der FE-Draft-Welt) trägt
  der Service jetzt `@odata.draft.bypass` auf `PurchaseRequests`
  und `PurchaseRequestItems`; vorher lehnte CAP jeden Direkt-PATCH
  auf aktive Instanzen mit 501 ab. `before/after UPDATE`-Handler
  rechnen dabei Positionssumme und Kopfsumme serverseitig nach und
  prüfen ebenfalls die Verpackungseinheit.
- **Anzeige-Fix inklusive:** Die Mengen-/Preis-Felder sind keine
  nativen Number-Inputs mehr – diese zeigen gruppierte Werte ab
  1000 (z. B. `2,000.000`) leer an; Parsen/Formatieren übernimmt der
  Decimal-Typ der Bindung.
- **Verifikation:** Headless-Browser (CDP) + API-Checks: Entwurf →
  Felder editierbar, Speichern aktualisiert Summenzeile und
  Kopfbetrag (1'312 → 1'602 bei Menge 6→8); Freigegeben → nur Text;
  Menge 2100 bei Verpackungseinheit 500 → deutscher Fehlerdialog,
  Werte zurückgesetzt, DB unverändert.

---

## 3. Die fünf Beispiele

| # | Beispiel | Inhalt | Erwartetes Ergebnis |
|---|---|---|---|
| **A** | Standard-Angebot | Retail Bedarf AG, Filiale Zürich HB (Werk 1000), 8 Positionen: Einkaufswagen 10 × 189.00 (Conf 0.97), Regalelement 12 × 145.00 (0.88), POS-Terminal 2 × 1'150.00 (0.93), Preisschilder-Set 50 × 6.40 (**0.66**), Tragetaschen 500 × 0.85 (**0.74**), Einkaufskorb 40 × 12.50 (0.92), Warenschild-Halter 200 × 1.90 (0.84), Anlieferung 1 × 85.00 (**0.59**). Total **CHF 7'640.00**, 3 Positionen < 0.80. | Nach Bestätigung der 3 tiefen Positionen und der vollen Kette: **Bestellung wird angelegt**. Hinweis: Die RETURN-Tabelle enthält eine W-Meldung (POS-Terminal liegt 25 % über Vertragspreis, siehe Prüfung 220). |
| **B** | Angebot mit Problemen | Retail Bedarf AG, Werk 1000, Angebot in **EUR**, Total 5'813.45. Positionen: Einkaufswagen (sauber), Gartenmöbel-Set (nicht gelistet → E 219), „Dekoration nach Absprache" als Freitext ohne Materialnummer (→ E 217), POS-Terminal zu 1'150.00 (+25 % über Vertragspreis → W 220), Tragetaschen 537 Stück (keine 100er-Einheit → E 221). | Anlage scheitert mit 3 E + 2 W. Fehlerhafte Positionen löschen/korrigieren (z. B. Tragetaschen auf 500) und erneut anlegen → **Bestellung wird angelegt**. |
| **C** | Abgelaufen / Betrieb geschlossen | Retail Bedarf AG, **Werk 2000 Filiale Winterthur (geschlossen)**, Angebot ANG-2026-1250, gültig bis 15.12.2026 (abgelaufen), Total CHF 756.00. | Anlage scheitert mit E 213 (Betrieb geschlossen) + E 214 (Angebot abgelaufen). |
| **D** | Neueröffnung Filiale | Projektbestellung für die Filiale Zürich HB: Regalelemente, Einkaufswagen, POS-Terminals (zum Vertragspreis 920.00), Kühlregal-Theke 4'850.00, Warensicherung EAS 4'500.00. Total **CHF 24'500.00**. | Kette läuft sauber, Anlage scheitert an E 898 (Freigabe-Limit / Kompetenzordnung) und E 216 (Filial-Budget CHF 8'000). **Keine Bestellung.** |
| **E** | Lokaler Direktlieferant | Bäckerei Muster AG, 3 Lebensmittel-Positionen (Gipfeli, Zopf, Sandwich-Platten), Total **CHF 381.00**. Liefertermin Dienstag 05.01.2027; Sandwich-Platten fälschlich mit 8.1 % statt 2.6 % MwSt erfasst; eine Position < 0.80. | **Bestellung wird angelegt**, RETURN enthält S + W 224 (Liefertage) + W 225 (MwSt-Satz). Entspricht E-Mail MAIL-002. |

Zusätzlich liegen neun Seed-Anträge in allen Status in `db/data/`
(`scan2po-PurchaseRequests.csv` + `scan2po-PurchaseRequestItems.csv`,
21 Positionen). Sie werden beim Deploy in die SQLite-DB geladen und sind
sofort in der Liste spielbar (Workflow-Felder passend zum Status gefüllt;
die drei angelegten Bestellungen hätten die Prüfungen aus Abschnitt 5
bestanden):

| Angebot | Status | Filiale | Lieferant | Quelle | Total CHF | Bestellung |
|---|---|---|---|---|---|---|
| ANG-2026-1301 | Entwurf | Zürich HB (1000) | Retail Bedarf AG | PDF | 1'312.00 | – |
| ANG-2026-1310 | Entwurf | Bern Welle (3000) | Druckerei PrintPlus AG | Foto | 430.00 | – |
| ANG-2026-0913 | Geprueft | Zürich HB (1000) | Bäckerei Muster AG | E-Mail | 381.00 | – |
| ANG-2026-0777 | Geprueft | Luzern (4000) | Elektro Steiner AG | PDF | 740.00 | – |
| ANG-2026-0450 | Freigegeben | Zürich HB (1000) | Reinigung Sauber AG | PDF | 1'440.00 | – |
| ANG-2026-1305 | Freigegeben | Bern Welle (3000) | Retail Bedarf AG | E-Mail | 2'295.00 | – |
| ANG-2026-1290 | BestellungAngelegt | Zürich HB (1000) | Retail Bedarf AG | PDF | 2'455.00 | 4500000101 (durch USER04) |
| ANG-2026-0914 | BestellungAngelegt | Luzern (4000) | Bäckerei Muster AG | E-Mail | 494.00 | 4500000102 (durch USER01) |
| ANG-2026-1311 | BestellungAngelegt | Bern Welle (3000) | Druckerei PrintPlus AG | Foto | 980.00 | 4500000103 (durch USER03) |

---

## 4. Funktionstrennung (Segregation of Duties)

Die App läuft mit Mocked Auth; das UI bietet deshalb eine Auswahl von vier
Demo-Benutzern, deren ID als `userId` an jede Aktion übergeben und
**serverseitig** gegen die Rolle geprüft wird. Verstösse werden mit
`req.reject(403, …)` sofort abgebrochen (bewusst nicht `req.error`, das
Fehler nur sammeln würde).

| Benutzer | Name | Rolle | Darf |
|---|---|---|---|
| USER01 | Anna Erfasser | Erfasser | Antrag anlegen, Upload/Foto-Extraktion, E-Mail importieren |
| USER02 | Peter Prüfer | Prüfer | Positionen < 0.80 bestätigen (`confirmItem`), als geprüft markieren |
| USER03 | Laura Freigeber | Freigeber | Freigeben |
| USER04 | Karl Einkäufer | Einkäufer | Keine Exklusivrechte mehr — darf wie alle anderen ab `Freigegeben` die Bestellung anlegen |

Regeln (Vier-Augen-Prinzip):

1. **Erfasser ≠ Prüfer**: Wer den Antrag erfasst hat (`uploadedBy`), darf
   ihn nicht selbst prüfen.
2. **Prüfer ≠ Freigeber**: Wer geprüft hat (`reviewedBy`), darf nicht
   selbst freigeben.
3. **Bestellung anlegen ist ab der Freigabe offen**: Einzige Vorbedingung
   ist der Status `Freigegeben`. Die **Freigabe ist das kontrollierte
   Gate** der Kette — bis dahin gelten die Rollen- und Vier-Augen-Regeln
   strikt. Danach darf **jeder** autorisierte Benutzer die Bestellung
   anlegen (im Detail-Button wie in der Listen-Aktion); es gibt keine
   Einkäufer-Exklusivität mehr. Wer angelegt hat, steht in `poCreatedBy`
   und in der Historie.
4. Wer welchen Schritt wann ausgeführt hat, steht in den Workflow-Feldern
   (`uploadedBy/At`, `reviewedBy/At`, `releasedBy/At`, `poCreatedBy/At`)
   und wird im Detail unter „Ablauf / Historie" angezeigt. Buttons werden
   je nach Rolle und Status aktiviert/deaktiviert; Server-Fehler erscheinen
   als MessageBox.

**Technischer Hinweis (Draft-Fix):** `PurchaseRequests` ist
`@odata.draft.enabled`. Neu angelegte Sätze liegen bis zur Aktivierung in
der **Draft-Tabelle**, nicht in der aktiven Tabelle. Alle Custom Actions
nutzen deshalb den Helper `findRequest` in `srv/service.js`: erst in der
aktiven Entität suchen, dann auf die Drafts-Entität zurückfallen (inkl.
`DraftAdministrativeData_DraftUUID` für die Draft-Positionen) und Reads/
Updates gegen die Tabelle ausführen, in der der Satz tatsächlich liegt.
Ohne diesen Fallback sind frisch angelegte Anträge für die Aktionen
unsichtbar.

---

## 5. Ausnahmen / Fehlerszenarien (BAPI-RETURN-Katalog)

Datengetriebene Prüfungen in `srv/mock-po.js` (Funktion `runChecks`) mit
Mock-Stammdaten in `srv/mock-masterdata.js`: **4 Werke/Filialen** —
**1000** Filiale Zürich HB (offen, Restbudget CHF 8'000), **2000** Filiale
Winterthur (geschlossen), **3000** Filiale Bern Welle (offen, CHF 5'000),
**4000** Filiale Luzern (offen, CHF 3'000) —, **21 Materialien** in den
Kategorien Filialbedarf, IT/POS, Geräte, Dienstleistungen, Druck, Elektro,
Lebensmittel und Saison (je mit Listung pro Werk und Vertragspreis) sowie
**8 Lieferanten** mit eigenen Merkmalen (u. a. gesperrt, EUR-Währung,
eigener Mindestbestellwert CHF 500, Liefertage Mo/Mi/Fr, Reinigungs-,
Druck- und Elektro-Handwerkslieferant). Alle zutreffenden Zeilen werden
gesammelt; jede E-Zeile verhindert die Anlage.

| Nr. | Typ | Auslöser | Meldung (Kurzform) |
|---|---|---|---|
| 212 | E | Lieferant im Stammsatz gesperrt (Merkmal `blocked`, Demo-Lieferant „Alte Handels GmbH (gesperrt)"; Fallback-Heuristik: Name enthält „gesperrt") | Lieferant ist gesperrt – Bestellung kann nicht angelegt werden |
| 213 | E | Werk/Filiale geschlossen (Werk 2000) | Betrieb … ist geschlossen — keine Bestellung möglich |
| 214 | E | `quoteValidTo` („Gültig bis") liegt in der Vergangenheit | Angebot abgelaufen — neues Angebot anfordern |
| 215 | E | Gesamtbetrag < CHF 150 (Mindestbestellwert) | Mindestbestellwert des Lieferanten nicht erreicht |
| 216 | E | Gesamtbetrag > Restbudget der Filiale (CHF 8'000) | Budget der Filiale überschritten |
| 217 | E | Position ohne Materialnummer (Freitext) | Position ohne Materialnummer — Materialstamm prüfen |
| 218 | E | Materialnummer nicht in den Mock-Stammdaten | Material nicht im Materialstamm gefunden |
| 219 | E | Material für das Werk nicht gelistet (z. B. Gartenmöbel-Set 100008) | Material für Filiale … nicht gelistet |
| 220 | W | Angebotspreis > 10 % über Vertragspreis (POS-Terminal: 1'150.00 vs. 920.00 = +25 %) | Preisabweichung … % über Vertragspreis |
| 221 | E | Menge nicht durch Verpackungseinheit teilbar (Tragetaschen 100005: nur 100er-Einheiten) | Nur in Verpackungseinheiten zu 100 bestellbar |
| 222 | E | Saisonal gelistetes Material ausserhalb 01.11.–31.12. (Weihnachtsbaum 100007, Prüfung gegen den Liefertermin) | Nur saisonal gelistet (01.11.–31.12.) |
| 223 | W | Angebotswährung ≠ CHF (z. B. EUR in Beispiel B) | Angebot in EUR — Bestellung erfolgt in CHF, Kurs prüfen |
| 224 | W | Lieferant Bäckerei und Liefertermin nicht Mo/Mi/Fr | Lieferant liefert nur Mo/Mi/Fr — Liefertermin prüfen |
| 225 | W | Lebensmittel-Position mit MwSt ≠ 2.6 % | MwSt-Satz prüfen: Lebensmittel 2.6 % erwartet |
| 898 | E | Gesamtbetrag > CHF 10'000 (Freigabe-Limit) | Überschreitet das Freigabe-Limit — Freigabe durch Leiter Einkauf erforderlich (Kompetenzordnung) |

Erfolgsmeldung: S / 06 / 311 „Normalbestellung unter der Nummer …
angelegt" (echte Standardmeldung von BAPI_PO_CREATE1, Nummer in
MESSAGE_V1). Idempotenz: S / BAPI / 002. Alle RETURN-Zeilen tragen die
volle BAPIRET2-Form inkl. PARAMETER (`POHEADER`/`POITEM`) und ROW
(0 = Kopfprüfung, sonst Positionsnummer 10/20/…) — Feldliste und
Persistenz siehe „Vervollständigte BAPI-Daten" in Abschnitt 2.

---

## 6. Realitätsbezug Retail

Der Ablauf **Angebot → Prüfung → Freigabe → Bestellung** ist im
Detailhandel real — für den **indirekten Einkauf und Projektbedarf**
(Tail Spend):

- **Neueröffnungen und Umbauten** von Filialen (Ladenbau, Kühlung,
  POS/IT, Sicherheit) werden projektweise per Angebot beschafft.
- **Lokale Direktlieferanten** (Bäckerei, Metzgerei, Blumen, regionale
  Produkte) liefern direkt an die Filiale und offerieren per PDF/Papier.
- **Dienstleistungen** (Reinigung, Reparaturen, Winterdienst, Wartung)
  laufen über Angebote mit Genehmigungskette.
- **Saison- und Aktionskäufe** sind zeitkritisch und oft nicht
  katalogisiert.

Die **Warennachbestellung** (Handelsware) funktioniert dagegen anders:
Sie läuft automatisiert über Prognose und Auto-Disposition aus dem
Verteilzentrum — ohne Angebot und ohne manuelle Genehmigung. Dieses
Szenario bildet die App bewusst **nicht** ab; sie modelliert die
indirekte, projektbezogene Seite des Einkaufs, in der Papier- und
PDF-Angebote kleiner Lieferanten ohne Systemanbindung („Long Tail")
in einen strukturierten SAP-Prozess überführt werden.

---

## 7. Produktiv-Architektur (Zielbild)

So würde dieselbe Lösung produktiv auf der SAP BTP betrieben — die
Ablauflogik bleibt gleich, die Mocks werden durch echte Services ersetzt:

- **Einstieg**: Tile in **SAP Mobile Start / SAP Build Work Zone**;
  Filialpersonal erfasst Angebote mobil (Foto), der Einkauf arbeitet am
  Desktop. Anmeldung per **SAP Cloud Identity Services (IAS)** mit
  echten Identitäten und Rollen statt Demo-Benutzern.
- **E-Mail-Eingang**: **SAP Integration Suite** überwacht das
  Einkaufs-Postfach (Mail-Adapter / Microsoft Graph), trennt Anhänge ab,
  dedupliziert über die Message-ID und übergibt sie an die Pipeline.
- **Extraktion**: **SAP Document Extraction** (echte KI) ersetzt
  `mock-dox.js`; lieferantenspezifische Templates verbessern die
  Erkennungsrate, tiefe Konfidenzen steuern weiterhin die manuelle
  Prüfung.
- **Prüfungen gegen S/4 in Echtzeit** über freigegebene APIs statt
  Mock-Stammdaten: Lieferantenstatus (Business Partner, inkl. Sperren),
  Materialstamm und **Listung**, Vertragspreise aus Rahmenverträgen,
  Budget aus dem Controlling.
- **Bestellanlage**: Aufruf der **API_PURCHASEORDER_PROCESS_SRV**
  (OData-API über `BAPI_PO_CREATE1`) im S/4-System — echte Bestellnummer,
  danach Wareneingang, Rechnungsprüfung und Zahlung im Kernsystem.
- **Genehmigung**: Freigabeworkflow in **SAP Build Process Automation**,
  Aufgaben im **SAP Task Center**; die Wertgrenzen der Kompetenzordnung
  bestimmen den Genehmiger automatisch, das Vier-Augen-Prinzip wird über
  die IAS-Identitäten erzwungen.
- **Ereignisse & Betrieb**: **SAP Event Mesh** publiziert Ereignisse
  (Bestellung angelegt, Anlage fehlgeschlagen, Limit überschritten),
  **Alert Notification** und ein Ausnahme-Cockpit stellen sicher, dass
  Fehler nicht liegen bleiben.
- **Dokumente & Audit**: Originalbelege liegen im **SAP Document
  Management Service** und sind mit dem Antrag verknüpft; **vor der
  Ablage scannt der SAP Malware Scanning Service jeden Upload**
  (die lokale Demo prüft nur Dateityp per Magic Bytes und Grösse —
  das ersetzt keinen Virenscan); das
  Workflow-Protokoll (wer, was, wann) dient als revisionsfähiges
  Audit-Log.

---

## 8. Projektstruktur (Auszug)

| Datei | Inhalt |
|---|---|
| `db/schema.cds` | Datenmodell: `PurchaseRequests`, `PurchaseRequestItems`, `SourceDocuments` (Original-Belege), `EmailInbox` (nicht persistent) |
| `srv/service.cds` | Service-Definition mit Aktionen (`uploadAndExtract`, `confirmItem`, `markReviewed`, `release`, `createPurchaseOrder`, `importEmail`) |
| `srv/service.js` | Aktions-Logik, Rollenprüfung, `findRequest` (Draft-Fallback) |
| `srv/mock-dox.js` | Mock der Dokumenten-Extraktion (5 Beispiel-Varianten) |
| `srv/mock-po.js` | BAPI-Simulation inkl. RETURN-Ausnahmen-Katalog |
| `srv/mock-masterdata.js` | Mock-Stammdaten: 4 Filialen/Budgets, 21 Materialien (Listung, Vertragspreise, Verpackungseinheiten, Saison), 8 Lieferanten mit Merkmalen, Limiten |
| `srv/mock-mail.js` | Mock-Postfach (3 Fixture-Mails, Import-Status) |
| `app/review/webapp/` | SAPUI5-App (Listen-, Detail- und Postfach-View) |
| `app/review/webapp/sample/beispielrechnung.pdf` | Beispiel-Angebot A als PDF |
| `app/fiori-elements/` | Fiori-Elements-App (List Report + Object Page, rein annotierungsgetrieben) |
| `examples/po-payload-example.json` | Beispiel einer PO-Payload |

Alle Daten sind fiktive Beispieldaten („(Beispiel)"), keine echten
Firmen- oder Personendaten.

---

## 9. Fiori-Elements-Version

Zusätzlich zur handgebauten Freestyle-App gibt es eine **generierte
Fiori-Elements-App** auf demselben Backend — List Report + Object Page,
vollständig aus den Annotationen in `app/fiori-elements/annotations.cds`
gerendert (kein eigener View-/Controller-Code).

### Öffnen (lokal)

Nach `npx cds deploy --to sqlite:db.sqlite` und `npm start`:

**http://localhost:4004/fiori-elements/webapp/index.html**

(Freestyle-App unverändert: http://localhost:4004/review/webapp/index.html)

Hinweis zum Modell: `cds serve` lädt nur `*.cds`, die direkt in `db/`,
`srv/` oder `app/` liegen. Damit die Annotationen der FE-App ins
servierte Modell (und ins `$metadata`) gelangen, zieht `srv/index.cds`
sie per `using` hinzu.

### Enthalten

- **List Report** mit den Spalten Lieferantennr.
  (Kreditor-Nr., Feld `supplierId`), Lieferant, Angebotsnummer, Filialnr.
  (Werk, Feld `plant`), Filiale, Betrag (mit Währung), Status (mit Kritikalität: Entwurf neutral,
  Geprüft Information, Freigegeben/„Bestellung angelegt" Erfolg),
  Quelle und PO-Nummer; Filter für Lieferant, Status, Filiale und
  Quelle; Suchhilfen für Lieferant und Filiale (aus den
  Distinct-Werten des Services, Entitäten `Suppliers` / `Plants`).
- ~~**Analytical-Donut** per `@UI.Chart`~~ **entfernt:** Die FE-Makros
  laden für ein Chart die Bibliothek `sap.chart`; das öffentliche
  UI5-CDN (ui5.sap.com) liefert sie für 1.120.0 nicht aus
  (`sap/chart/library-preload.json` → 404, ModuleError in
  `sap/fe/macros` loadChart, App blieb weiss). Die FE-App ist daher
  ein reiner List Report + Object Page; das Balken-Chart bleibt der
  Freestyle-App vorbehalten (dort `sap.suite.ui.microchart`, vom CDN
  verfügbar). Die serverseitige `$apply`-Aggregation funktioniert
  weiterhin (per Query verifiziert) – es fehlt nur die Chart-Lib.
- **Object Page** mit Kopf-Feldgruppe (Betrag, Filiale, Quelle,
  Angebotsdatum, PO-Nummer, Status) und Positionen als Tabelle.
- **Abschnitt „Bestellung (BAPI_PO_CREATE1)"** auf der Object Page,
  sobald eine Bestellung angelegt ist: Kopfdaten der persistierten
  Bestellung (u. a. Zahlungsbedingung als Code), Positionen inkl.
  Steuerkennzeichen und Lieferdatum sowie die RETURN-Tabelle
  (BAPIRET2) — Details in Abschnitt 2, „Vervollständigte BAPI-Daten".
- **Die drei Workflow-Aktionen** als Buttons in Liste und Object Page:
  „Als geprüft markieren", „Freigeben", „Bestellung anlegen".

### Default-Werte bei der manuellen Anlage (FE „New Object")

Die Anlage-Seite der FE-App startet mit fast leeren Feldern. Damit
ein Antrag per „Create" ohne Tippen angelegt werden kann, füllt der
Server **leere** Felder beim Anlegen (Events `NEW`/`CREATE`, zur
Sicherheit nochmals bei der Aktivierung `SAVE` in `srv/service.js`).
Benutzereingaben gewinnen immer; es wird keine Prüfung abgeschwächt:

| Feld | Default bei leerem Feld |
|---|---|
| Angebotsnummer | Nächste freie Nummer `ANG-<Jahr>-<NNNN>` (Maximum über aktive Anträge **und** Drafts + 1, z. B. `ANG-2026-1312`) |
| Angebotsdatum | Heute |
| Filiale (Werk) | `1000`; der Filialname (`storeName`) wird aus dem Werk ergänzt |
| Quelle | `Manuell` (neuer Enum-Wert neben PDF / Photo / Email; die Freestyle-Liste zeigt ihn als „Manuell" und bietet ihn im Quelle-Filter an) |
| Status | `Entwurf` |
| Währung | `CHF` |
| Lieferant | Bleibt leer – die Anlage gelingt auch ohne (kein Pflichtfeld, Liste und Detail kommen damit zurecht) |

### Aktionen und Benutzerkontext

Fiori Elements braucht **gebundene** Aktionen; der Service stellt dafür
die Wrapper `markReviewedBound`, `releaseBound` und
`createPurchaseOrderBound` auf der Entität bereit. Sie rufen exakt
dieselbe Logik wie die ungebundenen Aktionen der Freestyle-App
(eine gemeinsame Implementierung pro Schritt in `srv/service.js`) —
Rollenprüfung und **Funktionstrennung greifen unverändert**.

Da es in dieser Demo keinen echten Login gibt, wird der handelnde
Demo-Benutzer als **Aktionsparameter `userId`** übergeben: Fiori
Elements zeigt dafür beim Auslösen der Aktion automatisch einen
Eingabedialog. Gültige Werte: `USER01` (Anna, Erfasser), `USER02`
(Peter, Prüfer), `USER03` (Laura, Freigeber), `USER04` (Karl,
Einkäufer). Beispiel: Antrag als `USER01` „als geprüft markieren" wird
vom Server mit der Funktionstrennungs-Meldung abgelehnt; mit `USER02`
(nach dem Bestätigen unsicherer Positionen) funktioniert es.

### Rückmeldungen der Workflow-Aktionen (sichtbare Meldungen)

Jeder Klick auf eine der drei Workflow-Aktionen zeigt in der FE-App
eine Meldung – Erfolg wie Fehler:

- **Erfolg:** Die gebundenen Aktionen melden per `req.info(...)`
  (CAP `sap-messages`) einen vollständigen Satz, den Fiori Elements
  als Informations-Dialog zeigt: „Antrag wurde als geprüft markiert.",
  „Antrag wurde freigegeben." bzw. „Bestellung **4500000123** wurde
  angelegt." (Nummer aus dem echten Aktionsergebnis, nicht hartcodiert).
- **Fehler:** Regelverletzungen (Funktionstrennung, blockierte
  Prüfungen) kommen als Server-Fehler mit dem deutschen Meldungstext
  zurück und erscheinen im Fehlerdialog – nie mehr ein nacktes
  „Error". Auch der blockierte PO-Fall (RETURN-Tabelle mit
  E-Meldungen, `poNumber = null`) wird im gebundenen Wrapper zu einem
  echten Fehler mit der ersten Blockier-Meldung; die Freestyle-App
  nutzt weiter die ungebundene Aktion mit der weichen RETURN-Antwort.
- Die Standard-Rückmeldungen von Create/Delete (Draft-Framework)
  bleiben unverändert.

### Bewusst weggelassen (nur in der Freestyle-App)

- Demo-Benutzer-Umschalter in der Kopfzeile
- Beispiel-Auswahl (A–E) und Upload-Dialog
- Mock-E-Mail-Postfach

Der Upload-/Import-Einstieg bleibt der Freestyle-App vorbehalten; die
FE-App zeigt alle Anträge (inkl. der dort erstellten, mit
NEU-Markierung in der Freestyle-Liste) und führt den Prüf- und
Freigabe-Workflow aus.

### Weissseiten-Fix (per Headless-Browser-Render verifiziert)

Die FE-App blieb im Browser weiss, obwohl alle HTTP-/Modul-Checks
grün waren. Per echtem Render (Headless-Chromium) als dreifache
Ursache nachgewiesen und behoben:

1. **Höhe 0 (die eigentliche Weissseite):** Der handgebauten
   `index.html` fehlte das Standard-Full-Height-CSS der generierten
   FE-Apps. Die Component-UIArea und die DynamicPage kollabierten auf
   Höhe 0 – die App war vollständig im DOM aufgebaut, aber unsichtbar.
   Fix: `html, body, body > div, #container, #container-uiarea { height: 100%; }`
   im `<style>` der `index.html`.
2. **Kein Initial-Load / „NewPage"-Warnung:** Im Manifest muss
   `initialLoad: true` direkt in den `settings` des List-Report-Targets
   stehen (nicht in den `tableSettings`), und die Navigation braucht
   den Entity-Set-Schlüssel:
   `"navigation": { "PurchaseRequests": { "detail": { "route": "PurchaseRequestsObjectPage" } } }`
   (so wie im offiziellen CAP-FE-Template). Vorher zeigte die Liste
   nur „To start, set the relevant filters and choose Go" und warf die
   Warnung „creation mode 'NewPage' … navigation configuration missing".
3. **`Component-preload.js` 404:** Die einzige harte Console-Fehlermeldung
   (404 + MIME-Refusal, CAP-Fallback liefert HTML). Behoben durch ein
   echtes, mit dem UI5-Tooling (`ui5 build preload`) generiertes
   `Component-preload.js` im Webapp-Ordner (enthält Component + Manifest;
   bei Manifest-Änderungen neu generieren!).

Nach dem Fix rendert die Liste per Headless-Render sofort alle
9 Anträge (Screenshot + DOM verifiziert); die Freestyle-App rendert
unverändert. Verbleibende Console-Einträge sind Standalone-Rauschen
(LREP-Flex-404 „Application startup continues", P13n-Deprecation,
`storeInnerAppStateAsync` ohne ushell) und blockieren nichts.

## 10. BTP-Deployment (Packaging vorbereitet, noch kein Account)

Stand: Das Deployment-Packaging ist fertig vorbereitet und lokal validiert,
es existiert aber noch **kein BTP-Account** – es wurde nichts deployed.
Ziel: Am Account-Tag (SAP-Free-Tier-Rückmeldung steht aus) ist das
Deployment ein geführter Durchlauf statt eines neuen Projekts.

### Was jetzt vorbereitet ist

| Baustein | Datei(en) | Inhalt |
|---|---|---|
| MTA-Descriptor | `mta.yaml` | Module: CAP-Service (`gen/srv`), HANA-Deployer (`gen/db`), AppRouter, beide Frontends als HTML5-Apps + Content-Modul. Ressourcen: HANA (`hana`, Plan `hdi-shared`), XSUAA (`application`), HTML5 Application Repository (`app-host` + `app-runtime`), Destination (`lite`, ohne Inhalte) |
| Profil-Umschaltung | `package.json` (`cds.requires`) | Default/lokal: SQLite + Demo-Auth wie bisher. Profil `production`: DB `kind: "hana"` (Treiber `@cap-js/hana`) + Auth `kind: "xsuaa"` (`@sap/xssec`). Kein Code-Fork – nur Konfiguration |
| XSUAA-Rollenmodell | `xs-security.json` | Scopes + Role Templates für die vier Geschäftsrollen **Erfasser, Pruefer, Freigeber, Einkaeufer** (1:1 zu den Demo-Rollen USER01–USER04) |
| AppRouter | `approuter/` (`xs-app.json`, `@sap/approuter`) | Einziger Einstiegspunkt. Routen: `/review/**` → Freestyle-App, `/fiori-elements/**` → FE-App (beide aus dem HTML5-Repo, Runtime-Service), `/odata/v4/scan-to-po/**` → CAP-Service (Destination `scan-to-po-srv` aus der `srv-api`-Provides, `forwardAuthToken: true`, CSRF-Schutz an). `authenticationMethod: "route"` (XSUAA) |
| UI-ZIP-Helfer | `tools/make-app-zip.js` | Dependency-freier ZIP-Writer; der MTA-Build zippt damit beide `webapp`-Ordner unter den App-Namen (`scan2po.review.zip`, `scan2po.fiorielements.zip`, manifest.json an der ZIP-Wurzel) |

### Identität: Demo lokal, JWT in Produktion (ehrlicher Zwischenstand)

- **Lokal ändert sich nichts**: Der Demo-Flow (`userId`-Parameter +
  `DEMO_USERS`, Mocked Auth) läuft exakt wie bisher – per Smoke-Test
  vorher/nachher verifiziert (9 Anträge, CHF 10'527, Workflow-Aktion und
  Vier-Augen-Ablehnung identisch).
- **Im production-Profil** liest der Service den Akteur aus dem JWT:
  `srv/service.js` enthält dafür `resolveActor`/`actorFromJwt` – strikt
  additiv und nur aktiv, wenn das Profil `production` läuft. ID =
  `req.user.id`, Rolle = erste der vier Geschäftsrollen, die der Benutzer
  per Role Collection hat (`req.user.is(...)`). Die Vier-Augen-Vergleiche
  laufen dann über die echte Benutzer-ID; der `userId`-Parameter ist in
  Produktion wirkungslos.
- **Bewusst nicht vorgetäuscht**: Die Zuordnung realer Benutzer zu Role
  Collections passiert im BTP-Cockpit und kann erst mit echtem Account
  angelegt und End-to-End verifiziert werden (Login → Token → Rolle →
  Vier-Augen mit zwei echten Benutzern). CDS-seitige `@requires`-Restriktionen
  wurden absichtlich nicht ergänzt – die Rollenlogik bleibt in den
  Action-Handlern wie lokal.

### Deploy-Sequenz am Account-Tag (exakt)

Voraussetzungen: Subaccount + laufende **SAP-HANA-Cloud-Instanz** (muss
vorher im HANA-Cloud-Cockpit angelegt/gestartet sein – das MTA legt nur
den HDI-Container an), Entitlements für `hana/hdi-shared`,
`xsuaa/application`, `html5-apps-repo` (`app-host`, `app-runtime`),
`destination/lite`; `cf`-CLI eingeloggt (`cf login`, API-Endpoint der
Region, Org + Space gewählt).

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

### Was account-abhängig bleibt (nicht Teil dieses Packagings)

1. **HANA-Cloud-Instanz** provisionieren/starten und dem Subaccount
   zuordnen (das MTA referenziert nur den `hdi-shared`-Container).
2. **Role Collections** im BTP-Cockpit anlegen (je eine pro Geschäftsrolle
   mit dem gleichnamigen Role Template aus `xs-security.json`) und den
   echten Benutzern zuweisen; danach die Vier-Augen-Kette mit zwei echten
   Logins verifizieren (siehe oben).
3. **DOX**: Document-Information-Extraction-Service abonnieren + Service
   Key erstellen, dann `srv/mock-dox.js` durch den echten REST-Aufruf
   ersetzen (Schnittstelle/Ergebnis-Shape bleiben gleich). Bis dahin
   bleibt die Extraktion auch auf BTP der Mock.
4. **Destination Richtung S/4**: Destination-Service-Instanz wird per MTA
   angelegt, aber ohne Inhalte. Eine Destination (z. B. `S4_PO_API` über
   Cloud Connector) entsteht erst, wenn ein echtes S/4-System erreichbar
   ist – **bis dahin bleibt die Bestellanlage der BAPI-Mock**, auch nach
   einem BTP-Deployment.
5. **Event Mesh / Integration Suite** sind weiterhin nur Zielbild (§7),
   nicht Bestandteil dieses MTAs.

### Validierungsstand dieses Packagings (hier ausgeführt)

- JSON/YAML-Syntax aller neuen Dateien geprüft (package.json,
  xs-security.json, approuter/package.json, approuter/xs-app.json,
  mta.yaml); `node --check srv/service.js` ok.
- Lokaler Smoke-Test (Default-Profil, frischer Seed) **vor und nach** der
  Service-Änderung: 9 Anträge, Summe CHF 10'527,
  `createPurchaseOrder` (USER04) erfolgreich, Vier-Augen-Ablehnung
  (`markReviewed` durch den Erfasser) mit identischem Meldungstext.
  Beide UIs + `$metadata` per HTTP 200.
- `CDS_ENV=production npx cds build` läuft durch und erzeugt `gen/srv`
  und `gen/db` (HDB-Tabellen/Views).
- `mbt build` (Cloud MTA Build Tool 1.2.75) läuft durch; das erzeugte
  MTAR wurde geöffnet und inspiziert: AppRouter-, DB-Deployer- und
  Service-ZIPs vorhanden, und das Content-Modul enthält jetzt beide
  App-ZIPs (`scan2po.review.zip` mit 12 Dateien, `scan2po.fiorielements.zip`
  mit 4 Dateien, jeweils manifest.json an der Wurzel, ZIP-Integrität ok).
  (Erster Build-Anlauf hatte hier ein leeres Content-ZIP – behoben durch
  die Custom-Builder-ZIPs oben.)
- **Nicht** verifiziert (braucht den Account): `cf deploy` selbst,
  XSUAA-Login/Token-Fluss und das HDI-Deployment gegen eine echte
  HANA-Cloud-Instanz.

## 11. Fix-Runde 9 (2026-12-29): „Not Found"-Dialog auf der Detailseite ohne Bestellung

**Symptom:** Freestyle-Detailseite eines freigegebenen Antrags ohne
Bestellung (Seed-Antrag `b0000000-0000-4000-8000-000000000005`,
Angebotsdatum 18.12.2026) öffnete den generischen Error-Dialog des
OData-V4-Modells mit dem Text „Not Found".

**Root Cause:** Die Bindings des Bestell-Abschnitts
(`SimpleForm binding="{purchaseOrder}"`, Tabellen
`{purchaseOrder/items}` und `{purchaseOrder/returnLines}`) feuerten ihre
Requests auch dann ab, wenn der Abschnitt per `visible`-Binding
ausgeblendet war und noch keine Bestellung existiert. Der Server
antwortet auf `GET PurchaseRequests(...)/purchaseOrder/items` in diesem
Fall OData-konform mit **404** (per curl verifiziert: Navigation selbst
→ 204, `$expand=purchaseOrder` → 200, `/purchaseOrder/items` → 404) –
und das V4-Modell macht daraus den Dialog. Fiori Elements war nicht
betroffen (lädt per `$expand` und blendet das Facet per `poFacetHidden`
aus).

**Fix** (`app/review/webapp/controller/Detail.controller.js`,
`app/review/webapp/view/Detail.view.xml`):
- SimpleForm erhielt die ID `poForm`.
- Die drei purchaseOrder-Bindings starten **suspendiert** (onInit) und
  werden erst per `_syncPoBindings()` freigegeben, wenn zum Antrag eine
  Bestellung existiert (`poNumber` gesetzt). Bei jedem Routenwechsel
  (`_onPatternMatched`) wird vor dem `bindElement` erneut suspendiert,
  das Change-Event der Element-Bindung synchronisiert danach.
- Dabei gefunden und mit behoben: fehlendes `thisArg` im `forEach` von
  `_poBindings()` – der Callback nutzte `this.byId` mit falschem `this`
  und hätte in `onInit` einen TypeError ausgelöst.

**Verifikation** (Headless-Chrome/CDP gegen lokalen Server, UI5
1.120.54 über lokalen CDN-Mirror, da der Sandbox-Egress ui5.sap.com für
Chrome nicht direkt durchlässt):
- Antrag …005 (Freigegeben, ohne PO): Seite rendert vollständig,
  **kein Dialog, null purchaseOrder-Requests**.
- Antrag …007 (mit PO): Bestell-Abschnitt zeigt 4500000101 inkl.
  Kopfdaten (NB/1000/ZB32 …), 3 Positionen und RETURN-Zeile
  „S / 06 / 311 – Normalbestellung unter der Nummer 4500000101
  angelegt" – Resume-Logik greift.
- Navigation 007 → 005 in derselben Session: kein Dialog, keine
  purchaseOrder-Requests, Abschnitt korrekt ausgeblendet.
- Verbleibende 404er sind vorbekannt und unkritisch:
  `Component-preload.js` (normale UI5-Fallback-Sondierung) und die
  `SourceDocuments(...)`-Sondierung der Original-Beleg-Karte (wird im
  Code abgefangen, kein Dialog).

Commit: `418e1c15` auf `main` (privates Repo), Blob-SHAs gegen lokale
Dateien verifiziert.

## 12. Versuch: SmartTable-Seite gegen OData V2 (2026-12-29)

**Ziel:** Unabhängige Versuchsseite, um SmartTable (Grid Table) an diesem
Projekt auszuprobieren – ohne die beiden bestehenden Frontends
(Freestyle / Fiori Elements) anzufassen. Entscheidung über eine
mögliche Vollmigration erst nach diesem Versuch.

**Umsetzung:**
- **V2-Adapter:** `@cap-js-community/odata-v2-adapter` (v1.16.4) als
  cds-Plugin installiert – keine weitere Konfiguration nötig, keine
  Änderung an `srv/`. Derselbe Service ist damit zusätzlich unter
  **`/odata/v2/scan-to-po`** erreichbar (V4 bleibt
  `/odata/v4/scan-to-po`). Das V2-$metadata ist echtes V2-EDMX, die
  UI-Annotationen der FE-App werden vom Adapter mit konvertiert.
- **Versuchsseite:** neues, eigenständiges UI5-App-Verzeichnis
  `app/smarttable-test/webapp/` (Namespace `scan2po.smarttabletest`),
  OData-Modell zeigt auf den V2-Endpunkt. Seite: Warnhinweis-Banner
  („Versuchsseite zum Ausprobieren …"), SmartFilterBar +
  `sap.ui.comp.smarttable.SmartTable` mit `tableType="Table"`
  (sap.ui.table.Table) und `editable="true"`, dazu Buttons
  „Änderungen speichern" (`submitChanges()`) und „Änderungen
  verwerfen" (`resetChanges()`) in der Custom-Toolbar.
- **Lokale Annotationen** (`webapp/annotations/annotations.xml`, nur
  für diese App per Manifest verdrahtet): eigenes `UI.LineItem`
  (Antragsnummer, Lieferant, Filiale, Betrag, Status, Angebotsdatum,
  Lieferdatum, Zahlungsbedingung, Bestellnummer), `UI.SelectionFields`
  (Lieferant, Status, Filiale/Werk, Angebotsdatum) und `UI.HeaderInfo`.
  **Versuchsergebnis Annotationen:** Terme müssen voll qualifiziert
  geschrieben werden (`com.sap.vocabularies.UI.v1.LineItem`). Die
  sonst übliche Schreibweise mit `edmx:Reference` + Alias
  (`UI.LineItem`) wird vom Annotation-Parser des V2-Modells still
  verworfen (Datei wird geladen, aber nicht angewendet) – per
  Marker-Annotation verifiziert. Mit voll qualifizierten Termen
  überlagern die lokalen Annotationen die des Dienstes wie erwartet.

**Verifikation** (Headless-Chrome/CDP, UI5 1.120.54 über lokalen
CDN-Mirror; Schreib-Tests auf einer DB-Kopie, Seed-DB unverändert –
9 Anträge / CHF 10'527 danach erneut geprüft):
- **V4-Regression:** Liste (9 / 10'527), Detail-`$expand`, Aktion
  `createPurchaseOrder` (auf der Kopie ausgeführt: PO 4500000123
  angelegt) – alles wie vor dem Adapter.
- **Lesen/Anzeige:** SmartTable rendert alle 9 Anträge mit den
  lokalen Annotationen; alle Zellen sind Eingabefelder
  (Grid-Edit-Modus), Datumsfelder mit Datepicker.
- **Bearbeiten funktioniert:** In der Seite einen Wert geändert
  (Zahlungsbedingung von Antrag …001), „Änderungen speichern" geklickt
  → `$batch`-Changeset mit `MERGE
  PurchaseRequests(ID=guid'…',IsActiveEntity=true)` → Wert per API
  als gespeichert verifiziert. Grundlage ist das direkte PATCH/MERGE
  auf **aktive** Instanzen, das der Service per `@odata.draft.bypass`
  erlaubt – es wird **kein Draft durchlaufen** (keine
  Draft-Isolation, keine Aktivierung; Änderungen sind sofort aktiv).
- **Personalisierung:** „View Settings"-Dialog mit Columns (9/36),
  Sort und Filter – Spalten ein-/ausblendbar wie erwartet.
- **Filter:** SmartFilterBar (eigene SelectionFields) – Test
  Status = Entwurf liefert exakt die 3 Entwurfs-Anträge.
- **Export:** Excel-Export lädt `Einkaufsanfragen.xlsx` mit den
  echten Daten herunter (Inhalt geprüft).
- **Draft-Verhalten über V2 (per API verifiziert, Default-Optionen,
  `fixDraftRequests=false`):** Die Function Imports
  `PurchaseRequests_draftEdit` / `_draftPrepare` / `_draftActivate`
  funktionieren (Schlüssel als Query-Parameter übergeben; Schlüssel
  im JSON-Body → 400). Ablauf draftEdit → PATCH auf Draft →
  draftActivate schreibt korrekt in die aktive Instanz zurück und
  löscht den Draft. **Drafts erscheinen nicht in Listen-Reads**
  (Collection liefert nur die 9 aktiven Instanzen) – die SmartTable
  zeigt also nie Draft-Zeilen; ein parallel in der FE-App offener
  Draft ist hier unsichtbar (und umgekehrt würden Direktänderungen
  hier einen offenen FE-Draft nicht sehen).

**Öffnen (lokal, nach `npm start`):**
- Versuchsseite: http://localhost:4004/smarttable-test/webapp/index.html
- V2-Endpunkt: http://localhost:4004/odata/v2/scan-to-po
  (V2-$metadata: http://localhost:4004/odata/v2/scan-to-po/$metadata)

**Fazit / offene Punkte für eine Vollmigration:**
- SmartTable + Grid + V2-Adapter ist an diesem Service grundsätzlich
  lauffähig – inkl. Inline-Edit, Personalisierung, Filter und Export.
- Die Bearbeitung umgeht bewusst den Draft-Fluss (Direktänderung auf
  aktiven Instanzen per Draft-Bypass). Wer Draft-Isolation mit
  Aktivierung braucht, muss den FE-Weg (V4) nehmen oder den
  Draft-Ablauf über die V2-Function-Imports selbst verdrahten –
  SmartTable allein macht das nicht.
- Status wird als Rohcode angezeigt/editiert (`Geprueft` statt
  `Geprüft`, weil `statusText` ein berechnetes, nicht editierbares
  Feld ist).
- Grid Table ist eine Desktop-Tabelle (keine responsive/m.Table-
  Variante in dieser Konfiguration); die Freestyle-App bleibt für
  Mobilgeräte die bessere Wahl.
- Gebundene Aktionen (Prüfen/Freigeben/Bestellung anlegen) erscheinen
  mit den Server-Annotationen als Tabellen-Spalten; mit den lokalen
  Annotationen der Versuchsseite sind sie ausgeblendet – für eine
  Vollmigration müssten sie als Buttons/Aktionen neu verdrahtet
  werden.
- Das mta.yaml/AppRouter kennt die Versuchsseite noch nicht (nur
  lokaler `cds serve`-Betrieb verifiziert, kein BTP-Deployment).
- **Fix (2026-12-29): Weißbildschirm auf dem Mac der Anwenderin.**
  Ursache: Die Versuchsseite lud UI5 von
  `https://ui5.sap.com/1.120.0/resources/…`. In der öffentlichen
  1.120.0-Distribution fehlt die Datei
  `sap/ui/fl/write/api/FieldExtensibility.js` (HTTP 404); die
  SmartTable hängt über `sap/ui/mdc/p13n/P13nBuilder` von diesem
  Modul ab → ModuleError → weiße Seite (per Browser-Konsole auf dem
  Mac nachgewiesen; der V2-Endpunkt selbst war in Ordnung, das
  $metadata kam vollständig zurück). Im Sandbox-Test fiel das nicht
  auf, weil dort von Anfang an die vollständige Version 1.120.54
  über den lokalen Mirror lief. **Behoben:** Bootstrap der
  Versuchsseite fest auf
  `https://ui5.sap.com/1.120.54/resources/sap-ui-core.js` gestellt
  (nur `app/smarttable-test/webapp/index.html` geändert). Die beiden
  anderen Apps (Freestyle / Fiori Elements) nutzen kein SmartTable,
  sind nicht betroffen und bleiben unverändert auf 1.120.0.
  **Erneut verifiziert** (Headless-Chrome gegen die echten
  1.120.54-CDN-Inhalte über den lokalen Mirror; Schreib-Tests auf
  einer DB-Kopie, Seed-DB des echten Projekts unverändert – danach
  erneut 9 Anträge / CHF 10'527 geprüft): Liste rendert (9 Anträge),
  Bearbeiten → „Änderungen speichern" → `$batch` (HTTP 202,
  Changeset-Antwort 200) → geänderte Zahlungsbedingung per API als
  gespeichert verifiziert; „View Settings"-Dialog (Personalisierung)
  öffnet und schließt; Excel-Export lädt `Einkaufsanfragen.xlsx`
  herunter; Filter Status = Entwurf zeigt exakt die 3
  Entwurfs-Anträge. Kein FieldExtensibility-404, kein ModuleError.
  (Die weiterhin auftretenden 404er sind vorbekannt und harmlos: die
  `Component-preload.js`-Probe und die LREP-Flex-Endpunkte
  `/sap/bc/lrep/flex/…`, ohne die der Start ausdrücklich weiterläuft.)
  Auf dem Mac nach `git pull` den Server neu starten und die Seite
  hart neu laden (Cmd+Shift+R).

## 13. SmartTable-Migration der Freestyle-Liste (2026-12-29)

**Entscheidung:** Nach dem Versuch in Abschnitt 12 hat die Anwenderin
die SmartTable-Form ausdrücklich gutgeheissen und die formale
Migration angeordnet („SmartTable direkt das M Table ersetzen"). Die
Liste der Freestyle-App (`app/review/webapp`) läuft jetzt produktiv
auf der SmartTable; die Versuchsseite (`app/smarttable-test`) bleibt
unverändert bestehen, die Fiori-Elements-App ist nicht angefasst.

**Geänderte Dateien** (nur Freestyle-App):
- `app/review/webapp/view/List.view.xml` – neu aufgebaut:
  SmartFilterBar im DynamicPage-Header, darunter der Visual Filter
  (ColumnMicroChart, unverändert) und die SmartTable
  (`sap.ui.comp.smarttable.SmartTable`, `tableType="Table"`,
  `editable="true"`) mit eigener Grid Table als Inhalt
  (Mehrfachauswahl + Navigations-Row-Action). Die Custom-Toolbar der
  SmartTable trägt alle bisherigen Aktionen: E-Mail-Eingang, die drei
  Workflow-Aktionen auf der Auswahl (Als geprüft markieren /
  Freigeben / Bestellung anlegen), Foto aufnehmen, PDF hochladen
  (Menü inkl. Beispiele A–E) sowie „Änderungen speichern /
  verwerfen" für die Zellen-Bearbeitung.
- `app/review/webapp/controller/List.controller.js` – Modell-Split
  und neue Verdrahtung (siehe unten); entfernt wurden die
  handgebaute Filterleiste (Eingabefelder, Suchhilfen, Sortier-
  Auswahl – ersetzt durch SmartFilterBar + Personalisierung).
- `app/review/webapp/annotations/annotations.xml` – NEU: lokale
  Annotationen für die SmartTable (LineItem / SelectionFields /
  HeaderInfo, voll qualifizierte Terme wie im Versuch). Status-Spalte
  zeigt `statusText` inkl. Criticality-Farbe aus `statusCriticality`.
- `app/review/webapp/manifest.json` – zusätzlicher OData-V2-
  Datenquelleneintrag (`v2Service` + `localAnnotations`), benanntes
  Modell `v2` (TwoWay, Batch) und die Libs `sap.ui.comp` /
  `sap.ui.table`.
- `app/review/webapp/index.html` – Bootstrap auf UI5 **1.120.54**
  angehoben (Grund wie in Abschnitt 12: In der öffentlichen
  1.120.0-Distribution fehlt `sap/ui/fl/write/api/FieldExtensibility.js`,
  ohne die die SmartTable mit ModuleError weiss bleibt).

**Architektur: V2-Liste + V4-Detail.**
- Smart Controls brauchen ein OData-V2-Modell als **unbenanntes**
  Modell. Der List-Controller setzt deshalb in `onInit` das
  V2-Modell als Default-Modell **dieser View** (und zusätzlich direkt
  auf SmartTable/SmartFilterBar); das Komponenten-Default-Modell V4
  bleibt in der Liste unter dem Namen `v4` erreichbar und bedient
  Uploads, die Workflow-Aktionen (ungebundene Aktionen mit
  `requestID`-Parameter, Aufrufmuster wie beim E-Mail-Import) und die
  Chart-Aggregation. Die Detailansicht läuft unverändert komplett
  auf V4 (eigene View, Komponenten-Default).
- **Navigation:** Die Zeilen der Grid Table haben eine
  Navigations-Row-Action (Pfeil am rechten Zeilenende, bei Hover
  sichtbar). Sie ruft dieselbe Route wie früher
  (`request/{ID}/{IsActiveEntity}`). Ein einfacher Klick in eine
  Zelle navigiert bewusst NICHT – er soll bearbeiten.
  (Umsetzungsdetail: Die Aggregationsart heisst
  `sap.ui.table.RowAction` – eine Klasse `RowActionTemplate` gibt es
  im UI5-Distributionsumfang nicht, ihr Einsatz endet in einem
  ModuleError beim Laden.)
- **Filial-Filter des Visual Filters:** Die angeklickte Säule wird
  in `onBeforeRebindTable` als zusätzlicher `plant`-Filter an die
  SmartTable-Bindung gegeben (UND-Verknüpfung mit den
  SmartFilterBar-Filtern).
- **Statusanzeige:** Gelöst über die Annotationen – die Spalte zeigt
  den berechneten Text (`Geprüft`, `Bestellung angelegt`) samt
  Criticality-Farbgebung statt des Rohcodes. Gefiltert wird in der
  SmartFilterBar weiterhin über den Rohcode (`status`, z. B.
  `Entwurf`), weil `statusText` berechnet und nicht filterbar
  gedacht ist.
- **Zellen-Bearbeitung:** Wie im Versuch – direktes MERGE auf die
  **aktiven** Instanzen per `@odata.draft.bypass`, gesammelt im
  V2-Modell und per „Änderungen speichern" als $batch abgeschickt.
  Keine Draft-Isolation, keine Aktivierung; Änderungen sind sofort
  aktiv. Wer den Draft-Fluss braucht, nimmt die Detailansicht (V4)
  oder die Fiori-Elements-App.
- **Nicht übernommen:** Das NEU-Badge der alten Liste (Feld `isNew`)
  wird in der Grid Table nicht mehr als Spalten-Badge gezeigt (die
  Detailansicht löscht die Markierung weiterhin per `markSeen`).
  Beträge formatiert die SmartTable über den OData-Typ nach
  Browser-Locale (de-CH-Browser zeigen Schweizer Format); die alte
  Liste hatte per Formatter fest de-CH erzwungen.

**Verifikation** (Headless-Chrome/CDP, echte Tastatur-/Maus-Eingaben,
UI5 1.120.54 über lokalen Mirror; Schreib-Tests auf einer DB-Kopie,
Seed-DB des echten Projekts danach erneut geprüft: 9 Anträge /
CHF 10'527 unverändert):
- Liste rendert alle 9 Anträge in der SmartTable; Status-Spalte mit
  Texten statt Rohcodes; Chart darüber rendert (3 Filialen,
  CHF 5'588 / 3'705 / 1'234 = 10'527).
- Personalisierung: „View Settings"-Dialog (Spalten/Sortierung/
  Filter) öffnet und schliesst.
- Excel-Export lädt `Anträge.xlsx` mit allen 9 Datensätzen herunter
  (Inhalt geprüft).
- Filter Status = `Entwurf` über die SmartFilterBar liefert exakt
  die 2 Entwurfs-Anträge.
- Zellen-Edit (Zahlungsbedingung eines Entwurfs) → „Änderungen
  speichern" → Wert per V2-API als gespeichert verifiziert.
- Row-Action-Navigation öffnet die Detailansicht (V4); dort
  „Bestellung anlegen" an einem freigegebenen Antrag ausgeführt →
  Bestellung 4500000123 angelegt, BAPI-Abschnitt inkl. RETURN-Tabelle
  (S / 06 / 311) wird angezeigt, Status wechselt auf
  „Bestellung angelegt".
- Kein ModuleError, kein FieldExtensibility-404. Die übrigen
  Konsolen-Einträge sind vorbekannt und harmlos
  (Component-preload-Probe, LREP-Flex-Endpunkte, SourceDocuments-
  Existenzprobe der Detailansicht). In der unveränderten
  Detailansicht fällt weiterhin eine vorbestehende, nicht blockierende
  FormatException-Meldung zu einer `enabled`-Expression-Bindung auf;
  die Buttons verhalten sich korrekt.

**Beobachtung am Rande (vorbestehend, nicht Teil dieser Migration):**
Nach dem Speichern einer Zellen-Änderung vergibt der Service die
Angebotsnummer neu (im Test wurde aus ANG-2026-1301 nach dem
Zahlungsbedingungs-Edit ANG-2026-1312, gleiche ID) – dasselbe
Verhalten war schon im Versuch (Abschnitt 12) aufgefallen
(dort 1314 → 1315). Es kommt aus der Server-Nummernvergabe beim
Update, nicht aus der SmartTable.

**Rollback:** Die alte sap.m.Table-Liste ist nicht als Datei
abgelegt, sondern über die Git-Historie wiederherstellbar:
Stand vor der Migration = Commit `4cf55cc4` (Dateien
`app/review/webapp/view/List.view.xml` und
`app/review/webapp/controller/List.controller.js` von dort
zurückholen; Manifest/Index/Annotationen entsprechend zurücksetzen).

**Öffnen (lokal, nach `npm start`):**
- Freestyle-App (jetzt mit SmartTable-Liste):
  http://localhost:4004/review/webapp/index.html
- Auf dem Mac nach `git pull` den Server neu starten und die Seite
  hart neu laden (Cmd+Shift+R).

## 14. Fix-Runde 10 (2026-12-29): „Not Found"-Dialog auf der FE-Object-Page ohne Bestellung

**Symptom:** Die Fiori-Elements-Object-Page eines Antrags ohne
Bestellung (z. B. Seed-Antrag ANG-2026-1310, ID
`b0000000-0000-4000-8000-000000000002`, Status Entwurf) öffnete den
Error-Dialog „Not Found" (auf dem Mac gemeldet; ein zweites Beispiel
mit ID `...0009` zeigte die FE-Fehlerseite „Sorry, we can't find this
page"). Abschnitt 11 war davon ausgegangen, Fiori Elements sei nicht
betroffen – das stimmt nur für den per `$expand` geladenen
Bestell-Kopf, nicht für die beiden Tabellen-Facets.

**Root Cause (per Browser-Trace + curl verifiziert):** Die
Tabellen-Facets `purchaseOrder/items/@UI.LineItem#PoItems` und
`purchaseOrder/returnLines/@UI.LineItem#PoReturn` erzeugen eigene
List-Bindings, die ihre Kontexte auch dann laden, wenn das
CollectionFacet per `@UI.Hidden` (`poFacetHidden`) ausgeblendet ist –
`@UI.Hidden` steuert in UI5 1.120 nur die Sichtbarkeit, nicht das
Laden. Browser-Console: „Failed to get contexts for
…/purchaseOrder/returnLines with start index 0 and length 10 – Error:
Communication error: 404 Not Found" und entsprechend für
`…/purchaseOrder/items`. Serverseitig: `GET …/purchaseOrder` → 204,
`$expand=purchaseOrder` → 200 (null), aber `GET …/purchaseOrder/items`
und `…/purchaseOrder/returnLines` → **404**, solange keine Bestellung
existiert. Getestete Sackgasse: `@UI.Hidden` statt auf dem
CollectionFacet auf jede einzelne ReferenceFacet zu legen, verhindert
die Requests ebenfalls nicht.

**Fix** (`srv/service.js`, neuer READ-Handler für
`PurchaseOrderItems` und `PurchaseOrderReturnLines`): Vorab-Prüfung
statt Fehler-Abfangen. Läuft der Read über die Navigation
`PurchaseRequests(.drafts)?/purchaseOrder/(items|returnLines)` und hat
der adressierte Antrag nachweislich keine Bestellung (aktive Instanz
ohne `poNumber`, oder ein noch nie aktivierter Draft – der kann keine
persistierte Bestellung haben), antwortet der Handler mit der leeren
Menge. Alle anderen Fälle (Bestellung vorhanden, Direkt-Reads auf die
Entitätsmengen, unbekannte aktive ID) laufen unverändert in den
generischen Handler – inkl. seines 404 für wirklich nicht
existierende Sätze. Bewusst kein try/catch um `next()`: Nach dem
Reject des generischen Handlers liefert die Lookup-Query im selben
Request-Kontext kein Ergebnis mehr (empirisch verifiziert) – darum
die Prüfung vor dem Delegieren. Der Draft-Pfad
(`PurchaseRequests.drafts/purchaseOrder/...`) ist mit abgedeckt, weil
die FE-„New Object"-Anlage die Object Page auf dem Draft öffnet. An
der FE-App selbst (Annotations/Manifest) ändert sich nichts.

**Verifikation** (Headless-Chrome/CDP, UI5 1.120.54 über lokalen
CDN-Mirror, Testkopie mit frisch deployter Seed-DB):
- Antrag …0002 (Entwurf, ohne PO): Object Page rendert vollständig
  (Antragsdaten + Positionen), **kein Dialog**, keine
  contexts-Fehler; Bestell-Abschnitt bleibt korrekt ausgeblendet.
- Antrag …0001 (Entwurf, ohne PO): ebenso ohne Dialog.
- Antrag …0007 (mit PO 4500000101): Bestell-Abschnitt mit Kopfdaten,
  Positionen und RETURN-Tabelle wie bisher.
- Antrag …0009 (im Seed mit PO 4500000103): ebenso fehlerfrei. (Auf
  dem Mac ist …0009 ein Satz ohne PO – dort greift derselbe
  Leere-Menge-Pfad wie bei …0001/…0002.)
- Liste: 9 Anträge, kein Dialog.
- HTTP-Gegenproben: unbekannte aktive ID über die Navigation →
  weiterhin 404; Direkt-Read `PurchaseOrderItems` → 200; neuer Draft
  über die Navigation → 200 mit leerer Menge.
- Seed-Basis unverändert: 9 Anträge / CHF 10'527 (alle Schreibtests
  nur auf der Testkopie).
- Verbleibende 404er sind vorbekannt und unkritisch: die
  LREP-Flex-Endpunkte (`/sap/bc/lrep/...`), FE läuft ohne Flex-Daten
  weiter.

**Abgrenzung zu Abschnitt 11:** Dort war es die Freestyle-Detailseite;
ihre Bindings wurden clientseitig suspendiert, bis eine Bestellung
existiert. Hier lädt FE die Tabellen trotz verstecktem Facet
selbständig; der Fix liegt darum serverseitig an der Navigation.

Commit: auf `main` über `b4280631` (privates Repo), Blob-SHAs gegen
die lokalen Dateien verifiziert.

## 15. Feedback-Runde zur SmartTable-Liste (2026-12-29)

Anlass: Rückmeldung nach der Sichtprüfung der migrierten Liste
(Abschnitt 13) – Säulendiagramm zu leer, Spalten zu breit bzw.
abgeschnitten, horizontales Scrollen umständlich. Drei Korrekturen
plus ein dabei gefundener Aktions-Fix:

**1) Säulendiagramm „Betrag nach Filiale" – mehr Filialen.**
Acht neue Demo-Anträge in den Seed-Daten (`db/data`), verteilt auf
sechs neue Filialen (1100 Zürich Oerlikon, 1200 Genève,
5000 Basel, 6000 St. Gallen, 7000 Lausanne, 8000 Lugano,
9000 Aarau) plus je einer in 1000 und 2000; Status gemischt
(Entwurf / Geprüft / Freigegeben), **keine** neuen Bestellungen.
Dazu die neuen Werke in `srv/mock-masterdata.js` (mit Budget,
alle offen ausser dem bekannten 2000 Winterthur) und die
Listungs-Matrix für die verwendeten Materialien ergänzt, damit
die 15 Retail-Prüfungen zu den neuen Sätzen konsistent laufen.
Das Diagramm aggregiert serverseitig über alle Filialen – es
zeigt jetzt **11 Säulen**. **Neue Seed-Basis: 17 Anträge /
CHF 19'075** (alt: 9 / 10'527). Positionen: 37 (alt: 21);
mit Bestellung weiterhin nur die bisherigen 3.

**2) Spaltenbreiten neu verteilt** (`List.controller.js`,
`_columnWidths` + `_applyColumnWidths`, angewandt bei jedem
Rebind und nach dem Rendering; Zuordnung über die
Sortier-/Filter-Eigenschaft der Spalte, nicht über die Position):
Antragsnummer 10rem, Lieferantennr. 7.5rem, Lieferant 17rem
(längster Name „Druckerei PrintPlus AG (Beispiel)" passt inkl.
Wertehilfe-Symbol), Filialnr. 6.5rem, Filiale 15rem,
Betrag 9.5rem, Status 10rem, Quelle 6rem, PO-Nummer 7.5rem,
Zahlungsbedingung 13rem, Angebotsdatum 10rem. Vorher waren die
Grid-Spalten gleichmässig auf die Tabellenbreite verteilt –
darum „10…" bei den Nummern und die grosse Leere hinter dem
Lieferantennamen. Zusätzlich in `style.css`: Das Betrag-Feld
trägt sein Währungskürzel als Input-Description; das Template
gab ihm starr 20 % der Zelle („C…"). Zwei Regeln geben dem
Kürzel feste 2.6rem und dem Betrag den Rest
(`calc(100% - 2.6rem)`). Headless verifiziert: keine abgeschnittenen
Eingabefelder in Antragsnummer / Lieferantennr. / Lieferant /
Filialnr. / Filiale / Angebotsdatum, „CHF" vollständig sichtbar.

**3) Horizontales Scrollen: eingefrorene Spalten + sichtbare
Scrollleiste.** `fixedColumnCount="2"` an der inneren Grid Table
(Auswahlspalte + Antragsnummer bleiben beim Rechts-Scrollen
stehen). Damit die untere Scrollleiste nicht mehr unter die
sichtbare Fensterkante rutscht, trägt die Seite jetzt
`fitContent="true"` und die Tabellenkarte wächst per
`FlexItemData` in die Resthöhe (Tabelle füllt die Karte,
`visibleRowCountMode="Auto"`); das Säulendiagramm ist etwas
flacher (11rem statt 14rem). Verifiziert bei 1600×900 und
1280×800: Scrollleiste liegt innerhalb des Fensters
(bei 800 px Höhe: 782–798 px), Scrollen bis ans Ende möglich
(scrollLeft = Maximum), Antragsnummer bleibt links sichtbar,
letzte Spalte (Angebotsdatum) kommt vollständig ins Bild.
**Bedienhinweis:** Die Grid Table unterstützt kein Ziehen/
Verschieben des Tabellenkörpers mit der Maus (kein Drag-Pan).
Horizontal bewegt wird über die untere Scrollleiste (Ziehen
des Balkens oder Klick in die Leiste), per Trackpad-
Horizontalwischen oder Shift+Mausrad. (Im Headless-Test lässt
sich der native Scrollbalken per CDP-Mausereignis nicht ziehen –
Testumgebungs-Grenze; der Scrollbereich wurde stattdessen bis
zum Endwert gefahren und per Screenshot belegt.)

**4) Mitgefundener Fix: Bulk-Aktionen wirkungslos.**
Die drei Aktionen in der Toolbar (Als geprüft markieren /
Freigeben / Bestellung anlegen) übersprangen **jede** Zeile:
Die V2-Zeilenobjekte enthalten nur die LineItem-Felder, der
Roh-`status` fehlte – der Controller prüft aber `status` und
meldete „übersprungen (Status: undefined)". Abhilfe:
`requestAtLeastFields="status"` an der SmartTable
(`List.view.xml`); die Zeilenobjekte tragen den Status jetzt
wie vorgesehen. Verifiziert: Zeile ANG-2026-0450 (Freigegeben)
markiert → „Bestellung anlegen" → Dialog „Bestellung
4500000123 angelegt", API zeigt Status `BestellungAngelegt`
(nur Testkopie).

**Verifikation** (Headless-Chrome/CDP, UI5 1.120.54 über lokalen
CDN-Mirror, Testkopie mit frisch deployter Seed-DB; echter
Seed-Bestand unberührt): Liste 17 Zeilen; 11 Diagramm-Säulen
(1000: 5'588 / 1100: 700 / 1200: 1'525 / 2000: 460 /
3000: 3'705 / 4000: 1'234 / 5000: 2'532 / 6000: 960 /
7000: 1'000 / 8000: 606 / 9000: 765); Säulen-Filter Hin- und
Rückweg (5000 → 1 Zeile → wieder 17); Zellen-Edit
Zahlungsbedingung gespeichert (V2-API bestätigt); Zeilen-
Navigation in die Detailseite mit Positionen; keine
JS-Exceptions. Bekannte Alt-Verhaltensweisen unverändert:
Beim Speichern eines Zellen-Edits nummeriert der Server den
Antrag um (z. B. …1301 → …1328) und setzt die Quelle auf
„Manuell"; das „NEU"-Badge fehlt in der Grid Table weiterhin.

**Aktualisierung auf dem Mac:** `git pull`, Seed-DB neu
deployen (`cds deploy --to sqlite:db.sqlite`), Server neu
starten, Seite hart neu laden (Cmd+Shift+R) – erst dann sind
die 17 Anträge und die neuen Spalten sichtbar.

**Rollback-Punkt:** Commit `9e00ce67` (Stand nach Abschnitt 14).

## 16. Fix-Runde 11 (2026-12-29): Zeilenbild der SmartTable – Eingabefelder ragen unten aus der Zeile

**Meldung (echtes Gerät, Screenshot):** In der Liste wirkt jede
Zeile nach unten aufgebläht – unter dem Inhalt der Zellen steht
Leerraum, die Zeile „hängt nach unten durch" („der Margin unter
der Zeile ist zu gross").

**Ursache (per DOM-Messung belegt, Headless-Chrome/CDP):**
Die Zeilen der Grid Table sind 33 px hoch. Die Eingabefelder der
SmartTable sind ab Werk aber 2,25 rem = 36 px hoch und tragen
zusätzlich je 0,25 rem (4 px) Margin oben und unten
(Klasse `sapMInputBaseHeightMargin`) – ihre Margin-Box ist damit
44 px hoch. Gemessen an der ersten Datenzeile: Feld-Box
612,5–648,5 px bei Zeilen-Box 608–641 px, das Feld ragt also
7,5 px unten aus seiner Zeile heraus in die Folgezeile hinein.
Auf dem Mac (andere Font-Metriken, ggf. Zoom) treibt dieser
Überstand die wahrgenommene Zeilenhöhe weiter auseinander –
sichtbar als Leerraum unter jedem Feld.

**Fix (nur `app/review/webapp/css/style.css`, Abschnitt-16-Block
direkt nach den Betrag-Breiten aus Abschnitt 15):** Innerhalb der
Tabellen-Karte (`.alpTableCard`) verlieren die Eingabefelder ihre
Vertikal-Margins (`margin-top/bottom: 0`) und werden samt
Content-Wrapper auf 2 rem (32 px) Höhe begrenzt – knapp unter
der 33-px-Zeile. Nachmessung: Feld-Box 608,5–640,5 px in der
Zeile 608–641 px (Overflow −0,5 px, d. h. das Feld endet jetzt
innerhalb der Zeile), Text vertikal mittig, Zeilenhöhe
unverändert 33 px, Zeilenabstand (Pitch) unverändert 33 px.
Die Betrag-Breiten aus Abschnitt 15 greifen weiter („1,312.00
CHF" vollständig sichtbar, im Zoom-Screenshot belegt).

**Verifikation** (Headless-Chrome/CDP, UI5 1.120.54 über lokalen
CDN-Mirror, Testkopie mit der echten Seed-DB als Kopie; echter
Seed-Bestand unberührt): Liste rendert mit 17 Zeilen;
Zellen-Edit Zahlungsbedingung an ANG-2026-1301 per echten
Tastatur-/Maus-Events auf „RH-FIX-OK" gesetzt, „Änderungen
speichern" geklickt, V2-API bestätigt den gespeicherten Wert
(per ID abgefragt). Bekanntes Alt-Verhalten unverändert: Beim
Speichern nummeriert der Server den Antrag um (…1301 → …1328).
Vorher-/Nachher-Zoom-Screenshots der Tabelle liegen unter
`~/workspace/goals/sap/hidden_files/smarttable-rowheight-fix/`
(`before-table-zoom.png` / `final-table-zoom.png`,
`before-measure.json` mit der vollen Höhen-Anatomie).

**Aktualisierung auf dem Mac:** `git pull`, Server neu starten,
Seite hart neu laden (Cmd+Shift+R) – kein DB-Redeploy nötig
(nur CSS geändert).

**Rollback-Punkt:** Commit `2cebcaa6` (Stand nach Abschnitt 15).

## 17. E-Mail-Rückfrage mit Anhängen + PDF-Export (2026-12-29)

**Was die Benutzerin wollte:** In der Detailansicht eines Antrags
(freestyle Review-App) direkt eine Rückfrage per E-Mail stellen
können, ohne in ein Mailprogramm zu wechseln – inkl. Anhängen
(PDF-Dossier / Excel) und einem eigenständigen PDF-Export-Button.

**Umsetzung:**

- **Datenmodell** (`db/schema.cds`): Neue Entitäten `SentEmails`
  (Demo-Postausgang: Empfänger, Betreff, Text, Absender, Zeitstempel,
  Anhang-Dateinamen, Assoziation zum Antrag) und
  `SentEmailAttachments` (Komposition; Dateiname, MIME-Typ, Bytes als
  `LargeBinary` mit `@Core.MediaType` – Abruf wie bei den
  Original-Belegen über `GET /SentEmailAttachments(<ID>)/content`).
  `DemoUsers` hat neu die Spalte `email` (Seed-CSV ergänzt:
  anna.erfasser@ / peter.pruefer@ / laura.freigeber@ /
  karl.einkaeufer@beispiel.ch).
- **Service** (`srv/service.cds` / `srv/service.js`): `SentEmails` und
  `SentEmailAttachments` nur lesend exponiert; Schreiben nur über
  Aktionen:
  - `prepareInquiry(requestID, userId)` liefert Betreff
    („Rückfrage zu Antrag <Nr.> – <Lieferant>“), den vorbefüllten
    Text (Antragsdaten + getroffene Fehler/Warnungen aus demselben
    Ausnahmen-Katalog `runChecks` in `srv/mock-po.js`) und die
    Empfängerliste (4 Demo-Benutzer + Lieferant des Antrags,
    Adresse aus `srv/mock-recipients.js` abgeleitet).
  - `sendInquiry(requestID, userId, recipientKeys, subject, body,
    attachPdf, attachExcel)` validiert (mind. 1 Empfänger, Betreff
    und Text nicht leer; Absender muss ein bekannter Demo-Benutzer
    sein, keine Rollenprüfung – eine Rückfrage ist kein
    Workflow-Schritt), erzeugt die Anhänge echt und legt die Mail
    samt Anhängen im Postausgang ab.
  - `exportRequestPdf(requestID)` liefert dasselbe Dossier-PDF als
    Base64 (Button „Als PDF exportieren“ in der Detailansicht).
- **Anhang-Erzeugung** (neue Abhängigkeiten `pdfkit` und `exceljs`
  in `package.json`): `srv/pdf-dossier.js` baut ein einseitiges
  A4-Dossier (Antragsdaten, Positionen mit Summen,
  Prüfungsergebnisse, Ablauf/Historie, bei vorhandener Bestellung
  Bestellnummer + BAPI-RETURN-Zusammenfassung) – eine Erzeugung für
  Mail-Anhang UND Export-Button. `srv/xlsx-export.js` baut die
  echte .xlsx (Kopfblock + Positionen: Pos, Material, Bezeichnung,
  Menge, Einheit, Einzelpreis, Gesamtpreis, MwSt %).
- **UI** (`Detail.view.xml` / `Detail.controller.js`): Im Abschnitt
  „Aktionen“ zwei neue Buttons: „E-Mail-Rückfrage“
  (sap-icon://email) und „Als PDF exportieren“. Der Dialog
  (MultiComboBox für Empfänger, Betreff-Input, TextArea, Checkboxen
  „PDF-Dossier anhängen“ [Standard: an] / „Excel-Datei anhängen“)
  sperrt „Senden“, bis Empfänger, Betreff und Text gefüllt sind;
  Erfolg → MessageToast „E-Mail gesendet (Demo-Postausgang)“. Im
  Abschnitt „Ablauf / Historie“ zeigt der neue Unterabschnitt
  „Gesendete Rückfragen“ die Mails zum Antrag (Zeitpunkt, Absender,
  Empfänger, Betreff) mit Download-Links auf die Anhänge.

**Verifikation** (Headless-Chrome/CDP, Testkopie mit frisch
deployter Seed-DB; echter Seed-Bestand unberührt: weiterhin
17 Anträge / CHF 19'075): Anomalie-Antrag ANG-2026-1325
(Werk 2000) – Dialog-Vorbe füllung enthält „[Fehler 213] Betrieb
2000 … geschlossen“; Empfänger Karl Einkäufer + Lieferant gewählt,
beide Anhänge angehakt → Toast, Postausgang-Zeile mit beiden
Anhang-Links, nach Reload weiterhin sichtbar; API bestätigt
Empfänger „Karl Einkäufer <…>, Retail Bedarf AG <…>“ und beide
Anhänge (PDF per Media-URL heruntergeladen: gültiges 1-seitiges
PDF mit Antragsdaten; XLSX: 18 Zeilen, Positions- und Summenwerte
korrekt). Normaler Antrag ANG-2026-1301 (keine Treffer im Katalog)
– Rückfrage nur mit PDF-Anhang gesendet. Standalone-Export lädt
`Antragsdossier_ANG-2026-1325.pdf` herunter; Dossier eines Antrags
mit Bestellung (ANG-2026-1290) enthält den Abschnitt „Bestellung
(BAPI_PO_CREATE1)“ mit PO-Nummer und RETURN-Zusammenfassung.
Validierung per API: ohne Empfänger → 400 „Bitte mindestens einen
Empfänger wählen.“, leerer Text → 400. Screenshots unter
`~/workspace/goals/sap/hidden_files/email-popup/`.

**Aktualisierung auf dem Mac:** `git pull`, dann
`npm install` (neue Abhängigkeiten pdfkit/exceljs), Seed-DB neu
deployen (`cds deploy --to sqlite:db.sqlite` – neue Tabellen
SentEmails/SentEmailAttachments + DemoUsers-Spalte email), Server
neu starten, Seite hart neu laden (Cmd+Shift+R).

**Rollback-Punkt:** Commit `cb852e6f` (Stand nach Abschnitt 16).

## 18. „E-Mail senden" in der Fiori-Elements-App (2026-12-29)

Die FE-App (List Report) hat jetzt denselben E-Mail-Workflow wie
die Freestyle-App (§17), als Custom Action in der Tabellen-Toolbar
direkt neben „Bestellung anlegen".

**Frontend (nur FE-App):**
- Manifest: Custom Action `EmailSend` auf der LineItem-Collection
  (`controlConfiguration`), Press-Handler
  `/extension/scan2po.fiorielements.ext.ListReportExt.onEmailSend`.
- Controller Extension `ext/ListReportExt.controller.js`
  (registriert über
  `sap.ui5.extends.extensions."sap.ui.controllerExtensions"` mit
  Schlüssel `sap.fe.templates.ListReport.ListReportController`).
  Sie liest die Auswahl per ExtensionAPI (`getSelectedContexts()`);
  ohne Auswahl kommt der Hinweis „Bitte zuerst einen Antrag in der
  Liste auswählen."
- Dialog `ext/EmailDialog.fragment.xml`: gleicher Aufbau wie in
  der Freestyle-App (Empfänger-MultiComboBox, Betreff, Nachricht,
  Anhang-Checkboxen PDF/Excel), vorbefüllt über die unveränderte
  Backend-Action `prepareInquiry`. Absender ist fix USER01
  (die FE-App hat keinen Benutzer-Umschalter).
- **Standard-Empfänger ist Luisa Bieri
  <luisa.bieri91@gmail.com>** (vorausgewählt, entfernbar). Demo-
  Benutzer und Lieferant stehen wie gehabt zur Auswahl; im Feld
  „Weitere E-Mail-Adresse" lassen sich freie Adressen eintippen
  (mehrere mit Komma getrennt).

**Backend (kleine, abwärtskompatible Erweiterung):**
`sendInquiry` akzeptiert neu den optionalen Parameter
`extraRecipients: array of FreeRecipient {name, email}`.
Freie Empfänger werden serverseitig validiert (E-Mail-Format per
Regex; ungültig → HTTP 400 „Ungültige E-Mail-Adresse: …") und wie
alle anderen Empfänger in den Demo-Postausgang `SentEmails`
geschrieben (kein echtes SMTP). Die Freestyle-App ruft die Action
weiterhin ohne den neuen Parameter auf – Verhalten unverändert.
**Kein DB-Schema-Umbau** (nur Action-Parameter).

**Technik-Notiz (FE-Custom-Actions, UI5 1.120):** Der Press-
String muss die Form `/extension/<Modulpfad>.<Methode>` haben,
damit FE den Handler auf der ExtensionAPI auflöst; die Extension
muss als Datei `<Name>.controller.js` vorliegen und im Manifest
unter dem Namen des erweiterten Controllers (hier
`sap.fe.templates.ListReport.ListReportController`) registriert
sein. Component-preload.js wurde entsprechend neu erzeugt
(manifest.json eingebettet, `flexBundle: false`).

**Verifikation** (Headless-Chrome/CDP, Testkopie mit frisch
deployter Seed-DB; echter Seed-Bestand unberührt: weiterhin
17 Anträge / CHF 19'075): Button „E-Mail senden" in der Toolbar
neben „Bestellung anlegen" sichtbar; Klick ohne Auswahl →
Hinweis-Dialog; Anomalie-Antrag ANG-2026-1325 (Werk 2000)
gewählt → Dialog mit Standard-Empfängerin
luisa.bieri91@gmail.com, Betreff vorbefüllt, Nachricht enthält
„[Fehler 213] Betrieb 2000 … geschlossen"; Senden (PDF angehakt)
→ Toast „E-Mail gesendet (Demo-Postausgang)"; API bestätigt
Postausgang-Zeile mit Empfänger „Luisa Bieri
<luisa.bieri91@gmail.com>" und Anhang
`Antragsdossier_ANG-2026-1325.pdf`. Dieselbe Mail ist in der
Freestyle-App im Detail unter „Gesendete Rückfragen" sichtbar
(gemeinsame Tabelle SentEmails). Regression Freestyle-App:
eigener Dialog, Empfänger Laura Freigeber gewählt, gesendet →
Toast + zweite Postausgang-Zeile. API-Tests: alte Aufrufform ohne
`extraRecipients` funktioniert; ungültige freie Adresse → 400.
Screenshots unter
`~/workspace/goals/sap/hidden_files/fe-email-button/`
(01 Toolbar, 02 Dialog vorbefüllt, 03 Toast, 04 Freestyle-Detail
mit beiden Mails im Postausgang).

**Aktualisierung auf dem Mac:** `git pull`, Server neu starten,
Seite hart neu laden (Cmd+Shift+R). **Kein `npm install` und
kein `cds deploy` nötig** (keine neuen Abhängigkeiten, keine
Tabellenänderung).

**Rollback-Punkt:** Commit `8991c7b4` (Stand nach Abschnitt 17).

## 19. Analytical List Page als drittes Frontend (2026-12-29)

Neues Frontend `app/analytics` (App-ID `scan2po.analytics`): eine
**Analytical List Page** (Fiori Elements) auf demselben
`ScanToPoService` — Säulenchart „Betrag pro Filiale" über der
Antragstabelle, Klick auf eine Säule filtert die Tabelle, dazu ein
Visual Filter „Betrag pro Status" in der Filterleiste. Kein neues
Datenmodell, keine Änderung an den bestehenden Apps; die
Annotationen liegen in `app/analytics/annotations.cds` und werden
über `srv/index.cds` ins servierte Modell gezogen.

**Öffnen (lokal):** http://localhost:4004/analytics/webapp/index.html

### Aufbau

- `webapp/index.html` — Bootstrap mit **UI5 1.120.54** (Grund unten),
  Full-Height-CSS wie bei den anderen Standalone-Apps.
- `webapp/Component.js` — `sap/fe/core/AppComponent`, Manifest „json".
- `webapp/Component-preload.js` — im selben Bundle-Format wie bei der
  FE-App erzeugt (Component + eingebettetes manifest.json); bei
  Manifest-Änderungen neu erzeugen.
- `webapp/manifest.json` — Ziel `sap.fe.templates.ListReport`
  (die ALP ist in FE V4 eine List-Report-Variante):
  - `views.paths[0]`: primary UND secondary zeigen auf
    `com.sap.vocabularies.UI.v1.PresentationVariant#AlpMain`,
    `defaultPath: "both"` → Chart oben, Tabelle darunter.
  - Tabellen-Typ per `controlConfiguration` auf `ResponsiveTable`
    gesetzt (statt AnalyticalTable — zeigt die 17 Detailzeilen mit
    denselben Spalten wie der List Report).
  - `SelectionFields`-Konfiguration: `layout: "CompactVisual"`,
    `initialLayout: "Visual"` (Filterleiste startet im Chart-Modus)
    und `filterFields.status.visualFilter.valueList =
    "com.sap.vocabularies.Common.v1.ValueList#VisualFilter"`.

### Annotationen (alle mit Qualifier, List-Report-App unberührt)

- `Analytics.AggregatedProperty #TotalAmountSum` (Summe über
  `totalAmount`). OData V4 will für FE-Charts eine **DynamicMeasure**
  auf eine AggregatedProperty; eine feste Measure funktioniert in
  den FE-Makros nicht. In CAP-CDS wird der AnnotationPath als String
  geschrieben (`DynamicMeasures: ['@Analytics.AggregatedProperty#…']`,
  `DynamicMeasure: '@…'` — die `![@…]`-Form lehnt der Compiler ab).
- `UI.Chart #ByPlant`: Column, Dimension `plant`, DynamicMeasure
  `#TotalAmountSum` — dieselbe Auswertung wie das Visual-Filter-Chart
  der Freestyle-App (dort MicroChart über dieselben Aggregate).
- `UI.PresentationVariant #AlpMain` mit
  `Visualizations: ['@UI.Chart#ByPlant']`.
- Visual Filter: `UI.Chart #ByStatus` (Bar, Dimension `status`) +
  `UI.PresentationVariant #ByStatus` + qualifizierte Werteliste
  `Common.ValueList #VisualFilter` auf dem Feld `status`
  (CollectionPath `PurchaseRequests`,
  `PresentationVariantQualifier: 'ByStatus'`). Das Balkenchart des
  Visual Filters zeigt systembedingt nur die Top-3-Statuswerte
  (Freigegeben/Geprüft/Bestellung angelegt).
- `Aggregation.ApplySupported` (groupby `plant`/`status`/…,
  aggregate `totalAmount`) kommt weiterhin aus
  `app/fiori-elements/annotations.cds` — die Aggregation selbst
  läuft serverseitig per `$apply` und liefert exakt die Seed-Werte.

### Warum UI5 1.120.54 (und nicht 1.120.0 wie die FE-App)?

Die FE-Makros laden für Charts die Bibliothek **sap.chart**; das
öffentliche CDN liefert deren Einzeldateien für 1.120.0 nicht aus
(404 → ModuleError → weiße Seite — der Grund, warum der Donut in
§9 entfernt wurde). Für 1.120.54 liefert das CDN sap.chart aus
(per HTTP-Check der Einzeldateien verifiziert: library.js,
Chart.js, AnalyticalListPage-Component je 200). Die ALP bootet
deshalb wie die Freestyle-App mit 1.120.54. Hinweis zur Sandbox:
Über den hiesigen Egress-Proxy ist die 1.120.0-Distribution
zusätzlich verstümmelt (library-preload.json 404, Modul-Loads per
ORB blockiert), sodass die unveränderte FE-List-Report-App in
dieser Sandbox aktuell nicht rendert — mit denselben Dateien unter
1.120.54 rendert sie fehlerfrei (s. Verifikation), auf dem Mac
(direktes Internet) ist 1.120.0 nicht betroffen.

### Verifikation (Headless-Chrome/CDP, echter Render, Seed unberührt)

- `$apply`-Query gegen den laufenden Server:
  `groupby((plant),aggregate(totalAmount with sum as TotalAmountSum))`
  → 11 Filialen, Werte = Seed-Baseline (1000: 5'588, 1100: 700,
  1200: 1'525, 2000: 460, 3000: 3'705, 4000: 1'234, 5000: 2'532,
  6000: 960, 7000: 1'000, 8000: 606, 9000: 765; Summe 19'075).
- ALP rendert: Säulenchart mit **11 Säulen** (Kategorie-Achse
  1000…9000, Säulenhöhen proportional zu den Baseline-Werten),
  Visual Filter „Betrag (Summe) by Status" sichtbar, Tabelle
  „Anträge (17)". Kein ModuleError (nur bekanntes Standalone-
  Rauschen: LREP-Flex-404, NewPage-Hinweis,
  `sap/chart/messages/manifest.json` 404 als i18n-Fallback).
- **Klick auf die Säule 2000** → Säule wird selektiert, Chart zeigt
  „Details (1)", Tabelle filtert auf genau 1 Zeile:
  ANG-2026-1325, Filiale Winterthur, CHF 460.00.
- Regression: Freestyle-App rendert unverändert (Visual-Filter-
  Chart mit denselben 11 Werten, 17 Anträge); FE-List-Report-App
  rendert mit dem erweiterten Modell fehlerfrei (17 Zeilen,
  „E-Mail senden"-Action vorhanden) — in der Sandbox aus dem oben
  genannten CDN-Grund über eine Testkopie mit Bootstrap 1.120.54
  geprüft, Originaldateien unverändert.
- Screenshots: `~/workspace/goals/sap/hidden_files/fe-alp/`
  (01 ALP initial, 02 nach Säulen-Klick, 03 FE-List-Report-
  Regression, 04 Freestyle-Regression).

**Aktualisierung auf dem Mac:** `git pull`, Server neu starten,
Seite hart neu laden (Cmd+Shift+R). **Kein `npm install` und
kein `cds deploy` nötig** (keine neuen Abhängigkeiten, keine
Modell-/Tabellenänderung — nur Annotationen + neue App-Dateien).

**Noch offen:** Die App ist (wie `app/smarttable-test`) nicht in
der `mta.yaml` verdrahtet — BTP-Deployment der ALP wäre ein
eigener Schritt (neues UI-Modul + Approuter-Ziel).

**Rollback-Punkt:** Commit `3c79c0ae` (Stand nach Abschnitt 18) —
neue Dateien `app/analytics/**` löschen und die eine `using`-Zeile
in `srv/index.cds` entfernen genügt.

## 20. Visual-Filter-Säulen in Fiori-Standardfarbe (2026-12-29)

Die Säulen des Visual Filters der Freestyle-App („Betrag nach
Filiale", ColumnMicroChart) waren bisher graublau: Der Controller
setzt `color: "Neutral"` auf den `ColumnMicroChartData`, was in
sap_horizon als **#758ca4** rendert — keine Fiori-Chartfarbe.

**Neu:** Die Säulenfüllung wird per CSS auf die Fiori-Standard-
Chartfarbe gesetzt — die erste Qualitativfarbe der sap_horizon-
VizFrame-Palette, wie sie sap.chart (ALP, §19) rendert:
**#168eff** (dort per DOM-Fill und Pixelprobe identisch gemessen).
Hover und aktive (gefilterte) Säule: eine Stufe dunkler,
**#1272cc** (20 % abgedunkelt). Umsetzung in
`app/review/webapp/css/style.css` (`.alpColumnChart
.sapSuiteClMCInnerBar`); das `color: "Neutral"` im Controller
bleibt (Label-/Semantik-Verhalten unverändert), die aktive Säule
behält zusätzlich ihren `alpColActive`-Rahmen.

**Verifikation** (Headless-Chrome/CDP, echter Render): Alle 11
Säulen mit Computed Fill `rgb(22, 142, 255)` = #168eff, Pixelprobe
im Screenshot identisch; Klick auf die Säule 2000 (CHF 460) →
aktive Säule `rgb(18, 114, 204)` = #1272cc, Tabelle „Anträge (1)"
mit ANG-2026-1325 / Winterthur / CHF 460.00. Kein ModuleError.
Screenshots: `~/workspace/goals/sap/hidden_files/chart-color/`
(01 Standardfarbe, 02 Klick-Filter).

**Aktualisierung auf dem Mac:** `git pull`, Server neu starten,
Seite hart neu laden (Cmd+Shift+R). Kein `npm install`, kein
`cds deploy` (nur eine CSS-Datei).

**Rollback-Punkt:** Commit `f9c06c29` (Stand nach Abschnitt 19).

## 21. SmartTable-Versuchsseite entfernt (2026-12-29)

Auf ausdrückliche Entscheidung der Nutzerin (2026-12-29) wurde die
SmartTable-Versuchsseite `app/smarttable-test/` (Namespace
`scan2po.smarttabletest`, siehe Abschnitt 12) vollständig gelöscht.
Sie diente nur als Technik-Versuch; die Freestyle-App (`app/review`)
nutzt die SmartTable inzwischen regulär, die Versuchsseite wird
nicht mehr gebraucht.

**Gelöscht (6 Dateien):** `app/smarttable-test/webapp/` mit
`index.html`, `Component.js`, `manifest.json`,
`view/Main.view.xml`, `controller/Main.controller.js`,
`annotations/annotations.xml`.

**Referenz-Prüfung:** Im gesamten Repo (ohne `node_modules`) gibt es
keine Verweise mehr auf `smarttable-test` / `smarttabletest` —
`package.json` (kein Mount nötig, CAP liefert `app/`-Ordner statisch
aus), `srv/index.cds` (lädt nur fiori-elements- und
analytics-Annotierungen), `mta.yaml` (enthielt die Versuchsseite nie)
und der Server-Code sind unverändert. Frühere Erwähnungen in diesem
Dokument (Abschnitte 12, 15–16, 19) bleiben als Historie stehen.

**Verifikation:** Server startet lokal fehlerfrei; `/review`,
`/fiori-elements` und `/analytics` liefern HTTP 200, OData-Service
antwortet (`$metadata` 200); `/smarttable-test/webapp/index.html`
liefert jetzt HTTP 404.

**Aktualisierung auf dem Mac:** `git pull` genügt (danach ggf. Server
neu starten). Kein `npm install`, kein `cds deploy`.

**Rollback-Punkt:** Commit `8ee59473` (Stand vor dieser Löschung).

## 22. FE-List-Report: vier Selektionsfelder mit Suchhilfen (2026-12-29)

Der Fiori-Elements-List-Report zeigt in der Filterleiste dieselben
vier Selektionsfelder wie die Freestyle-App: **Lieferant, Status,
Filiale (Werk) und Quelle**. Die Feldliste steht als
`UI.SelectionFields` in `app/fiori-elements/annotations.cds`:

| Filterfeld | Entity-Feld | Werteliste | Darstellung im Filter |
|---|---|---|---|
| Lieferant | `supplierName` | `Suppliers` | Multi-Value-Input mit Suchhilfe-Dialog |
| Status | `status` | `Statuses` (neu) | Multi-Value-Input mit Suchhilfe-Dialog, lesbare Statustexte |
| Filiale (Werk) | `plant` | `Plants` | Multi-Value-Input mit Suchhilfe-Dialog |
| Quelle | `sourceType` | `Sources` (neu) | Multi-Value-ComboBox mit fester Auswahlliste |

### Umsetzung

- `app/fiori-elements/annotations.cds`:
  - `status` erhält `Common.Text: statusText` mit
    `Common.TextArrangement: #TextOnly` und eine unqualifizierte
    `Common.ValueList` auf die neue Entity `Statuses`
    (InOut: `status`, Out: `statusText`).
  - `sourceType` erhält eine `Common.ValueList` auf die neue Entity
    `Sources` plus `Common.ValueListWithFixedValues: true`.
  - Die bereits vorhandenen Wertelisten für `supplierName`
    (`Suppliers`) und `plant` (`Plants`) bleiben unverändert.
- `srv/service.cds` (kleinster nötiger Service-Eingriff, keine
  Geschäftslogik und kein Datenmodell geändert): zwei neue
  `@readonly`-Projektionen nur als Wertelisten-Behälter:
  - `Statuses`: `key status` + berechnetes `statusText` mit derselben
    Case-Übersetzung wie in der `PurchaseRequests`-Projektion
    (`Geprueft` → `Geprüft`, `BestellungAngelegt` → `Bestellung
    angelegt`), `group by status`.
  - `Sources`: `key sourceType`, `group by sourceType`.
  - Weil die beiden Entities als Datenbank-Views kompilieren, ist
    nach dem Pull **einmalig `cds deploy` nötig** (s. u.).
- **Warum Status keine Fixed-Values-Dropdown ist:** Auf `status`
  liegt zusätzlich die qualifizierte Werteliste
  `Common.ValueList #VisualFilter` der ALP-App
  (`app/analytics/annotations.cds`, unverändert). UI5 verlangt für
  `ValueListWithFixedValues` exakt eine Werteliste pro Feld und
  meldet sonst im Log: *"but not exactly one
  'com.sap.vocabularies.Common.v1.ValueList' for property
  /PurchaseRequests/status"* — die Dropdown bleibt dann leer
  (empirisch geprüft, auch mit qualifizierter FE-Werteliste und
  `ValueListRelevantQualifiers`). Der Status nutzt deshalb die
  Dialog-Suchhilfe wie Lieferant/Filiale; die ALP bleibt unangetastet.
  Bei `sourceType` (nur eine Werteliste) funktioniert die feste
  ComboBox-Auswahl dagegen direkt.

### Verifikation (Headless-Chrome/CDP, echter Render, Seed unberührt)

Hinweis Sandbox: Wie in §19 beschrieben rendert die FE-App hier nur
in der Testkopie mit UI5-Bootstrap 1.120.54 (CDN-Artefakt der
Sandbox); die ausgelieferten Originaldateien bleiben auf 1.120.0,
auf dem Mac mit direktem Internet unverändert korrekt.

- Filterleiste rendert alle vier Felder: `supplierName`, `status`
  und `plant` als „Multi Value Input" mit Suchhilfe-Icon,
  `sourceType` als „Multi Value Combo Box".
- **Status:** Suchhilfe-Dialog zeigt „Items (4)" mit Code + Text
  (BestellungAngelegt/Bestellung angelegt, Entwurf, Freigegeben,
  Geprueft/Geprüft). Auswahl **Freigegeben** → Token im Filterfeld →
  nach „Go" Tabelle **„Anträge (4)"** mit exakt ANG-2026-0450,
  ANG-2026-1305, ANG-2026-1320, ANG-2026-1323 (deckungsgleich mit
  der OData-Abfrage `status eq 'Freigegeben'`).
- **Quelle:** Dropdown zeigt Email / PDF / Photo. Auswahl **PDF** →
  Tabelle **„Anträge (8)"** (deckungsgleich mit der OData-Abfrage
  `sourceType eq 'PDF'`).
- **Object-Page-Regression:** Bestehender Antrag ANG-2026-1301 öffnet
  per Route mit Antragsdaten + Positionen, kein „New: Antrag".
- **ALP-Regression:** `app/analytics` rendert weiterhin mit
  „Anträge (17)" und Status-Visual-Filter.
- Kein ModuleError, keine HTTP-4xx/5xx ausserhalb des bekannten
  Standalone-Flex-/Chart-i18n-Rauschens.
- Screenshots: `~/workspace/goals/sap/hidden_files/fe-selection-fields/`
  (01 Filterleiste mit vier Feldern, 02 Status-Suchhilfe,
  03 Status-Auswahl im Dialog, 04 gefiltert auf Freigegeben,
  05 Quelle-Dropdown, 06 gefiltert auf PDF, 07 Object Page,
  08 ALP-Regression).

**Aktualisierung auf dem Mac:** `git pull`, dann einmalig
`npx cds deploy --to sqlite:db.sqlite` (legt die neuen Views
`Statuses`/`Sources` in der SQLite-DB an — ohne diesen Schritt
antworten die beiden Wertelisten mit einem SQL-Fehler), danach
Server neu starten und Seite hart neu laden (Cmd+Shift+R).
Kein `npm install` nötig.

**Rollback-Punkt:** Commit `a632d119` (Stand nach Abschnitt 21) —
Änderungen an `app/fiori-elements/annotations.cds` und die beiden
Wertelisten-Entities in `srv/service.cds` zurücknehmen genügt.

## 23. Dokumentation: „Ein Fundament, drei Fronten" (2026-12-29)

**Anlass:** Die Anwenderin hat das Bedienmuster des Projekts
ausdrücklich so festgelegt und bestätigt: Die drei Frontends sind
keine Technik-Varianten desselben Bildschirms, sondern drei
Oberflächen für drei Rollen auf **einem** gemeinsamen Fundament —
Verwaltung/Sachbearbeitung (Fiori Elements), operative Front
(Freestyle UI5), Management/Controlling (ALP). Diese Runde ändert
**nur Dokumentation, keinen Code** und keine der drei Apps.

**Geändert / neu:**

- **`docs/architecture.svg`** (neu): Schichten-Architekturdiagramm
  (deutsche Beschriftung) — oben die drei Fronten mit Rolle und
  Endpunkt, in der Mitte der `ScanToPoService` (V4 + V2-Adapter)
  mit Geschäftslogik und serverseitigen Regeln, darunter die
  Datenhaltung (SQLite lokal / HANA Cloud + XSUAA im
  Produktiv-Profil) und als gestrichelte Box die Mock-→-Zielbild-
  Zuordnung (DOX, `API_PURCHASEORDER_PROCESS_SRV`, Integration
  Suite/SMTP, S/4-APIs). Per Headless-Render geprüft.
- **`docs/three-frontends.md`** (neu): Die drei Muster im Detail —
  gemeinsames Fundament (Service, Endpunkte, Datenmodell,
  Statuskette, Regeln), danach pro Front: Zielrolle, Szenario,
  Aufbau, Ablauf in Schritten, bewusste Grenzen und
  Technik-Notizen (u. a. warum Front 2 und 3 mit UI5 1.120.54
  starten, Front 1 mit 1.120.0; warum die ALP keine Bearbeitung
  hat; dass die ALP noch nicht im `mta.yaml` verdrahtet ist).
- **`README.md`** (umgebaut): Die alte Sektion „Architecture —
  One CAP backend, two frontends" ist ersetzt durch
  **„Architektur: Ein Fundament, drei Fronten"** mit eingebettetem
  SVG, je einem Absatz pro Front (Rolle, Szenario, Begründung),
  einer Vergleichstabelle (Rolle / Floorplan / Stärken / Grenzen /
  Endpunkt) und einem **Mermaid-Flussdiagramm** mit den drei
  Abläufen (Transaktion, Front inkl. Erfassung und Rückfrage,
  Analyse) über dem gemeinsamen Service. Das Mermaid-Diagramm
  wurde mit dem offiziellen Mermaid-Parser (v10) auf Syntax
  geprüft (`mermaid.parse` → OK), damit GitHub es rendert.
  Mitgezogen: Layer-Tabelle auf drei Fronten + V2-Endpunkt +
  `SentEmails` aktualisiert, Mock-Tabelle um die
  Lieferanten-Rückfrage (Demo-Postausgang, PDF/XLSX serverseitig)
  ergänzt, Start-URLs um die ALP ergänzt, Repository-Struktur um
  `app/analytics/`, `docs/` und die neuen `srv/`-Dateien
  (`mock-recipients.js`, `pdf-dossier.js`, `xlsx-export.js`)
  ergänzt, Seed-Beschreibung auf die aktuelle Basis
  (17 Anträge / 11 Filialen / CHF 19'075) korrigiert, deutsche
  Kurzfassung von „zwei Frontends" auf „ein Fundament, drei
  Fronten" umgestellt.

**Ehrlichkeits-Abgleich:** Die Dokumentation beschreibt den Stand
des Codes zum Zeitpunkt dieser Runde (Head vor diesem Commit):
Extraktion und Bestellanlage sind als Mocks gekennzeichnet, die
ALP-Verdrahtung im MTA als offen, die ALP-Beschreibung entspricht
§19 (Chart pro Filiale + Visual Filter pro Status). Keine
Funktions- oder Verhaltensänderung an den Apps.

**Aktualisierung auf dem Mac:** `git pull` genügt (nur
Dokumentation). Kein `npm install`, kein `cds deploy`, kein
Server-Neustart nötig.

**Rollback-Punkt:** Commit `56e935f8` (Stand nach Abschnitt 22) —
die vier Dateien dieser Runde (README.md, LOCAL_RUN.md,
docs/architecture.svg, docs/three-frontends.md) zurücknehmen
genügt.

## 24. Freestyle-Liste: neun Spalten nur lesend (2026-12-29)

**Anlass:** Die Anwenderin hat in der Freestyle-Liste (SmartTable)
festgestellt, dass praktisch jede Spalte ein Eingabefeld zeigt –
u. a. die Lieferantennr. mit Cursor im Feld (Screenshot 17:32 Uhr).
Vorgabe: Felder, die systemgeneriert, Stammdaten, berechnet,
prozessgesteuert oder ein Herkunftsvermerk sind, werden nur noch
als Text angezeigt; gepflegt werden sie nicht per Zellen-Edit.

**Ausgangslage (per Headless-Render verifiziert):** Alle 11
LineItem-Spalten renderten ein editierbares Eingabe-Template
(10× `sap.m.Input`, Angebotsdatum als `sap.m.DatePicker`) – auch
die berechnete Status-Anzeige (`statusText`) und die
Antragsnummer.

**Geänderte Datei** (nur Freestyle-App):
- `app/review/webapp/controller/List.controller.js` –
  neue Spaltenlogik `_readOnlyProps` / `_makeReadOnlyTemplate` /
  `_applyReadOnlyColumns`, verdrahtet in `onBeforeRebindTable`
  und `onAfterRendering` (neben `_applyColumnWidths`, damit sie
  auch nach einem Neuaufbau der Spalten greift). Für die neun
  Nur-Lesen-Spalten wird das Eingabe-Template der SmartTable durch
  ein `sap.m.Text` ersetzt, das die Wert-Bindung des bisherigen
  Templates 1:1 übernimmt (Pfad/Parts inkl. OData-Typ). Beim Betrag
  kommt die Description-Bindung (Währungskürzel) als zweiter Part
  dazu; der Formatter fügt den bereits typ-formatierten Betrag und
  das Kürzel zusammen („1,312.00 CHF" wie bisher). Kein Eingriff
  in Service, Datenmodell oder Annotationen.

**Nur-Lesen-Spalten** (Begründung):
- `quoteNumber` Antragsnummer, `poNumber` PO-Nummer – systemgeneriert
- `supplierId` Lieferantennr., `supplierName` Lieferant,
  `plant` Filialnr., `storeName` Filiale – Stammdaten
- `totalAmount` Betrag – berechnet (Summe der Positionen)
- `statusText` Status – prozessgesteuert (nur über „Als geprüft
  markieren" / „Freigeben" / „Bestellung anlegen")
- `sourceType` Quelle – Herkunftsvermerk des Eingangskanals

**Unverändert editierbar:** `paymentTerms` (Zahlungsbedingung,
Input) und `quoteDate` (Angebotsdatum, DatePicker) inkl.
„Änderungen speichern/verwerfen". Die Positions-Editierung
(Menge/Einzelpreis) auf der Detailseite ist nicht angefasst.

**Verifikation** (Headless-Chrome/CDP, echter Render, DB-Kopie;
59 Einzelprüfungen, alle bestanden, keine ModuleErrors):
- Alle 9 Nur-Lesen-Spalten: Template `sap.m.Text`, in den ersten
  drei Zeilen kein einziges `input`/`textarea`/`select` in den
  Zellen; Werte unverändert sichtbar (u. a. Betrag „1,312.00 CHF").
- **Lieferantennr. gesondert geprüft** (das Gegenbeispiel der
  Anwenderin): reiner Text („100001", „100004", „100002"), Klick in
  die Zelle + Tippen verändert nichts, kein Eingabefeld erhält den
  Fokus. Gleiches für die Antragsnummer.
- Workflow intakt: Benutzer auf USER02 (Prüfer) gewechselt, Antrag
  ANG-2026-1322 ausgewählt, „Als geprüft markieren" ausgeführt →
  Status serverseitig `Geprueft`. (Bei ANG-2026-1301 lehnt der
  Server die Aktion fachlich ab – unbestätigte Position mit
  Confidence 0.71; vorbestehende Regel, kein Fehler dieser Runde.)
- Zellen-Edit intakt: Zahlungsbedingung der ersten Zeile geändert,
  „Änderungen speichern" → Wert per API als gespeichert verifiziert.
- Visual Filter intakt: Klick auf die Säule 2000 Winterthur
  filtert auf 1 Antrag, „Alle anzeigen" stellt die 17 Anträge
  wieder her. Alle Toolbar-Aktionen vorhanden.
- Screenshots: `~/workspace/goals/sap/hidden_files/list-readonly/`
  (01 Liste nach der Änderung, 02 nach Workflow + Edit-Test;
  00 = Baseline mit Eingabefeldern).

**Aktualisierung auf dem Mac:** `git pull`, Server neu starten,
Seite hart neu laden (Cmd+Shift+R). Kein `npm install`, kein
`cds deploy` (keine Modell-/Service-Änderung).

**Rollback-Punkt:** Commit `f23aed12` (Stand nach Abschnitt 23) —
`app/review/webapp/controller/List.controller.js` von dort
zurückholen genügt.

## 25. ALP angereichert: drei Visual Filter als Analyse-Perspektiven (2026-12-29)

**Anlass:** Vorgabe der Anwenderin (18:02 Uhr): Die drei Frontends
haben je eine Rolle – FE List Report + Object Page = Transaktion,
Freestyle = nicht-standardisierte Interaktion, ALP = Management-/
Controlling-Übersicht. Die ALP soll deshalb mehrere Aggregations-
Perspektiven und Summen zeigen, nicht nur ein Säulendiagramm.

**Gewählter Weg (kanonisches ALP-Muster):** Zusätzliche Visual
Filter in der Filterleiste. Die ALP zeigt jetzt drei Mini-Charts
mit Summen (jeweils Top-Werte, K CHF) neben dem Haupt-Chart:
- „Betrag (Summe) by Lieferant" (Balken, neu): Retail Bedarf AG 9,
  Reinigung Sauber AG 4, Druckerei PrintPlus AG 2 (K CHF)
- „Betrag (Summe) by Status" (Balken, Bestand aus §19):
  Freigegeben 7, Geprüft 4, Bestellung angelegt 4 (K CHF)
- „Betrag (Summe) by Quelle" (Balken, neu): PDF 11, Email 5,
  Photo 2 (K CHF)
Haupt-Chart „Betrag pro Filiale" (11 Filialen) und die Tabelle
„Anträge (17)" darunter bleiben unverändert; Gesamtsumme der
Seed-Daten CHF 19'075 (Summe jeder Visual-Filter-Achse).
Klick auf einen Visual-Filter-Balken + „Go" filtert Haupt-Chart
und Tabelle; Klick auf eine Säule des Haupt-Charts filtert die
Tabelle sofort (§19-Verhalten).

**Geänderte Dateien** (nur ALP):
- `app/analytics/annotations.cds` – neue Charts
  `UI.Chart #BySupplierFilter` (#Bar, Dimension supplierName) und
  `UI.Chart #BySourceFilter` (#Bar, Dimension sourceType) mit
  PresentationVariants `#BySupplierFilter` / `#BySourceFilter`
  sowie qualifizierte `Common.ValueList #VisualFilter` auf
  `supplierName` und `sourceType` (CollectionPath PurchaseRequests,
  PresentationVariantQualifier je Chart). Bestehender Status-
  Visual-Filter unverändert. (Die PresentationVariant #AlpMain
  trägt zusätzlich Text „Filiale" und '@UI.LineItem' in den
  Visualizations – aus den View-Experimenten übernommen, per
  Render verifiziert ohne Verhaltensänderung.)
- `app/analytics/webapp/manifest.json` – unter
  `SelectionFields.filterFields` zusätzlich `supplierName` und
  `sourceType` mit demselben visualFilter-Eintrag wie `status`.
- `app/analytics/webapp/Component-preload.js` – neu erzeugt.

**Verworfene Wege (empirisch, nicht wiederholen):**
1. Mehrere View-Tabs über `views.paths` mit `{key, annotationPath}`
   (List-Report-Multi-View): Die Charts rendern pro Tab (Status-,
   Lieferanten-, Quelle-Säulen und Donut, Werte korrekt), aber die
   Tabelle verschwindet vollständig (kein Tabellen-Building-Block
   in diesen Views) und eine Säulen-Selektion filtert die anderen
   Views nicht mit → Rückschritt gegenüber §19, verworfen.
2. Mehrere primary/secondary-Einträge (ALP-Hybridform) in
   `views.paths`: App bricht ab („Error while processing building
   block FilterBar – Trailing text was found in the XML").
3. Donut als Visual-Filter-Chart: FE meldet „Chart type is not
   supported for visual filters. Use a line chart or a bar chart."
   → Quelle-Visual-Filter deshalb als Balken wie die anderen.
4. KPI-Tags (`UI.KPI` + `UI.DataPoint` auf die AggregatedProperty
   + SelectionVariant): rendern in diesem Standalone-Setup
   (UI5 1.120.54, ohne Launchpad) nicht – in einer Wegwerf-Kopie
   getestet, sauber verworfen statt erzwungen. Die Summen stehen
   stattdessen in den drei Visual Filtern.

**Verifikation (Headless-Echtrender, Port 4006):**
- Start: 3 Visual Filter mit den oben genannten Werten (gegen die
  Seed-Baseline geprüft: Lieferant 9'054/3'925/2'175, Status
  6'873/4'371/3'929, Quelle 11'229/5'436/2'410 – Anzeige gerundet
  in K CHF), Haupt-Chart 11 Säulen mit korrekten Höhenverhält-
  nissen, Tabelle „Anträge (17)", keine ModuleErrors.
- Säule Filiale 2000 geklickt → Tabelle „Anträge (1)",
  ANG-2026-1325 (Winterthur, CHF 460).
- Visual Filter Lieferant „Retail Bedarf AG" + Go → „Anträge (5)".
- Visual Filter Quelle „PDF" + Go → „Anträge (8)".
- Visual Filter Status „Freigegeben" + Go → „Anträge (4)"
  (Regressionstest des Bestands-Filters).
- Regression FE-List-Report (Testkopie, Port 4007): 17 Zeilen,
  Filterfelder Lieferant/Status vorhanden, keine Fehler – die
  neuen qualifizierten Wertelisten der ALP stören die eigenen
  Suchhilfen der List-Report-App nicht.
- Screenshots: `~/workspace/goals/sap/hidden_files/alp-enrich/`
  (01 drei Visual Filter, 02 Klick Filiale 2000, 03 Klick
  Lieferant-Visual-Filter, 04 Klick Quelle-Visual-Filter,
  05 List-Report-Regression).

**Aktualisierung auf dem Mac:** `git pull`, Server neu starten,
Seite hart neu laden (Cmd+Shift+R). Kein `npm install`, kein
`cds deploy` (nur Annotationen und Manifest geändert).

**Rollback-Punkt:** Commit `e6080e17` (Stand nach Abschnitt 24) —
die drei ALP-Dateien von dort zurückholen genügt.

---

## 26. Launchpad-Startseite als vierter Einstieg (2026-12-29)

**Anlass:** Vorgabe der Anwenderin (18:51 Uhr): ein gemeinsames
Hauptmenü für die drei Frontends – eine Startseite mit drei
Modulen (List / UI5 / Analytic), Klick führt in die jeweilige App.

**Neu:** `app/home/webapp/index.html` – eine rein statische Seite
(kein UI5-Bootstrap, kein Service-/Modell-Eingriff). CAP liefert
den `app/`-Ordner statisch aus, die Seite braucht keine Konfigu-
ration. **URL: <http://localhost:4004/home/webapp/index.html>**

**Aufbau (Fiori-Launchpad-Anmutung, Horizon-hell):**
- Shellbar-Zeile „Scan-to-PO" + Hinweis auf den CAP-Service
- Titel „Scan-to-PO – Startseite", Untertitel „Ein Fundament,
  drei Fronten", ein erklärender Satz zum gemeinsamen Backend
- Summenzeile aus der Seed-Baseline: **17 Anträge · CHF 19'075
  Gesamtvolumen · 11 Filialen** (keine neuen Zahlen erfunden)
- Drei ganzflächig klickbare Kacheln (schmaler Viewport: unter-
  einander gestapelt):
  1. **List Report** – Verwaltung · Sachbearbeitung (Fiori
     Elements), Fußzeile „Prüfen → Freigeben → Bestellung"
  2. **UI5 Freestyle** – Operative Front (handgebautes UI5),
     Fußzeile „Erfassen → Bearbeiten → Rückfragen"
  3. **Analytical List Page** – Management · Controlling (nur
     lesend), KPI-Fußzeile „17 Anträge · CHF 19'075"
- Fußnote mit der ehrlichen Einordnung: Extraktion und BAPI
  simuliert, produktiv DOX bzw. API_PURCHASEORDER_PROCESS_SRV.

**Link-Lektion (empirisch):** Die Kacheln verlinken relativ mit
`../../<app>/webapp/index.html`. Ein einfaches `../` reicht
**nicht**: Die Seite liegt unter `/home/webapp/`, ein `../`
landet in `/home/` → 404 („Cannot GET /home/review/..."), im
Headless-Test so aufgetreten und korrigiert. Mit `../../` stimmt
die Geschwister-Struktur lokal (cds-serve) und entspricht dem
AppRouter-Muster (`^/<app>/(.*)$`-Routen auf gleicher Ebene).

**Verifikation (Headless-Echtrender, Port 4009, Proxy-CDN):**
- Startseite rendert (Desktop + schmal gestapelt), drei Kacheln
  mit korrekten hrefs.
- Kachel „UI5 Freestyle" → Review-App wie ausgeliefert: Visual
  Filter (Standardblau) + Grid „Anträge (17)", keine ModuleErrors.
- Kachel „Analytical List Page" → ALP wie ausgeliefert: drei
  Visual Filter (9/4/2, 7/4/4, 11/5/2 K CHF), Haupt-Chart
  „Betrag pro Filiale" (11 Säulen), Tabelle „Anträge (17)".
- Kachel „List Report" → FE-App: In der Sandbox bleibt der
  bekannte CDN-Artefakt (§19/§22): Die FE-App bootet UI5
  **1.120.0**, deren Core-Dateien der Sandbox-Proxy blockt
  (ERR_BLOCKED_BY_ORB → ModuleError, weiße Seite). Deshalb wie
  in §19/§22 mit einer Wegwerf-Kopie auf 1.120.54 verifiziert:
  Klick ab Startseite → List Report rendert vollständig
  („Anträge (17)", alle 17 Zeilen mit ANG-2026-Nummern, Filter
  Lieferant/Status/Filiale/Quelle, Aktionen inkl. „E-Mail
  senden"), keine ModuleErrors. Ausgelieferte Dateien dabei
  unverändert; auf dem Mac der Anwenderin läuft die FE-App
  (dort kein Proxy-Artefakt).
- Die übrigen Konsolenmeldungen (LrepConnector-404, FE-Hinweis
  zur sourceType-ValueList aus §22, sap/chart-messages-404 der
  ALP) sind Bestand und nicht durch die Startseite verursacht.
- Screenshots: `~/workspace/goals/sap/hidden_files/launchpad/`
  (01 Startseite, 02 Startseite schmal, 03 FE-Liste aus der
  1.120.54-Testkopie, 04 Freestyle, 05 ALP).

**Offen (Bestand, nicht diese Runde):** `mta.yaml`/`approuter`
führen bisher nur review + fiori-elements als HTML5-Module;
home (und analytics, vgl. §19) bräuchten für ein BTP-Deployment
je ein eigenes Modul + Route – beim Deployment-Packaging
nachziehen, relative Links bleiben dann gültig.

**Aktualisierung auf dem Mac:** `git pull`, Server neu starten,
Seite hart neu laden (Cmd+Shift+R). Kein `npm install`, kein
`cds deploy` (nur eine neue statische Datei).

**Rollback-Punkt:** Commit `3b22310c` (Stand nach Abschnitt 25) —
Ordner `app/home/` löschen genügt.

## 27. Freestyle-Liste: Betrag wieder editierbar (2026-12-29)

**Anlass:** Die Anwenderin hat um 19:56 Uhr einen Screenshot der
Betrag-Spalte geschickt und angeordnet: „改成edit" (Betrag wieder
editierbar machen). Das ist eine bewusste Einzel-Korrektur zu
Abschnitt 24 – nur diese eine Spalte wird zurückgenommen, die
übrigen acht Nur-Lesen-Spalten bleiben wie in §24 festgelegt.

**Geänderte Datei** (nur Freestyle-App):
- `app/review/webapp/controller/List.controller.js` –
  `totalAmount` aus `_readOnlyProps` entfernt (mit erklärendem
  Kommentar an der Stelle), der Kopfkommentar der Nur-Lesen-Logik
  entsprechend angepasst. Dadurch ersetzt `_applyReadOnlyColumns`
  das SmartTable-Template der Betrag-Spalte nicht mehr; sie rendert
  wieder das ursprüngliche `sap.m.Input` mit derselben Bindung und
  Formatierung wie vor §24. Kein Eingriff in Service, Datenmodell
  oder Annotationen; Detailseite (Positionen Menge/Einzelpreis)
  unverändert.

**Stand der Liste danach:**
- Editierbar: `totalAmount` Betrag (Input), `paymentTerms`
  Zahlungsbedingung (Input), `quoteDate` Angebotsdatum
  (DatePicker) – inkl. „Änderungen speichern/verwerfen".
- Nur lesend (unverändert §24): Antragsnummer, Lieferantennr.,
  Lieferant, Filialnr., Filiale, Status, Quelle, PO-Nummer
  (jeweils `sap.m.Text`).

**Verifikation** (Headless-Chrome/chrome-headless-shell, echter
Render gegen eine DB-Kopie auf Port 4011; 24 Einzelprüfungen,
alle bestanden, keine ModuleErrors):
- Spalten-Templates per Control-Tree: Betrag `sap.m.Input`, die
  acht §24-Spalten `sap.m.Text`, Zahlungsbedingung `sap.m.Input`,
  Angebotsdatum `sap.m.DatePicker`. Erste Zeile (ANG-2026-1301):
  Betrag-Zelle ist ein gerendertes Input mit Wert „1,312.00",
  Lieferantennr.-Zelle reiner Text „100001".
- Edit Ende-zu-Ende: Betrag der ersten Zeile per Tastatur von
  1,312.00 auf 1,400.50 geändert → Pending Change im V2-Modell →
  „Änderungen speichern" (echter Mausklick) → Toast „Änderungen
  gespeichert." → per API zurückgelesen: `totalAmount = 1400.5`.
- **Bestandsverhalten (nicht angefasst, nur festgestellt):** Der
  Speichern-Lauf nummeriert den Antrag wie bisher um
  (ANG-2026-1301 → ANG-2026-1328) und setzt die Quelle auf
  „Manuell" – dasselbe Verhalten wie bei jeder anderen
  Zellen-Editierung seit der SmartTable-Migration.
- Nur-Lesen-Gegenprobe: Klick in die Lieferantennr.-Zelle +
  Tippen verändert nichts, Zelle bleibt reiner Text ohne Input.
- Regressionen: Visual Filter Säule 2000 (Winterthur) → 1 Antrag,
  „Alle anzeigen" → wieder 17 Anträge; alle Toolbar-Aktionen
  vorhanden (u. a. Als geprüft markieren / Freigeben /
  Bestellung anlegen / Änderungen speichern / verwerfen).
- Screenshots: `~/workspace/goals/sap/hidden_files/list-betrag-edit/`
  (01 Liste mit editierbarem Betrag, 02 nach Speichern).

**Aktualisierung auf dem Mac:** `git pull`, Server neu starten,
Seite hart neu laden (Cmd+Shift+R). Kein `npm install`, kein
`cds deploy` (keine Modell-/Service-Änderung).

**Rollback-Punkt:** Commit `521224c8` (Stand nach Abschnitt 26) —
`app/review/webapp/controller/List.controller.js` von dort
zurückholen genügt.

---

## 28. Root-URL leitet auf die Launchpad-Startseite um (2026-12-29)

**Anlass:** Die Anwenderin hat um 22:23 Uhr einen Screenshot der
Root-URL (`https://scan-to-po.onrender.com/`) geschickt: Dort stand
immer noch die dunkelblaue Standard-Seite „Welcome to @sap/cds
Server" mit der Liste der Web Applications und Service Endpoints –
das neu gestaltete Launchpad (§26/Restyle) hängt nur unter
`/home/webapp/index.html`, die Haustür `/` zeigte weiter die
CDS-Standardseite („es hat sich nichts geändert").

**Änderung** (genau eine neue Datei, sonst nichts angefasst):
- `app/index.html` (neu, im `app/`-Ordner neben `home`, `review`,
  `fiori-elements`, `analytics`): CAP liefert eine eigene
  `./app/index.html` an der Root-URL anstelle der generierten
  Welcome-Page aus (die Standardseite selbst verweist auf diese
  Möglichkeit: „You can replace it with a custom ./app/index.html").
  Die Seite leitet sofort auf `/home/webapp/index.html` um:
  Meta-Refresh (0 Sekunden) plus `window.location.replace(...)`
  als JavaScript-Absicherung (ersetzt den Historien-Eintrag, damit
  der Zurück-Button nicht in der Weiterleitung landet). Für den
  Fall, dass eine Weiterleitung blockiert wird, zeigt die Seite
  einen markierten Fallback: Pflaumen-Hintergrund `#3D1745`,
  Elfenbein-Text, Titel „Scan-to-PO" und ein Button „Zum
  Startbereich" auf `/home/webapp/index.html`. Keine Abhängigkeiten,
  kein Build-Schritt.

**Verifikation lokal** (Server auf Port 4004):
- `GET /` → HTTP 200 mit der neuen Weiterleitungsseite (Meta-Refresh
  + `location.replace` + Fallback-Link im Body); der String
  „Welcome to @sap/cds" kommt nicht mehr vor.
- `GET /home/webapp/index.html` → HTTP 200 (Startseite, Ziel der
  Weiterleitung).

**Live (Render):** Nach dem Push deployt Render automatisch neu;
die Root-URL liefert danach dieselbe Weiterleitungsseite und landet
auf der neuen Startseite (per `curl` geprüft, siehe Commit unten).

**Aktualisierung auf dem Mac:** `git pull`, Server neu starten,
Root-URL hart neu laden. Kein `npm install`, kein `cds deploy`
(keine Modell-/Service-Änderung).

**Rollback:** `app/index.html` löschen genügt – CAP fällt dann auf
die generierte Welcome-Page zurück.
