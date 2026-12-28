# Scan-to-PO App (CAP / Node.js) — Angebot → Bestellung (Retail)

Filialen einer Schweizer Retail-Kette bestellen Filialbedarf: Das
**Angebot** des Lieferanten kommt per **PDF-Upload, Foto oder E-Mail**
herein, die Felder werden extrahiert, in einer Vier-Augen-Kette
(Erfasser → Prüfer → Freigeber) geprüft und freigegeben und
daraus per BAPI-Simulation (`BAPI_PO_CREATE1`) eine SAP-Bestellung
angelegt — ab der Freigabe durch jeden Benutzer, die Freigabe ist das
kontrollierte Gate. Fünf eingebaute Beispiele (Standard, Probleme, abgelaufen/
geschlossen, Neueröffnung, Bäckerei) und ein 15-teiliger
Ausnahme-Katalog (Listung, Saison, Budget, Kompetenzordnung, MwSt …)
sind inklusive. Details: `LOCAL_RUN.md`.

**Ehrlicher Stand:** Dies ist ein **lokales Gerüst**. Extraktion und PO-Anlage
laufen gegen **Mocks**, weil aktuell **kein SAP-System und kein BTP-Account**
zur Verfügung steht. Die Schnittstellen sind gegen die echten Verträge gebaut
(DOX bzw. `API_PURCHASEORDER_PROCESS_SRV`), der Umstieg ist Konfiguration,
kein Umbau. Anforderungen & Konzept: `../../goals/sap/files/btp-scan-to-po/anforderungen.md`.

## Struktur

```
db/schema.cds            PurchaseRequests / PurchaseRequestItems, Status-Enum,
                         Workflow-Felder, confirmed/vatRate auf Positionen
srv/service.cds          OData-V4-Service + Actions (upload/confirm/mark/release/createPO, importEmail)
srv/service.js           Validierung, Statusfluss, Funktionstrennung (4 Rollen), Idempotenz
srv/mock-dox.js          Mock fuer Document Information Extraction (5 Beispiel-Varianten)
srv/mock-po.js           BAPI_PO_CREATE1-Simulation mit RETURN-Tabelle + Ausnahme-Katalog
srv/mock-masterdata.js   Mock-Stammdaten: 4 Filialen/Budgets, 21 Materialien (Listungen, Vertragspreise), 8 Lieferanten mit Merkmalen
srv/mock-mail.js         Simuliertes Einkaufs-Postfach (3 Mails, 2 Angebote + Newsletter)
app/review/webapp/       Fiori-Review-UI: Liste, Detail (Bearbeitung, Historie, RETURN), E-Mail-Eingang
examples/                Beispiel-Payload, wie ihn der Mock ans S/4-API senden wuerde
xs-security.json         Rollen Employee / Purchaser (Platzhalter)
mta.yaml                 Deployment-Platzhalter fuer BTP Trial (CF)
```

## Lokal starten

```bash
npm install
npx cds deploy --to sqlite:db.sqlite   # inkl. db/data Seed-Daten (9 Anträge in allen Status)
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
# 2c) Beispiel-Variante statt Standard: variant = retail|problems|expired|opening|bakery
curl -X POST localhost:4004/odata/v4/scan-to-po/uploadAndExtract \
  -H 'Content-Type: application/json' -d '{"requestID":"<ID>","fileName":"beispiel.pdf","sourceType":"PDF","variant":"problems","userId":"USER01"}'
# 2d) E-Mail-Eingang: GET /odata/v4/scan-to-po/EmailInbox, dann importieren
curl -X POST localhost:4004/odata/v4/scan-to-po/importEmail \
  -H 'Content-Type: application/json' -d '{"emailId":"MAIL-001","userId":"USER01"}'
# 3) Kette mit Funktionstrennung: Positionen < 0.80 Konfidenz bestaetigen (Pruefer),
#    dann Pruefen (Pruefer) -> Freigeben (Freigeber) -> PO anlegen (ab Freigegeben
#    durch JEDEN Benutzer, hier z. B. USER04; poCreatedBy protokolliert den Klick)
curl -X POST localhost:4004/odata/v4/scan-to-po/confirmItem \
  -H 'Content-Type: application/json' -d '{"requestID":"<ID>","itemID":"<ITEM-ID>","userId":"USER02"}'
curl -X POST localhost:4004/odata/v4/scan-to-po/markReviewed  -d '{"requestID":"<ID>","userId":"USER02"}' -H 'Content-Type: application/json'
curl -X POST localhost:4004/odata/v4/scan-to-po/release       -d '{"requestID":"<ID>","userId":"USER03"}' -H 'Content-Type: application/json'
curl -X POST localhost:4004/odata/v4/scan-to-po/createPurchaseOrder -d '{"requestID":"<ID>","userId":"USER04"}' -H 'Content-Type: application/json'
```

Die `userId` ist Pflicht fuer die Funktionstrennung (USER01 Erfasser,
USER02 Pruefer, USER03 Freigeber, USER04 Einkaeufer) – falsche Rolle oder
gleiche Person wie im vorherigen Schritt ergibt 403. `createPurchaseOrder`
liefert Bestellnummer + BAPI-RETURN-Tabelle; bei einem Fehler (TYPE E)
bleibt der Status `Freigegeben` und der Antrag kann korrigiert und erneut
angelegt werden. Zweiter Aufruf legt **nicht** doppelt an (Idempotenz).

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
