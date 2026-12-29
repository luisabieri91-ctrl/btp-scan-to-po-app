# Analytics-App (Analytical List Page)

Drittes Frontend auf demselben CAP-Service: eine **Analytical List
Page** (Fiori Elements) — oben das Säulenchart „Betrag pro Filiale",
darunter die Antragstabelle. Ein Klick auf eine Säule filtert die
Tabelle auf diese Filiale; in der Filterleiste liegt zusätzlich ein
**Visual Filter** „Betrag pro Status" (Balkenchart). Rein
annotierungsgetrieben (`annotations.cds`), kein eigener View-/
Controller-Code.

## Lokal öffnen

Im Projektroot `npm start`, dann:
**http://localhost:4004/analytics/webapp/index.html**

Kein `cds deploy` und kein `npm install` nötig (keine Modelländerung,
keine neuen Abhängigkeiten) — Server-Neustart genügt, damit
`srv/index.cds` die neuen Annotationen lädt.

## Warum startet diese App mit UI5 1.120.54?

Die FE-Makros laden für Charts die Bibliothek **sap.chart**. Das
öffentliche UI5-CDN liefert sap.chart für **1.120.0 nicht** aus
(404 auf den Einzeldateien → ModuleError → weiße Seite; genau daran
scheiterte der frühere Donut in der List-Report-App, s.
`LOCAL_RUN.md` §9). Für **1.120.54** liefert das CDN die
sap.chart-Dateien aus (per HTTP-Check verifiziert) — deshalb bootet
diese App, wie die Freestyle-App, mit 1.120.54. Die List-Report-App
bleibt unverändert auf 1.120.0 (sie nutzt keine Charts).

## Annotationen (Kurzfassung)

- `Analytics.AggregatedProperty #TotalAmountSum` — Summe über
  `totalAmount`; OData V4 will für FE-Charts eine **DynamicMeasure**
  auf eine solche AggregatedProperty (feste Measure geht nicht).
- `UI.Chart #ByPlant` — Säulen, Dimension `plant`, DynamicMeasure
  `#TotalAmountSum`. Serverseitig läuft das als
  `$apply=groupby((plant),aggregate(totalAmount with sum as …))`.
- `UI.PresentationVariant #AlpMain` — wird im Manifest als primäre
  (Chart) und sekundäre (Tabelle) Sicht referenziert,
  `defaultPath: "both"`. Die Tabelle nutzt das qualifier-lose
  `@UI.LineItem` der List-Report-App (gleiche Spalten).
- Visual Filter: `UI.Chart #ByStatus` (Balken, Dimension `status`) +
  `UI.PresentationVariant #ByStatus` + qualifizierte Werteliste
  `Common.ValueList #VisualFilter` auf dem Feld `status`; das Manifest
  aktiviert ihn unter `SelectionFields.filterFields.status.visualFilter`
  (`initialLayout: "Visual"` — die Filterleiste startet im Chart-Modus).
  Das Balkenchart des Visual Filters zeigt systembedingt die Top-3-
  Statuswerte.
- Alle ALP-Annotationen tragen Qualifier, damit die List-Report-App
  unverändert bleibt; `Aggregation.ApplySupported` (Gruppierbarkeit
  von `plant`/`status`, Aggregierbarkeit von `totalAmount`) stammt
  weiterhin aus `app/fiori-elements/annotations.cds`.

Details und Verifikation: `LOCAL_RUN.md` §19.
