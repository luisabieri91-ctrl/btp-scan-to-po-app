using { scan2po } from '../db/schema';

service ScanToPoService {

  @odata.draft.enabled
  entity PurchaseRequests as projection on scan2po.PurchaseRequests;

  entity PurchaseRequestItems as projection on scan2po.PurchaseRequestItems;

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
   */
  action uploadAndExtract(requestID : UUID, fileName : String, sourceType : String, pageCount : Integer, userId : String, variant : String) returns {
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
