# Drei Fronten, ein Fundament — die drei Bedienmuster im Detail

Scan-to-PO hat **drei Frontends auf einem Backend**. Das ist kein
Technik-Selbstzweck: Im Einkauf arbeiten drei Rollen mit denselben
Anträgen, aber mit völlig unterschiedlicher Arbeit —

- die **Verwaltung / Sachbearbeitung** prüft und gibt frei (viele
  Vorgänge, immer gleich, revisionssicher),
- die **operative Front** erfasst und korrigiert (Angebote kommen als
  PDF, Foto oder E-Mail herein, Rückfragen inklusive),
- das **Management / Controlling** will nur sehen, wo es klemmt
  (Summen, Verteilungen, Auffälligkeiten — keine Bearbeitung).

Jede dieser Arbeiten bekommt die Oberfläche, die zu ihr passt. Was
alle drei teilen, steht im gemeinsamen Fundament; was sie
unterscheidet, steht in den drei Abschnitten danach. Die Kurzfassung
mit Vergleichstabelle steht im [README](../README.md#architektur-ein-fundament-drei-fronten),
die vollständige Bedien- und Technik-Dokumentation in
[`LOCAL_RUN.md`](../LOCAL_RUN.md).

---

## Das gemeinsame Fundament

| Baustein | Stand |
|---|---|
| Backend | SAP CAP (Node.js / CDS), Service `ScanToPoService` |
| Endpunkte | OData V4 `/odata/v4/scan-to-po` · OData V2 `/odata/v2/scan-to-po` (V2-Adapter, für die SmartTable der Freestyle-App) |
| Datenmodell | `PurchaseRequests`, `PurchaseRequestItems`, `PurchaseOrders` (mit Positionen und RETURN-Zeilen), `SourceDocuments` (Original-Belege), `SentEmails` (Demo-Postausgang), `DemoUsers` |
| Datenbank | SQLite lokal (Seed-CSVs in `db/data`); SAP HANA Cloud im Produktiv-Profil — nur Konfiguration |
| Statuskette | `Entwurf → Geprüft → Freigegeben → Bestellung angelegt`; eine Bestellung kann **nur** aus `Freigegeben` entstehen |
| Regeln | Serverseitig erzwungen (nicht im UI): Funktionstrennung / Vier-Augen-Prinzip (Erfasser ≠ Prüfer ≠ Freigeber), 15-teiliger Ausnahme-Katalog bei der Bestellanlage, Datei-Guard für Uploads (Magic Bytes, max. 10 MB) |
| Externe Systeme | Als Mocks mit echten Schnittstellen-Formen: Dokumenten-Extraktion (`srv/mock-dox.js` → Ziel SAP DOX), Bestellanlage (`srv/mock-po.js`, BAPI-förmige Payload + RETURN → Ziel `API_PURCHASEORDER_PROCESS_SRV`), Stammdaten (`srv/mock-masterdata.js` → Ziel freigegebene S/4-APIs), E-Mail (simuliertes Postfach + Demo-Postausgang → Ziel Integration Suite / SMTP) |

Konsequenz: Ein Antrag, der in einer Front angelegt wurde, ist in
den beiden anderen sofort sichtbar — mit demselben Status, denselben
Positionen und derselben Historie. Die Regeln kann keine Front
umgehen, weil sie nicht in den Fronten leben.

---

## Front 1 · Fiori Elements — Verwaltung / Sachbearbeitung

**Für wen:** Prüfer, Freigeber und Einkäufer im Tagesgeschäft.
**Szenario:** Viele Anträge, immer derselbe Ablauf, jede Entscheidung
muss nachvollziehbar sein. Dafür ist die generierte Standard-App die
richtige Form: keine Sonderwege, keine versteckten Funktionen, neue
Kollegen finden sich ohne Einarbeitung zurecht.

**Aufbau** (`app/fiori-elements/`, rein aus
`annotations.cds` generiert — kein eigener View-/Controller-Code,
Ausnahme: die Controller Extension für die E-Mail-Action):

- **List Report** mit den Spalten Lieferantennr., Lieferant,
  Angebotsnummer, Filialnr., Filiale, Betrag, Status (mit
  Kritikalität), Quelle, PO-Nummer.
- **Vier Selektionsfelder** in der Filterleiste — Lieferant, Status,
  Filiale und Quelle, mit Suchhilfen bzw. fester Werteliste
  (Details: `LOCAL_RUN.md` §22).
- **Object Page** mit Antragsdaten, Positionen und — sobald eine
  Bestellung existiert — dem Abschnitt „Bestellung
  (BAPI_PO_CREATE1)" mit Kopfdaten, Positionen und RETURN-Tabelle.
- **Custom Action „E-Mail senden"** in der Listen-Toolbar (dieselbe
  Rückfrage-Funktion wie in Front 2, §18 in `LOCAL_RUN.md`).

**Ablauf (Transaktionsfluss):**

1. Liste öffnen, über die Selektionsfelder eingrenzen (z. B.
   Status = Geprüft).
2. Antrag öffnen; Positionen prüfen. Positionen mit
   Extraktionssicherheit < 0.80 sind markiert und müssen einzeln
   bestätigt werden.
3. „Als geprüft markieren" (nur Prüfer, Erfasser ≠ Prüfer).
4. „Freigeben" (nur Freigeber, Prüfer ≠ Freigeber) — die Freigabe
   ist das kontrollierte Gate der Kette.
5. „Bestellung anlegen" (ab Freigegeben für jeden Benutzer): Der
   Service läuft den 15-teiligen Ausnahme-Katalog; Fehler (Typ E)
   blockieren mit Meldung, Warnungen (Typ W) werden angezeigt; bei
   Erfolg steht die Bestellnummer samt RETURN-Tabelle auf der
   Object Page.

Da es lokal kein echtes Login gibt, fragt Fiori Elements bei jeder
Aktion den Demo-Benutzer (`USER01`–`USER04`) als Parameter ab; die
Rollenprüfung passiert serverseitig. Im Produktiv-Profil kommt die
Identität aus dem JWT (XSUAA), die Regeln bleiben gleich.

**Bewusst nicht in dieser Front:** die Erfassung. Upload, Foto,
Beispiele und das E-Mail-Postfach gibt es nur in Front 2 — die
Verwaltungs-App ist der Prüf- und Freigabe-Arbeitsplatz, nicht die
Eingangstür.

---

## Front 2 · Freestyle UI5 — Operative Front

**Für wen:** Die Erfasser und Sachbearbeiter, bei denen die
Angebote tatsächlich ankommen.
**Szenario:** Unstrukturierte Eingänge (PDF, Papierfoto, E-Mail),
Korrekturen an extrahierten Werten, Rückfragen an Lieferanten. Das
passt in kein generiertes Standard-Layout — deshalb handgebaut,
aber im selben Fiori-/Horizon-Erscheinungsbild wie Front 1.

**Aufbau** (`app/review/webapp/`):

- **Liste:** SmartFilterBar + SmartTable (Grid Table) über dem
  OData-V2-Endpunkt, darüber der **Visual Filter** — ein
  Säulenchart „Betrag pro Filiale" aus serverseitiger
  `$apply`-Aggregation; ein Klick auf eine Säule filtert die
  Tabelle auf diese Filiale. Demo-Benutzer-Umschalter in der
  Kopfzeile; die drei Workflow-Aktionen laufen auch als
  Massen-Aktionen über die Auswahl.
- **Detailseite** (Object-Page-Layout, OData V4): Kopfkennzahlen,
  Original-Beleg (die hochgeladene Datei ist wieder abrufbar),
  Antragsdaten, Positionen, Aktionen, Ablauf/Historie inkl.
  „Gesendete Rückfragen".
- **Postfach-View:** simuliertes Einkaufs-Postfach; Mails mit
  Angebot werden per Klick importiert, Mails ohne Angebot und
  Doppel-Importe lehnt der Service ab.

**Ablauf (Front-Fluss):**

1. **Erfassen:** PDF hochladen, Foto aufnehmen (mehrere Fotos
   werden serverseitig zu einer PDF gemerged), Beispiel wählen
   oder Mail importieren. Vor der Extraktion prüft der Datei-Guard
   Typ (Magic Bytes) und Grösse (max. 10 MB); abgelehnte Dateien
   hinterlassen keinen Antrag.
2. **Extrahieren:** Der Extraktions-Mock füllt Kopf und Positionen
   inkl. Konfidenzen; der neue Antrag erscheint mit NEU-Markierung
   in der Liste.
3. **Korrigieren:** Im Detail lassen sich Positionen im Status
   `Entwurf` direkt in der Zelle ändern (Menge, Einzelpreis);
   gespeichert wird über die Aktion `correctItems` — der Server
   rechnet Summen nach und prüft u. a. die Verpackungseinheit.
4. **Rückfrage stellen:** Aus dem Detail heraus eine E-Mail an den
   Lieferanten (oder Kollegen) formulieren; das System hängt auf
   Wunsch ein serverseitig erzeugtes **PDF-Dossier** und/oder eine
   **Excel-Datei** an. Die Mail landet im Demo-Postausgang
   (`SentEmails`) und ist im Verlauf des Antrags sichtbar —
   produktiv wäre das der SMTP-/Integration-Suite-Versand.
5. **Weiter im Workflow:** Prüfen, Freigeben und Bestellung anlegen
   funktionieren hier exakt wie in Front 1 (dieselben Aktionen,
   dieselben Regeln) — die Front ist eine zusätzliche Tür in
   denselben Prozess, keine zweite Logik.

**Technik-Notizen:** Die SmartTable braucht ein OData-V2-Modell
(daher der V2-Adapter auf demselben Service; Detail und Aktionen
laufen weiter über V4). Die App startet mit UI5 1.120.54, weil die
SmartTable ein Modul braucht, das im öffentlichen 1.120.0-CDN
fehlt (`LOCAL_RUN.md` §12/§13).

---

## Front 3 · Analytical List Page — Management / Controlling

**Für wen:** Einkaufsleitung und Controlling.
**Szenario:** Kein einzelner Antrag interessiert, sondern das
Gesamtbild: Wie viel Geld hängt in welchem Status? Welche Filiale
sticht heraus? Wo sammeln sich die blockierten Fälle? Die ALP
beantwortet das auf einen Blick — und erlaubt bewusst **keine**
Bearbeitung.

**Aufbau** (`app/analytics/`, Fiori Elements, Annotationen mit
eigenen Qualifiern in `annotations.cds`, damit die List-Report-App
unberührt bleibt):

- **Säulenchart „Betrag pro Filiale"** über der Tabelle
  (Dimension `plant`, Summe über `totalAmount`, serverseitiges
  `$apply`; dieselben Werte wie der Visual Filter in Front 2).
- **Visual Filter „Betrag pro Status"** in der Filterleiste
  (Balkenchart; zeigt systembedingt die Top-3-Statuswerte).
- **Tabelle** darunter mit denselben Antragsspalten wie der List
  Report (ResponsiveTable mit den 17 Detailzeilen).

**Ablauf (Analyse-Fluss):**

1. ALP öffnen — Chart und Tabelle zeigen den Gesamtbestand
   (Seed-Basis: 17 Anträge, CHF 19'075 über 11 Filialen).
2. Im Chart die Verteilung lesen: Welche Filiale trägt die grösste
   Summe, welcher Status dominiert?
3. Eine Säule anklicken — die Tabelle filtert auf genau diese
   Filiale; so wird aus der Auffälligkeit eine konkrete Liste.
4. Ergebnis zur Kenntnis nehmen oder an die Sachbearbeitung
   weitergeben. **Bearbeitet wird in Front 1 oder 2** — die ALP
   hat keine Aktionen und keine Detail-Navigation; das ist
   Absicht, kein fehlendes Feature (im Launchpad wäre das der
   Absprung per Intent-Navigation in die Transaktions-App).

**Technik-Notizen:** Die ALP ist in Fiori Elements V4 eine
List-Report-Variante; primäre und sekundäre Sicht zeigen auf
dieselbe PresentationVariant (`defaultPath: "both"` → Chart und
Tabelle verknüpft). FE-Charts brauchen eine **DynamicMeasure** auf
einer AggregatedProperty. Die App startet mit UI5 1.120.54, weil
die Chart-Bibliothek `sap.chart` im öffentlichen 1.120.0-CDN nicht
ausgeliefert wird (`LOCAL_RUN.md` §9/§19). Die ALP ist noch nicht
im `mta.yaml` verdrahtet — ein BTP-Deployment der ALP wäre ein
eigener Schritt.

---

## Vergleich auf einen Blick

| | Front 1 · Fiori Elements | Front 2 · Freestyle UI5 | Front 3 · ALP |
|---|---|---|---|
| **Rolle** | Verwaltung / Sachbearbeitung | Operative Front | Management / Controlling |
| **Floorplan** | List Report + Object Page | SmartTable-Liste + Object-Page-Detail | Chart + Tabelle |
| **Hauptarbeit** | Prüfen, Freigeben, Bestellung anlegen | Erfassen, Korrigieren, Rückfragen | Beobachten, Auffälligkeiten finden |
| **Stärke** | Standard, generiert, wartungsarm | Nicht-Standard-Interaktion (Foto, Chart in der Liste, Anhänge) | Aggregation und Überblick ohne Ablenkung |
| **Grenze** | Kein Erfassungs-Einstieg | Handgebaut = eigener Pflegeaufwand | Keine Bearbeitung, keine Detail-Navigation |
| **Endpunkt** | OData V4 | OData V2 (Liste) + V4 (Detail/Aktionen) | OData V4 (`$apply`) |
| **UI5-Version** | 1.120.0 | 1.120.54 | 1.120.54 |

Alle Angaben beschreiben den lokalen Prototyp-Stand. Extraktion
und Bestellanlage laufen gegen Mocks; das Produktiv-Zielbild steht
in `LOCAL_RUN.md` §7.
