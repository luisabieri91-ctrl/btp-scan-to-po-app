# Fiori-Elements-App (List Report + Object Page)

Generierte Fiori-Elements-Oberfläche zum Scan-to-PO-Service — dieselben
Daten und dieselbe Geschäftslogik wie die Freestyle-App in
`app/review/`, aber vollständig annotierungsgetrieben: Die App enthält
keinen eigenen View- oder Controller-Code, nur `webapp/manifest.json`,
`webapp/Component.js`, `webapp/index.html` und die Annotationen in
`annotations.cds`.

## Lokal öffnen

Im Projektroot:

```bash
npx cds deploy --to sqlite:db.sqlite
npm start
```

Dann: **http://localhost:4004/fiori-elements/webapp/index.html**

## Was die App zeigt

- **List Report** über `ScanToPoService.PurchaseRequests`: Lieferant,
  Lieferantennr. (Kreditor-Nr. aus `supplierId`), Angebotsnummer, Filiale,
  Filialnr. (Werk aus `plant`), Betrag (Währung), Status mit Kritikalität,
  Quelle, PO-Nummer; Filter und Suchhilfen (Lieferant, Filiale).
- **Object Page** mit Kopf-Feldgruppe und Positionen-Tabelle.
- **Aktionen** „Als geprüft markieren", „Freigeben", „Bestellung
  anlegen" — als gebundene Aktionen (`markReviewedBound`,
  `releaseBound`, `createPurchaseOrderBound`) auf der Entität; sie
  delegieren auf dieselbe Service-Logik wie die ungebundenen Aktionen
  der Freestyle-App, inklusive Rollenprüfung und Funktionstrennung.

## Benutzerkontext

Ohne echten Login übergibt Fiori Elements den Demo-Benutzer als
Aktionsparameter `userId` (Eingabedialog beim Auslösen der Aktion):
`USER01` Erfasser, `USER02` Prüfer, `USER03` Freigeber, `USER04`
Einkäufer. Die Vier-Augen-Regeln werden serverseitig durchgesetzt —
z. B. wird „Als geprüft markieren" mit `USER01` (Erfasser des Antrags)
abgelehnt.

## Nicht enthalten (nur Freestyle-App)

Demo-Benutzer-Umschalter, Beispiel-/Upload-Dialog und das
Mock-E-Mail-Postfach. Details: siehe `LOCAL_RUN.md`, Abschnitt 9.

## Warum kein Donut-Chart in dieser App?

Die FE-Version hatte zunächst einen Analytical-Donut per `@UI.Chart`.
Die Fiori-Elements-Makros laden dafür die Bibliothek **sap.chart** —
und genau die liefert das öffentliche UI5-CDN (ui5.sap.com) für die
hier verwendete Version 1.120.0 nicht aus: Im Browser schlug das
Laden von `sap/chart/library-preload.json` mit 404 fehl, der
ModuleError in `sap/fe/macros` (loadChart) ließ die ganze App weiß.
Das Chart wurde deshalb entfernt; die FE-App ist jetzt ein reiner
List Report + Object Page. Der Donut existiert weiterhin in der
Freestyle-App — dort als `sap.suite.ui.microchart.InteractiveDonutChart`,
und diese Bibliothek wird vom CDN ausgeliefert.

## Weissseiten-Fix (Standalone-Betrieb)

Drei Verdrahtungs-Details, ohne die die App im Browser weiss bleibt
(per Headless-Render nachgewiesen, Details in `LOCAL_RUN.md` §9):
die `index.html` braucht das Full-Height-CSS
(`html, body, body > div, #container, #container-uiarea { height: 100%; }`,
sonst kollabiert die DynamicPage auf Höhe 0); das Manifest braucht
`initialLoad: true` in den List-Report-`settings` plus die Navigation
mit Entity-Set-Schlüssel; und es liegt ein echtes, mit
`ui5 build preload` generiertes `Component-preload.js` im Webapp-Ordner
(bei Manifest-Änderungen neu generieren).
