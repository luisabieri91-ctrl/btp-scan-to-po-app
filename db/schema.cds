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
 * The four demo users of the segregation of duties (fixed value list for
 * the userId parameter of the bound actions, see service.cds):
 * Fiori Elements renders the parameter as a dropdown list with
 * fixed values instead of a free-text field – an unknown user
 * (e.g. "luisa") cannot be entered at all.
 */
entity DemoUsers {
  key userId   : String(10);   // USER01..USER04
      userName : String(80);   // Display name, e.g. "Anna Erfasser"
      role     : String(20);   // Creator | Reviewer | Approver | Buyer
      email    : String(120);  // Demo address (recipient of the email inquiries)
}

/** Header of the purchase request from a PDF */
entity PurchaseRequests : cuid, managed {
  status         : Status default 'Entwurf';
  plant          : String(4) default '1000'; // Plant = store (1000 Zürich HB, 2000 Winterthur)
  storeName      : String(120);           // Store (plant 1000 = Zürich HB store, example)
  supplierName   : String(120);
  supplierId     : String(10);            // Business Partner no., optional (master data later)
  quoteNumber    : String(35);
  quoteDate      : Date;
  quoteValidTo   : Date;                  // "Valid until" date of the quote
  currency       : String(3) default 'CHF';
  totalAmount    : Decimal(15,2);
  deliveryDate   : Date;
  paymentTerms   : String(60);
  confirmedBy    : String(80);
  // Segregation of duties (four-eyes principle): who performed which step?
  // Demo user IDs (USER01..USER04), checked server-side against roles.
  uploadedBy     : String(10);            // Creator: upload + extraction
  uploadedAt     : DateTime;
  reviewedBy     : String(10);            // Reviewer: confirmations + "marked as reviewed"
  reviewedAt     : DateTime;
  releasedBy     : String(10);            // Approver: approval
  releasedAt     : DateTime;
  poCreatedBy    : String(10);            // Buyer: purchase order created
  poCreatedAt    : DateTime;
  poNumber       : String(10);            // written back after mock/real creation
  poError        : String(500);           // Return message of the PO service
  isNew          : Boolean default false; // "NEW" marker in the list: set on
                                          // creation via an intake channel (upload,
                                          // photo, email import) and cleared when
                                          // the detail view is opened
  sourceFileName : String(200);           // Original PDF or first photo (attachment later as media)
  sourceType     : String(10) enum { PDF; Photo; Email; Manuell }; // Intake channel (F1 / F1a / email / entered manually in the FE app)
  pageCount      : Integer;               // PDF pages or number of photos before the merge (F1b/F2a)
  extractionRaw  : LargeString;           // DOX JSON in the original (audit)
  items          : Composition of many PurchaseRequestItems
                     on items.parent = $self;
  // Created purchase order (1:1, back-reference from PurchaseOrders.request).
  // Only written after successful creation (see PurchaseOrders).
  purchaseOrder  : Association to PurchaseOrders
                     on purchaseOrder.request = $self;
}

/**
 * Original document for the request (Task D): the bytes submitted with
 * the upload (own PDF/photo) are stored here 1:1 and served again via
 * the media URL of the service (detail card "Original document").
 * Deliberately a separate entity outside the draft composition:
 * the document is only created during extraction and belongs to the ACTIVE
 * instance. Local demo persistence only (SQLite) – in production the
 * document belongs in an object store / a DMS, with malware scanning
 * BEFORE storage (see LOCAL_RUN.md, production architecture).
 */
entity SourceDocuments {
  key requestID : UUID;              // ID of the (active) PurchaseRequest
  fileName      : String(200);
  mimeType      : String(100);       // determined from the magic bytes, not from the file extension
  fileSize      : Integer;           // Bytes
  content       : LargeBinary @Core.MediaType: mimeType;
}

/**
 * Simulated purchasing inbox (email intake). Not persistent:
 * the rows come from srv/mock-mail.js (fixtures + import status),
 * the service answers READ requests with its own handler.
 */
@cds.persistence.skip
entity EmailInbox {
  key ID              : String(20);
  sender              : String(120);
  subject             : String(200);
  receivedAt          : DateTime;
  attachmentName      : String(200);
  hasQuote            : Boolean;   // false = no quote (e.g. newsletter), cannot be imported
  imported            : Boolean;
  importedRequestID   : UUID;
}

/**
 * Demo outbox: sent email inquiries from the Freestyle
 * detail view ("Email inquiry"). No real sending – the mail
 * is persisted here (recipients, subject, text, sender, time),
 * so that the detail view can show the "Sent inquiries" for the request.
 * In production: sending via a mail service
 * (e.g. SAP BTP Destination / SMTP), storage in the DMS.
 */
entity SentEmails : cuid, managed {
  request    : Association to PurchaseRequests;
  recipients : String(1000);  // Display form "Name <email>, ..."
  subject    : String(300);
  body       : LargeString;
  senderId   : String(80);    // Demo user ID (USER01..) or BTP login
  senderName : String(120);
  sentAt     : DateTime;
  // File names of the attachments (display in the list); the bytes themselves
  // are stored in SentEmailAttachments.
  attachmentNames : String(500);
  attachments : Composition of many SentEmailAttachments
                  on attachments.email = $self;
}

/**
 * Attachment of a sent inquiry (PDF dossier and/or Excel):
 * genuinely generated server-side when sending (pdfkit / exceljs) and
 * stored here with its bytes; retrieval via the media URL of the service
 * (GET /SentEmailAttachments(<ID>)/content) – same pattern as for
 * the original documents (SourceDocuments).
 */
entity SentEmailAttachments : cuid {
  email     : Association to SentEmails;
  fileName  : String(200);
  mimeType  : String(100);
  fileSize  : Integer;
  content   : LargeBinary @Core.MediaType: mimeType;
}

/** Items of the request */
entity PurchaseRequestItems : cuid {
  parent         : Association to PurchaseRequests;
  materialNumber : String(40);            // optional, free text if no master data
  materialText   : String(120);
  materialGroup  : String(20);            // e.g. BUEROMAT (free-text category)
  quantity       : Decimal(13,3);
  unit           : String(3) default 'ST';
  unitPrice      : Decimal(15,2);
  totalPrice     : Decimal(15,2);
  vatRate        : Decimal(3,1);          // VAT rate in % (CH: 2.6 food / 8.1 other)
  confidence     : Decimal(4,3);          // DOX confidence 0..1, < 0.80 is highlighted in yellow
  changedByUser  : Boolean default false; // Field was corrected during review
  confirmed      : Boolean default false; // Mandatory confirmation by the reviewer if confidence < 0.80
}

/**
 * Created purchase order (result of BAPI_PO_CREATE1, mock): persisted
 * 1:1 with the request on successful creation, so that both UIs can
 * show the complete BAPI view at any time – not only in the
 * action result. Header fields as columns; items (incl.
 * delivery date from the schedule line POSCHEDULE) and the RETURN table
 * (BAPIRET2) as compositions. The X structures (POHEADERX/POITEMX)
 * are pure transfer flags of the BAPI and are not persisted.
 * In production: real purchase order in S/4 (MM Purchasing), here only the
 * mock creation with demo number range from 4500000101 (seeds) or
 * 4500000123 (runtime).
 */
entity PurchaseOrders : cuid {
  request     : Association to PurchaseRequests; // 1:1 with the request
  poNumber    : String(10);       // EXPURCHASEORDER of the BAPI
  compCode    : String(4);        // POHEADER-COMP_CODE (company code)
  docType     : String(4);        // POHEADER-DOC_TYPE (document type, NB)
  vendor      : String(10);       // POHEADER-VENDOR (vendor)
  purchOrg    : String(4);        // POHEADER-PURCH_ORG
  purchGroup  : String(3);        // POHEADER-PUR_GROUP
  pmnttrms    : String(4);        // POHEADER-PMNTTRMS (payment terms code)
  currency    : String(3);        // POHEADER-CURRENCY
  docDate     : Date;             // POHEADER-DOC_DATE (document date)
  langu       : String(2);        // POHEADER-LANGU
  createdBy   : String(12);       // POHEADER-CREATED_BY (acting user)
  items       : Composition of many PurchaseOrderItems
                  on items.parent = $self;
  returnLines : Composition of many PurchaseOrderReturnLines
                  on returnLines.parent = $self;
}

/** Purchase order item (POITEM + delivery date from the POSCHEDULE line). */
entity PurchaseOrderItems : cuid {
  parent       : Association to PurchaseOrders;
  poItem       : String(5);       // POITEM-PO_ITEM (00010, 00020, ...)
  material     : String(40);      // POITEM-MATERIAL (empty = free text)
  shortText    : String(120);     // POITEM-SHORT_TEXT
  matlGroup    : String(20);      // POITEM-MATL_GROUP
  plant        : String(4);       // POITEM-PLANT (plant = store)
  stgeLoc      : String(4);       // POITEM-STGE_LOC
  quantity     : Decimal(13,3);   // POITEM-QUANTITY
  orderUnit    : String(3);       // POITEM-ORDER_UNIT
  netPrice     : Decimal(15,2);   // POITEM-NET_PRICE
  grPrice      : Decimal(15,2);   // POITEM-GR_PRICE (in the mock = NET_PRICE)
  priceUnit    : Integer;         // POITEM-PRICE_UNIT
  taxCode      : String(4);       // POITEM-TAX_CODE (input tax code)
  itemCat      : String(1);       // POITEM-ITEM_CAT ('0' = normal)
  acctAsscat   : String(1);       // POITEM-ACCTASSCAT ('' = stock item)
  preqName     : String(12);      // POITEM-PREQ_NAME (requisitioner)
  deliveryDate : Date;            // POSCHEDULE-DELIVERY_DATE (schedule line 0001)
}

/** One row of the BAPI RETURN table in full BAPIRET2 structure. */
entity PurchaseOrderReturnLines : cuid {
  parent    : Association to PurchaseOrders;
  msgType   : String(1);          // TYPE (S/E/W/I/A)
  msgId     : String(20);         // ID (message class, e.g. 'ME', '06')
  msgNumber : String(3);          // NUMBER
  message   : String(220);        // MESSAGE (formatted text)
  logNo     : String(20);         // LOG_NO
  logMsgNo  : String(6);          // LOG_MSG_NO (sequential number)
  messageV1 : String(50);         // MESSAGE_V1 (on success: purchase order number)
  messageV2 : String(50);         // MESSAGE_V2
  messageV3 : String(50);         // MESSAGE_V3
  messageV4 : String(50);         // MESSAGE_V4
  parameter : String(32);         // PARAMETER ('POHEADER' | 'POITEM' | '')
  rowNo     : Integer;            // ROW (0 = header, otherwise item number)
  fieldName : String(30);         // FIELD
}
