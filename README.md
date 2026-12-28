# Scan-to-PO App (CAP / Node.js) — Projektgerüst

Mitarbeitende laden ein Lieferanten-PDF (Angebot / Auftragsbestätigung) hoch
**oder fotografieren den Beleg mit dem Handy** (zwei Eingänge, F1/F1a:
Fotos werden in Aufnahmereihenfolge zu einer PDF gemerged, F1c), die Felder
werden extrahiert, im Fiori-UI geprüft/korrigiert und daraus eine
SAP-Bestellung angelegt.

**Ehrlicher Stand:** Dies ist ein **lokales Gerüst**. Extraktion und PO-Anlage
laufen gegen **Mocks**, weil aktuell **kein SAP-System und kein BTP-Account**
zur Verfügung steht. Die Schnittstellen sind gegen die echten Verträge gebaut
(DOX bzw. `API_PURCHASEORDER_PROCESS_SRV`), der Umstieg ist Konfiguration,
kein Umbau. Anforderungen & Konzept: `../../goals/sap/files/btp-scan-to-po/anforderungen.md`.

## Struktur

```
db/schema.cds            PurchaseRequests / PurchaseRequestItems, Status-Enum
srv/service.cds          OData-V4-Service + Actions (upload/mark/release/createPO)
srv/service.js           Validierung (F7), Statusfluss (F8), Idempotenz (F11)
srv/mock-dox.js          Mock fuer Document Information Extraction (Dummy-Daten)
srv/mock-po.js           Mock fuer API_PURCHASEORDER_PROCESS_SRV, baut echten Payload
app/review/webapp/       Fiori-Review-UI (Platzhalter: Liste + Detail links PDF / rechts Felder)
examples/                Beispiel-Payload, wie ihn der Mock ans S/4-API senden wuerde
xs-security.json         Rollen Employee / Purchaser (Platzhalter)
mta.yaml                 Deployment-Platzhalter fuer BTP Trial (CF)
```

## Lokal starten

```bash
npm install
npx cds deploy --to sqlite:db.sqlite   # inkl. db/data Beispielzeile
npm start                              # http://localhost:4004
```

Test-Aufrufe (IDs aus der Liste holen: `GET /odata/v4/scan-to-po/PurchaseRequests`):

```bash
# 1) Antrag anlegen
curl -X POST localhost:4004/odata/v4/scan-to-po/PurchaseRequests \
  -H 'Content-Type: application/json' -d '{"supplierName":"Platzhalter"}'
# 2) Mock-Extraktion – Eingang 1: PDF-Upload
curl -X POST localhost:4004/odata/v4/scan-to-po/uploadAndExtract \
  -H 'Content-Type: application/json' -d '{"requestID":"<ID>","fileName":"Angebot_LieferantA.pdf","sourceType":"PDF","pageCount":2}'
# 2b) Mock-Extraktion – Eingang 2: Foto-Aufnahme (3 Fotos -> Merge zu PDF)
curl -X POST localhost:4004/odata/v4/scan-to-po/uploadAndExtract \
  -H 'Content-Type: application/json' -d '{"requestID":"<ID>","fileName":"IMG_0815.jpg","sourceType":"Photo","pageCount":3}'
# 3) Pruefen -> Freigeben -> PO anlegen (Mock, gibt 4500000123 zurueck)
curl -X POST localhost:4004/odata/v4/scan-to-po/markReviewed  -d '{"requestID":"<ID>"}' -H 'Content-Type: application/json'
curl -X POST localhost:4004/odata/v4/scan-to-po/release       -d '{"requestID":"<ID>"}' -H 'Content-Type: application/json'
curl -X POST localhost:4004/odata/v4/scan-to-po/createPurchaseOrder -d '{"requestID":"<ID>"}' -H 'Content-Type: application/json'
```

Fehlerpfad testen: Lieferantenname mit „gesperrt" anlegen → PO-Anlage liefert
Status `Fehler` mit Mock-Return-Nachricht. Zweiter `createPurchaseOrder`-Aufruf
auf derselben Anfrage legt **nicht** doppelt an (Idempotenz).

## Auf BTP Trial deployen (wenn ein Trial-Account vorhanden ist)

> Noch **nicht** ausgeführt – es liegt kein BTP-Account vor. Schritte zum
> späteren Ausführen (Trial = 90 Tage, nur Lernen/Demo, keine Produktion):

1. Trial-Account auf <https://account.hanatrial.ondemand.com> anlegen,
   Subaccount + Cloud-Foundry-Environment aktivieren, `cf login` (API-Endpoint
   der Trial-Region, z. B. `https://api.cf.eu10.hana.ondemand.com`).
2. Optional HANA Cloud Trial instanziieren — oder fürs Gerüst SQLite belassen
   (`.cdsrc.json`: db kind `sqlite`), dann `mta.yaml`-Ressource `scan-to-po-db`
   entfernen.
3. DOX-Service instanziieren (Marketplace → *Document Information Extraction*,
   Free/Trial-Plan), Service-Key erzeugen; Zugangsdaten als User-Provided
   Service / `.env` hinterlegen und `srv/mock-dox.js` durch echten
   REST-Aufruf ersetzen (Job anlegen → pollen → Ergebnis-JSON mappen).
4. XSUAA-Instanz aus `xs-security.json` wird per `mta.yaml` mitdeployt;
   Rollen im Cockpit zuweisen (Employee / Purchaser).
5. Bauen & deployen:
   ```bash
   npm i -g mbt
   mbt build -t gen --mtar mta.tar
   cf deploy gen/mta.tar
   ```
   Trial-Quota ist klein: App-Speicher 256M (in `mta.yaml` gesetzt),
   App nach Tests ggf. `cf stop` (CF-Apps schlafen sonst nicht von selbst).
6. **Echt-Anbindung S/4 (später):** Destination `S4_PO_API` anlegen
   (URL des S/4-Systems, OData V2, `API_PURCHASEORDER_PROCESS_SRV`),
   in `srv/mock-po.js` den Mock durch einen HTTP-Aufruf an diese Destination
   ersetzen — Payload (`buildPayload`) und Aufrufer bleiben unverändert.
   Lieferanten-Check dann gegen `API_BUSINESS_PARTNER`.

## Grenzen (bewusst)

- Keine echten Firmendaten verwenden — nur Dummy-PDFs.
- DOX-Trial hat Seiten-Quota; HANA/SQLite-Trial stoppt periodisch.
- Mock ≠ echte Integration (keine Nummernkreise, Berechtigungen, Einkaufsorg).
