using { scan2po } from '../db/schema';

service ScanToPoService {

  // @odata.draft.bypass: Die Freestyle-App bearbeitet AKTIVE Instanzen
  // direkt per PATCH (Kopf-Formular und Inline-Editierung der
  // Positionen) – ohne Bypass lehnt CAP solche Direkt-Aenderungen an
  // der draft-faehigen Entitaet mit 501 ab. Der Draft-Fluss der
  // Fiori-Elements-App (Anlegen/Editieren ueber Drafts) bleibt davon
  // unberuehrt; beide Wege teilen sich dieselbe aktive Tabelle.
  @odata.draft.enabled
  @odata.draft.bypass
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
    end as statusText : String(30),
    // Sichtbarkeit des Bestell-Abschnitts auf der FE-Object-Page:
    // die Facets zur Bestellung werden per @UI.Hidden ausgeblendet,
    // solange keine Bestellung angelegt ist.
    case when poNumber is null then true else false
    end as poFacetHidden : Boolean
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

  // Bypass auch auf den Positionen: Positions-PATCHes der Freestyle-
  // App adressieren diese Entitaet direkt (req.target), die Pruefung in
  // CAP schaut auf die Ziel-Entitaet des Requests.
  @odata.draft.bypass
  entity PurchaseRequestItems as projection on scan2po.PurchaseRequestItems;

  /**
   * Angelegte Bestellungen (Ergebnis von BAPI_PO_CREATE1, Mock):
   * persistierte Kopfdaten + Positionen + RETURN-Tabelle, 1:1 zum
   * Antrag (Navigation purchaseOrder ab PurchaseRequests). Nur lesend;
   * geschrieben wird ausschliesslich serverseitig bei erfolgreicher
   * Anlage in createPurchaseOrder.
   */
  @readonly
  entity PurchaseOrders as projection on scan2po.PurchaseOrders;

  @readonly
  entity PurchaseOrderItems as projection on scan2po.PurchaseOrderItems;

  @readonly
  entity PurchaseOrderReturnLines as projection on scan2po.PurchaseOrderReturnLines {
    *,
    // Criticality fuer die Typ-Anzeige in Fiori Elements
    // (1 = negativ/E, 2 = kritisch/W, 3 = positiv/S, 5 = Info)
    case msgType
      when 'S' then 3
      when 'E' then 1
      when 'W' then 2
      when 'I' then 5
      when 'A' then 1
      else 0
    end as msgTypeCriticality : Integer
  };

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

  /**
   * Werteliste der vorhandenen Statuswerte (Suchhilfe im FE-Filter):
   * Code + Anzeigetext wie in der berechneten Spalte statusText der
   * PurchaseRequests-Projektion, damit der FE-Filter eine echte
   * Auswahlliste mit lesbaren Texten zeigt statt eines Code-Freitextfelds.
   */
  @readonly
  entity Statuses as select from scan2po.PurchaseRequests {
    key status,
    case status
      when 'Entwurf'            then 'Entwurf'
      when 'Geprueft'           then 'Geprüft'
      when 'Freigegeben'        then 'Freigegeben'
      when 'BestellungAngelegt' then 'Bestellung angelegt'
      when 'Fehler'             then 'Fehler'
      else status
    end as statusText : String(30)
  } group by status;

  /** Werteliste der vorhandenen Quellen (Suchhilfe im FE-Filter). */
  @readonly
  entity Sources as select from scan2po.PurchaseRequests {
    key sourceType
  } group by sourceType;

  /** Simuliertes Einkaufs-Postfach, nur lesbar (Daten aus srv/mock-mail.js). */
  @readonly
  entity EmailInbox as projection on scan2po.EmailInbox;

  /**
   * Demo-Postausgang: versendete E-Mail-Rueckfragen zum Antrag. Nur
   * lesend exponiert; geschrieben wird ausschliesslich serverseitig in
   * der Aktion sendInquiry (kein direkter POST aus dem UI).
   */
  @readonly
  entity SentEmails as projection on scan2po.SentEmails;

  /**
   * Anhaenge der Rueckfragen (PDF-Dossier / Excel), beim Senden echt
   * generiert und persistiert. Abruf der Bytes ueber die Media-URL
   * GET /SentEmailAttachments(<ID>)/content – gleiches Muster wie bei
   * den Original-Belegen (SourceDocuments).
   */
  @readonly
  entity SentEmailAttachments as projection on scan2po.SentEmailAttachments;

  /** Ein waehlbarer Empfaenger der E-Mail-Rueckfrage. */
  type InquiryRecipient {
    recipientKey : String(20);   // USER01..USER04 oder 'SUPPLIER'
    name         : String(120);
    email        : String(120);
  }

  /** Vorbefuellter Entwurf der E-Mail-Rueckfrage (Dialog der Detailansicht). */
  type InquiryDraft {
    subject    : String(300);
    body       : LargeString;
    recipients : many InquiryRecipient;
  }

  /**
   * Frei eingegebener Zusatz-Empfaenger der Rueckfrage (z. B. die eigene
   * E-Mail-Adresse in der Fiori-Elements-App): Name optional, E-Mail
   * Pflicht, Format wird serverseitig geprueft. Laeuft zusaetzlich zu den
   * Empfaengern aus der Werteliste (recipientKeys) in denselben
   * Demo-Postausgang – kein echter SMTP-Versand.
   */
  type FreeRecipient {
    name  : String(120);
    email : String(120);
  }

  /** Ergebnis des Standalone-PDF-Exports (Base64, Download im Browser). */
  type PdfExport {
    fileName    : String(200);
    contentType : String(100);
    base64      : LargeString;
  }

  /**
   * E-Mail-Rueckfrage vorbereiten: liefert Betreff + vorbe fuellten
   * Text (Antragsdaten + getroffene Fehler/Warnungen des Ausnahmen-
   * Katalogs) und die waehlbaren Empfaenger (vier Demo-Benutzer +
   * Lieferant des Antrags) fuer den Dialog der Detailansicht.
   */
  action prepareInquiry(requestID : UUID, userId : String) returns InquiryDraft;

  /**
   * E-Mail-Rueckfrage "senden": validiert Empfaenger (mind. einer),
   * Betreff und Text, erzeugt auf Wunsch die Anhaenge (PDF-Dossier
   * und/oder Excel, serverseitig echt generiert) und legt die Mail
   * samt Anhaengen im Demo-Postausgang (SentEmails) ab. Kein echter
   * Versand – in Produktion Mail-Service/Destination.
   */
  action sendInquiry(requestID : UUID, userId : String, recipientKeys : array of String, extraRecipients : array of FreeRecipient, subject : String, body : LargeString, attachPdf : Boolean, attachExcel : Boolean) returns String;

  /**
   * Antragsdossier als PDF erzeugen (dieselbe Erzeugung wie der
   * Mail-Anhang) und als Base64-Ergebnis liefern; die Detailansicht
   * loest damit den Browser-Download aus ("Als PDF exportieren").
   */
  action exportRequestPdf(requestID : UUID) returns PdfExport;

  /** Eine Positions-Korrektur der Inline-Editierung (Freestyle-Detail). */
  type ItemCorrection {
    itemID       : UUID;
    quantity     : Decimal(13, 3);
    unitPrice    : Decimal(13, 2);
    materialText : String(120);
  };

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

  /** Eine Zeile der BAPI-RETURN-Tabelle (BAPI_PO_CREATE1) in voller
      BAPIRET2-Struktur. */
  type BapiReturn {
    TYPE       : String(1);   // S = Erfolg, E = Fehler, W = Warnung, I = Info
    ID         : String(20);  // Nachrichtenklasse, z. B. 'ME' oder '06'
    NUMBER     : String(3);   // Nachrichtennummer
    MESSAGE    : String(220); // Nachrichtentext
    LOG_NO     : String(20);  // Anwendungs-Log: Nummer
    LOG_MSG_NO : String(6);   // Anwendungs-Log: laufende Meldungsnummer
    MESSAGE_V1 : String(50);  // Meldungsvariable 1 (bei Erfolg: Bestellnummer)
    MESSAGE_V2 : String(50);  // Meldungsvariable 2
    MESSAGE_V3 : String(50);  // Meldungsvariable 3
    MESSAGE_V4 : String(50);  // Meldungsvariable 4
    PARAMETER  : String(32);  // betroffene BAPI-Struktur ('POHEADER'/'POITEM')
    ROW        : Integer;     // Zeile in der Struktur (0 = Kopf, sonst Pos.-Nr.)
    FIELD      : String(30);  // betroffenes Feld
  };

  /** POHEADER des BAPI_PO_CREATE1 (Kopfdaten der Bestellung). */
  type BapiPoHeader {
    COMP_CODE : String(4);
    DOC_TYPE  : String(4);
    VENDOR    : String(10);
    PURCH_ORG : String(4);
    PUR_GROUP : String(3);
    CURRENCY  : String(3);
    DOC_DATE  : String(10);
    LANGU     : String(2);
    PMNTTRMS  : String(4);
    CREATED_BY : String(12);
  };

  /** POHEADERX: 'X'-Flags fuer die gesetzten Kopffelder. */
  type BapiPoHeaderX {
    COMP_CODE : String(1);
    DOC_TYPE  : String(1);
    VENDOR    : String(1);
    PURCH_ORG : String(1);
    PUR_GROUP : String(1);
    CURRENCY  : String(1);
    DOC_DATE  : String(1);
    LANGU     : String(1);
    PMNTTRMS  : String(1);
    CREATED_BY : String(1);
  };

  /** Eine POITEM-Zeile des BAPI_PO_CREATE1. */
  type BapiPoItem {
    PO_ITEM    : String(5);
    MATERIAL   : String(40);
    SHORT_TEXT : String(120);
    MATL_GROUP : String(20);
    PLANT      : String(4);
    STGE_LOC   : String(4);
    QUANTITY   : Decimal(13,3);
    ORDER_UNIT : String(3);
    NET_PRICE  : Decimal(15,2);
    GR_PRICE   : Decimal(15,2);
    PRICE_UNIT : Integer;
    TAX_CODE   : String(4);
    ITEM_CAT   : String(1);
    ACCTASSCAT : String(1);
    PREQ_NAME  : String(12);
  };

  /** POITEMX-Zeile: 'X'-Flags fuer die gesetzten Positionsfelder. */
  type BapiPoItemX {
    PO_ITEM    : String(5);
    MATERIAL   : String(1);
    SHORT_TEXT : String(1);
    MATL_GROUP : String(1);
    PLANT      : String(1);
    STGE_LOC   : String(1);
    QUANTITY   : String(1);
    ORDER_UNIT : String(1);
    NET_PRICE  : String(1);
    GR_PRICE   : String(1);
    PRICE_UNIT : String(1);
    TAX_CODE   : String(1);
    ITEM_CAT   : String(1);
    PREQ_NAME  : String(1);
  };

  /** Eine POSCHEDULE-Zeile (Einteilung) des BAPI_PO_CREATE1. */
  type BapiPoSchedule {
    PO_ITEM       : String(5);
    SCHED_LINE    : String(4);
    DELIVERY_DATE : String(10);
    QUANTITY      : Decimal(13,3);
  };

  /** Komplette Uebergabe-Payload an BAPI_PO_CREATE1. */
  type BapiPayload {
    POHEADER   : BapiPoHeader;
    POHEADERX  : BapiPoHeaderX;
    POITEM     : many BapiPoItem;
    POITEMX    : many BapiPoItemX;
    POSCHEDULE : many BapiPoSchedule;
  };

  /** Ergebnis der Bestellanlage inkl. Payload und kompletter
      RETURN-Tabelle. EXPURCHASEORDER = Export-Parameter des BAPI. */
  type PoCreateResult {
    poNumber        : String;
    EXPURCHASEORDER : String;
    status          : String;
    message         : String;
    payload         : BapiPayload;
    bapiReturn      : many BapiReturn;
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

  /**
   * Inline-Korrektur der Positionen (Menge/Einzelpreis/Materialtext)
   * aus der Freestyle-Detailseite, nur im Status Entwurf. Laeuft als
   * Aktion statt als Positions-PATCH, weil das OData-V4-Modell von UI5
   * Aenderungen an Kind-Entitaeten eines AKTIVEN Draft-Wurzelknotens
   * nicht submittet (submitBatch bleibt haengen bzw. meldet "can only
   * be modified via its root entity") – der serverseitige
   * @odata.draft.bypass allein reicht fuer das Modell nicht. Der
   * Handler validiert serverseitig (u. a. Verpackungseinheit, Regel
   * 221) und rechnet Positions- und Kopfsummen neu; eine Ablehnung
   * rollt die ganze Korrektur zurueck.
   */
  action correctItems(requestID : UUID, corrections : array of ItemCorrection) returns String;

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
