namespace scan2po;

using { cuid, managed } from '@sap/cds/common';

type Status : String enum {
  Entwurf;
  Geprueft;
  Freigegeben;
  BestellungAngelegt;
  Fehler;
}

/**
 * Die vier Demo-Benutzer der Funktionstrennung (feste Werteliste fuer
 * den userId-Parameter der gebundenen Aktionen, siehe service.cds):
 * Fiori Elements rendert den Parameter damit als Auswahlliste mit
 * festen Werten statt als Freitextfeld – ein unbekannter Benutzer
 * (z. B. "luisa") ist gar nicht erst eingebbar.
 */
entity DemoUsers {
  key userId   : String(10);   // USER01..USER04
      userName : String(80);   // Anzeigename, z. B. "Anna Erfasser"
      role     : String(20);   // Erfasser | Pruefer | Freigeber | Einkaeufer
      email    : String(120);  // Demo-Adresse (Empfaenger der E-Mail-Rueckfragen)
}

/** Kopf der Einkaufsanforderung aus einem PDF */
entity PurchaseRequests : cuid, managed {
  status         : Status default 'Entwurf';
  plant          : String(4) default '1000'; // Werk = Filiale (1000 Zürich HB, 2000 Winterthur)
  storeName      : String(120);           // Filiale (Werk 1000 = Filiale Zürich HB, Beispiel)
  supplierName   : String(120);
  supplierId     : String(10);            // Business Partner Nr., optional (Master Data spaeter)
  quoteNumber    : String(35);
  quoteDate      : Date;
  quoteValidTo   : Date;                  // "Gültig bis" des Angebots
  currency       : String(3) default 'CHF';
  totalAmount    : Decimal(15,2);
  deliveryDate   : Date;
  paymentTerms   : String(60);
  confirmedBy    : String(80);
  // Funktionstrennung (Vier-Augen): wer hat welchen Schritt ausgefuehrt?
  // Demo-Benutzer-IDs (USER01..USER04), serverseitig gegen Rollen geprueft.
  uploadedBy     : String(10);            // Erfasser: Upload + Extraktion
  uploadedAt     : DateTime;
  reviewedBy     : String(10);            // Pruefer: Bestaetigungen + "als geprueft markiert"
  reviewedAt     : DateTime;
  releasedBy     : String(10);            // Freigeber: Freigabe
  releasedAt     : DateTime;
  poCreatedBy    : String(10);            // Einkaeufer: Bestellung angelegt
  poCreatedAt    : DateTime;
  poNumber       : String(10);            // nach Mock-/Echtanlage zurueckgeschrieben
  poError        : String(500);           // Return-Nachricht des PO-Service
  isNew          : Boolean default false; // NEU-Markierung in der Liste: wird bei
                                          // Anlage ueber einen Eingangskanal (Upload,
                                          // Foto, E-Mail-Import) gesetzt und beim
                                          // Oeffnen der Detailansicht geloescht
  sourceFileName : String(200);           // Original-PDF bzw. erstes Foto (Anhang spaeter als Media)
  sourceType     : String(10) enum { PDF; Photo; Email; Manuell }; // Eingangskanal (F1 / F1a / E-Mail / manuell in der FE-App erfasst)
  pageCount      : Integer;               // PDF-Seiten bzw. Anzahl Fotos vor dem Merge (F1b/F2a)
  extractionRaw  : LargeString;           // DOX-JSON im Original (Audit)
  items          : Composition of many PurchaseRequestItems
                     on items.parent = $self;
  // Angelegte Bestellung (1:1, Rueckverweis aus PurchaseOrders.request).
  // Wird erst bei erfolgreicher Anlage geschrieben (siehe PurchaseOrders).
  purchaseOrder  : Association to PurchaseOrders
                     on purchaseOrder.request = $self;
}

/**
 * Original-Beleg zum Antrag (Task D): Die beim Upload uebermittelten
 * Bytes (eigenes PDF/Foto) werden 1:1 hier abgelegt und ueber die
 * Media-URL des Service wieder ausgeliefert (Detailkarte "Original-
 * Beleg"). Bewusst eigene Entitaet ausserhalb der Draft-Komposition:
 * Der Beleg entsteht erst bei der Extraktion und gehoert zur AKTIVEN
 * Instanz. Nur lokale Demo-Persistenz (SQLite) – produktiv gehoert
 * der Beleg in einen Object Store / ein DMS, mit Malware-Scanning
 * VOR der Ablage (siehe LOCAL_RUN.md, Produktiv-Architektur).
 */
entity SourceDocuments {
  key requestID : UUID;              // ID der (aktiven) PurchaseRequest
  fileName      : String(200);
  mimeType      : String(100);       // aus den Magic Bytes bestimmt, nicht aus der Endung
  fileSize      : Integer;           // Bytes
  content       : LargeBinary @Core.MediaType: mimeType;
}

/**
 * Simuliertes Einkaufs-Postfach (E-Mail-Eingang). Nicht persistent:
 * die Zeilen kommen aus srv/mock-mail.js (Fixtures + Import-Status),
 * der Service beantwortet READ-Anfragen per eigenem Handler.
 */
@cds.persistence.skip
entity EmailInbox {
  key ID              : String(20);
  sender              : String(120);
  subject             : String(200);
  receivedAt          : DateTime;
  attachmentName      : String(200);
  hasQuote            : Boolean;   // false = kein Angebot (z. B. Newsletter), nicht importierbar
  imported            : Boolean;
  importedRequestID   : UUID;
}

/**
 * Demo-Postausgang: versendete E-Mail-Rueckfragen aus der Freestyle-
 * Detailansicht ("E-Mail-Rückfrage"). Kein echter Versand – die Mail
 * wird hier persistiert (Empfaenger, Betreff, Text, Absender, Zeit),
 * damit die Detailansicht die "Gesendeten Rückfragen" zum Antrag
 * anzeigen kann. In Produktion: Versand ueber einen Mail-Service
 * (z. B. SAP BTP Destination / SMTP), Ablage im DMS.
 */
entity SentEmails : cuid, managed {
  request    : Association to PurchaseRequests;
  recipients : String(1000);  // Anzeigeform "Name <email>, ..."
  subject    : String(300);
  body       : LargeString;
  senderId   : String(80);    // Demo-Benutzer-ID (USER01..) bzw. BTP-Login
  senderName : String(120);
  sentAt     : DateTime;
  // Dateinamen der Anhaenge (Anzeige in der Liste); die Bytes selbst
  // liegen in SentEmailAttachments.
  attachmentNames : String(500);
  attachments : Composition of many SentEmailAttachments
                  on attachments.email = $self;
}

/**
 * Anhang einer versendeten Rueckfrage (PDF-Dossier und/oder Excel):
 * wird beim Senden serverseitig echt generiert (pdfkit / exceljs) und
 * hier mit den Bytes abgelegt; Abruf ueber die Media-URL des Service
 * (GET /SentEmailAttachments(<ID>)/content) – gleiches Muster wie bei
 * den Original-Belegen (SourceDocuments).
 */
entity SentEmailAttachments : cuid {
  email     : Association to SentEmails;
  fileName  : String(200);
  mimeType  : String(100);
  fileSize  : Integer;
  content   : LargeBinary @Core.MediaType: mimeType;
}

/** Positionen der Anforderung */
entity PurchaseRequestItems : cuid {
  parent         : Association to PurchaseRequests;
  materialNumber : String(40);            // optional, Freitext wenn keine Stammdaten
  materialText   : String(120);
  materialGroup  : String(20);            // z.B. BUEROMAT (Freitext-Kategorie)
  quantity       : Decimal(13,3);
  unit           : String(3) default 'ST';
  unitPrice      : Decimal(15,2);
  totalPrice     : Decimal(15,2);
  vatRate        : Decimal(3,1);          // MwSt-Satz in % (CH: 2.6 Lebensmittel / 8.1 uebrige)
  confidence     : Decimal(4,3);          // DOX-Konfidenz 0..1, < 0.80 wird gelb markiert
  changedByUser  : Boolean default false; // Feld wurde im Review korrigiert
  confirmed      : Boolean default false; // Pflicht-Bestaetigung durch den Pruefer, wenn confidence < 0.80
}

/**
 * Angelegte Bestellung (Ergebnis von BAPI_PO_CREATE1, Mock): wird bei
 * erfolgreicher Anlage 1:1 zum Antrag persistiert, damit beide UIs die
 * komplette BAPI-Sicht jederzeit zeigen koennen – nicht nur im
 * Aktions-Ergebnis. Kopf-Felder als Spalten; Positionen (inkl.
 * Liefertermin aus der Einteilung POSCHEDULE) und die RETURN-Tabelle
 * (BAPIRET2) als Kompositionen. Die X-Strukturen (POHEADERX/POITEMX)
 * sind reine Uebergabe-Flags des BAPI und werden nicht persistiert.
 * In Produktion: echte Bestellung im S/4 (MM-Purchasing), hier nur die
 * Mock-Anlage mit Demo-Nummernkreis ab 4500000101 (Seeds) bzw.
 * 4500000123 (Laufzeit).
 */
entity PurchaseOrders : cuid {
  request     : Association to PurchaseRequests; // 1:1 zum Antrag
  poNumber    : String(10);       // EXPURCHASEORDER des BAPI
  compCode    : String(4);        // POHEADER-COMP_CODE (Buchungskreis)
  docType     : String(4);        // POHEADER-DOC_TYPE (Belegart, NB)
  vendor      : String(10);       // POHEADER-VENDOR (Kreditor)
  purchOrg    : String(4);        // POHEADER-PURCH_ORG
  purchGroup  : String(3);        // POHEADER-PUR_GROUP
  pmnttrms    : String(4);        // POHEADER-PMNTTRMS (Zahlungsbedingungs-Code)
  currency    : String(3);        // POHEADER-CURRENCY
  docDate     : Date;             // POHEADER-DOC_DATE (Belegdatum)
  langu       : String(2);        // POHEADER-LANGU
  createdBy   : String(12);       // POHEADER-CREATED_BY (handelnder Benutzer)
  items       : Composition of many PurchaseOrderItems
                  on items.parent = $self;
  returnLines : Composition of many PurchaseOrderReturnLines
                  on returnLines.parent = $self;
}

/** Bestellposition (POITEM + Liefertermin aus der POSCHEDULE-Zeile). */
entity PurchaseOrderItems : cuid {
  parent       : Association to PurchaseOrders;
  poItem       : String(5);       // POITEM-PO_ITEM (00010, 00020, ...)
  material     : String(40);      // POITEM-MATERIAL (leer = Freitext)
  shortText    : String(120);     // POITEM-SHORT_TEXT
  matlGroup    : String(20);      // POITEM-MATL_GROUP
  plant        : String(4);       // POITEM-PLANT (Werk = Filiale)
  stgeLoc      : String(4);       // POITEM-STGE_LOC
  quantity     : Decimal(13,3);   // POITEM-QUANTITY
  orderUnit    : String(3);       // POITEM-ORDER_UNIT
  netPrice     : Decimal(15,2);   // POITEM-NET_PRICE
  grPrice      : Decimal(15,2);   // POITEM-GR_PRICE (im Mock = NET_PRICE)
  priceUnit    : Integer;         // POITEM-PRICE_UNIT
  taxCode      : String(4);       // POITEM-TAX_CODE (Eingangssteuer-Kennzeichen)
  itemCat      : String(1);       // POITEM-ITEM_CAT ('0' = normal)
  acctAsscat   : String(1);       // POITEM-ACCTASSCAT ('' = Bestandsposition)
  preqName     : String(12);      // POITEM-PREQ_NAME (Anforderer)
  deliveryDate : Date;            // POSCHEDULE-DELIVERY_DATE (Einteilung 0001)
}

/** Eine Zeile der BAPI-RETURN-Tabelle in voller BAPIRET2-Struktur. */
entity PurchaseOrderReturnLines : cuid {
  parent    : Association to PurchaseOrders;
  msgType   : String(1);          // TYPE (S/E/W/I/A)
  msgId     : String(20);         // ID (Nachrichtenklasse, z. B. 'ME', '06')
  msgNumber : String(3);          // NUMBER
  message   : String(220);        // MESSAGE (formatierter Text)
  logNo     : String(20);         // LOG_NO
  logMsgNo  : String(6);          // LOG_MSG_NO (laufende Nummer)
  messageV1 : String(50);         // MESSAGE_V1 (bei Erfolg: Bestellnummer)
  messageV2 : String(50);         // MESSAGE_V2
  messageV3 : String(50);         // MESSAGE_V3
  messageV4 : String(50);         // MESSAGE_V4
  parameter : String(32);         // PARAMETER ('POHEADER' | 'POITEM' | '')
  rowNo     : Integer;            // ROW (0 = Kopf, sonst Positionsnummer)
  fieldName : String(30);         // FIELD
}
