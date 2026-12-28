using { scan2po } from '../db/schema';

service ScanToPoService {

  @odata.draft.enabled
  @cds.redirection.target
  entity PurchaseRequests as projection on scan2po.PurchaseRequests {
    *,
    // Berechnete Felder nur fuer die Fiori-Elements-UI (additiv, nicht
    // persistiert): Criticality fuer die Status-Anzeige (0 = neutral,
    // 5 = Information, 3 = Erfolg/positiv, 1 = negativ) und ein
    // Anzeigetext fuer den Status (Enum-Wert 'Geprueft' -> 'Geprüft').
    case status
      when 'Entwurf'            then 0
      when 'Geprueft'           then 5
      when 'Freigegeben'        then 3
      when 'BestellungAngelegt' then 3
      when 'Fehler'             then 1
      else 0
    end as statusCriticality : Integer,
    case status
      when 'Entwurf'            then 'Entwurf'
      when 'Geprueft'           then 'Geprüft'
      when 'Freigegeben'        then 'Freigegeben'
      when 'BestellungAngelegt' then 'Bestellung angelegt'
      when 'Fehler'             then 'Fehler'
      else status
    end as statusText : String(30)
  } actions {
    // Gebundene Wrapper fuer Fiori Elements: @UI.DataFieldForAction braucht
    // gebundene Aktionen. Die Wrapper delegieren 1:1 an dieselbe Logik wie
    // die ungebundenen Aktionen weiter unten (inkl. Funktionstrennung und
    // BAPI-RETURN-Ergebnis). Der handelnde Demo-Benutzer kommt – wie im
    // Freestyle-UI – als Parameter userId (USER01..USER04); Fiori Elements
    // zeigt dafuer automatisch einen Parameter-Dialog.
    // Der userId-Parameter hat eine Werteliste mit festen Werten
    // (Entitaet DemoUsers): Fiori Elements rendert ihn im
    // Aktionsdialog als Auswahlliste statt als Freitextfeld – ein
    // unbekannter Benutzer ist nicht eingebbar.
    action markReviewedBound(userId : String @(
      Common.ValueList : {
        $Type          : 'Common.ValueListType',
        CollectionPath : 'DemoUsers',
        Parameters     : [
          {
            $Type             : 'Common.ValueListParameterInOut',
            LocalDataProperty : userId,
            ValueListProperty : 'userId'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'userName'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'role'
          }
        ]
      },
      Common.ValueListWithFixedValues : true
    )) returns String;
    action releaseBound(userId : String @(
      Common.ValueList : {
        $Type          : 'Common.ValueListType',
        CollectionPath : 'DemoUsers',
        Parameters     : [
          {
            $Type             : 'Common.ValueListParameterInOut',
            LocalDataProperty : userId,
            ValueListProperty : 'userId'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'userName'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'role'
          }
        ]
      },
      Common.ValueListWithFixedValues : true
    )) returns String;
    action createPurchaseOrderBound(userId : String @(
      Common.ValueList : {
        $Type          : 'Common.ValueListType',
        CollectionPath : 'DemoUsers',
        Parameters     : [
          {
            $Type             : 'Common.ValueListParameterInOut',
            LocalDataProperty : userId,
            ValueListProperty : 'userId'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'userName'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'role'
          }
        ]
      },
      Common.ValueListWithFixedValues : true
    )) returns PoCreateResult;
  };

  entity PurchaseRequestItems as projection on scan2po.PurchaseRequestItems;

  /**
   * Original-Belege (Task D): Bytes der hochgeladenen Dateien, pro
   * Antrag genau ein Beleg. Media-Zugriff ueber
   * GET /SourceDocuments(<requestID>)/content (Content-Type aus
   * mimeType). Nur lesend exponiert; geschrieben wird ausschliesslich
   * serverseitig in uploadAndExtract nach bestandenem Datei-Guard.
   */
  @readonly
  entity SourceDocuments as projection on scan2po.SourceDocuments;

  /** Die vier Demo-Benutzer (Werteliste des userId-Aktionsparameters). */
  @readonly
  entity DemoUsers as projection on scan2po.DemoUsers;

  /** Werteliste der vorhandenen Lieferanten (Suchhilfe im FE-Filter). */
  @readonly
  entity Suppliers as select from scan2po.PurchaseRequests {
    key supplierName
  } group by supplierName;

  /** Werteliste der vorhandenen Filialen/Werke (Suchhilfe im FE-Filter). */
  @readonly
  entity Plants as select from scan2po.PurchaseRequests {
    key plant,
        storeName
  } group by plant, storeName;

  /** Simuliertes Einkaufs-Postfach, nur lesbar (Daten aus srv/mock-mail.js). */
  @readonly
  entity EmailInbox as projection on scan2po.EmailInbox;

  /** Ergebnis eines E-Mail-Imports. */
  type ImportResult {
    requestID : UUID;
    message   : String;
  };

  /**
   * E-Mail importieren: legt einen Antrag an und laesst den Anhang durch
   * dieselbe Extraktions-Pipeline laufen wie eine Upload-PDF (Quelle = Email).
   * Nur Rolle Erfasser. Mails ohne Angebot werden abgelehnt; ein zweiter
   * Import derselben Mail wird ebenfalls abgelehnt (kein Duplikat).
   */
  action importEmail(emailId : String, userId : String) returns ImportResult;

  /** Eine Zeile der BAPI-RETURN-Tabelle (BAPI_PO_CREATE1). */
  type BapiReturn {
    TYPE    : String(1);   // S = Erfolg, E = Fehler, W = Warnung, I = Info
    ID      : String(20);  // Nachrichtenklasse, z. B. 'BAPI' oder 'ME'
    NUMBER  : String(3);   // Nachrichtennummer
    MESSAGE : String(220); // Nachrichtentext
  };

  /** Ergebnis der Bestellanlage inkl. kompletter RETURN-Tabelle. */
  type PoCreateResult {
    poNumber   : String;
    status     : String;
    message    : String;
    bapiReturn : many BapiReturn;
  };

  /**
   * Beleg hochladen + Extraktion (Mock-DOX). In Produktion: DOX-Service aufrufen.
   * Zwei Eingaenge (F1/F1a): sourceType = 'PDF' (manueller Upload) oder
   * 'Photo' (Kamera, ggf. mehrere Bilder -> serverseitig zu PDF gemerged, F1c).
   * pageCount: PDF-Seiten bzw. Anzahl der Fotos.
   * Funktionstrennung: nur Rolle Erfasser; userId = Demo-Benutzer (USER01..USER04),
   * ohne Angabe gilt USER01.
   * fileContent/fileMimeType (optional, Task D + Datei-Guard): Base64-Bytes
   * der hochgeladenen Datei. Kommen Bytes mit, prueft der Server Signatur
   * (Magic Bytes: nur PDF/JPG/PNG) und Groesse (max. 10 MB); bei Ablehnung
   * wird der Draft verworfen – es bleibt kein Antrag zurueck. Gueltige
   * Dateien werden als SourceDocument zum Antrag gespeichert und sind in
   * der Detailansicht wieder abrufbar. Beispiele und E-Mail-Mock senden
   * keine Bytes (vertrauenswuerdige Demo-Assets, kein Guard).
   */
  action uploadAndExtract(requestID : UUID, fileName : String, sourceType : String, pageCount : Integer, userId : String, variant : String, fileContent : LargeString, fileMimeType : String) returns {
    extractedFields : Integer;   // Anzahl extrahierter Felder
    avgConfidence   : Decimal(4,3);
    sourceType      : String;    // tatsaechlich verarbeiteter Eingangskanal
    pages           : Integer;   // verarbeitete Seiten (nach Merge)
    message         : String;
  };

  /**
   * Pflicht-Bestaetigung einer einzelnen Position mit confidence < 0.80.
   * Nur Rolle Pruefer. Erst wenn alle solchen Positionen bestaetigt sind,
   * laesst sich der Antrag als geprueft markieren.
   */
  action confirmItem(requestID : UUID, itemID : UUID, userId : String) returns String;

  /** Status Entwurf -> Geprueft. Nur Rolle Pruefer, Erfasser != Pruefer (Vier-Augen). */
  action markReviewed(requestID : UUID, userId : String) returns String;

  /** Status Geprueft -> Freigegeben. Nur Rolle Freigeber, Pruefer != Freigeber. */
  action release(requestID : UUID, userId : String) returns String;

  /** Bestellung anlegen (Mock gegen BAPI_PO_CREATE1). Einzige Vorbedingung
      ist der Status Freigegeben – die Freigabe ist das kontrollierte Gate,
      danach darf jeder Demo-Benutzer anlegen (poCreatedBy protokolliert,
      wer es war). Idempotent. Liefert die BAPI-RETURN-Tabelle mit. */
  action createPurchaseOrder(requestID : UUID, userId : String) returns PoCreateResult;

  /**
   * NEU-Markierung loeschen: Die Detailansicht ruft diese Aktion beim
   * Oeffnen eines Antrags auf; danach zeigt die Liste das NEU-Badge fuer
   * diesen Antrag nicht mehr. Keine Rollenpruefung (reine Lesebestaetigung).
   */
  action markSeen(requestID : UUID) returns String;
}
