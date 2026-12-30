using ScanToPoService from '../../srv/service';

/*
 * Fiori Elements annotations for the generated UI
 * (List Report + Object Page on PurchaseRequests).
 * This file belongs to the FE app; the Freestyle app (app/review)
 * does not read annotations and remains unchanged.
 */

// ---------------------------------------------------------------------------
// Field labels and value helps
// ---------------------------------------------------------------------------
annotate ScanToPoService.PurchaseRequests with {
  supplierName @(
    Common.Label   : 'Lieferant',
    Common.ValueList: {
      $Type          : 'Common.ValueListType',
      CollectionPath : 'Suppliers',
      Parameters     : [{
        $Type             : 'Common.ValueListParameterInOut',
        LocalDataProperty : supplierName,
        ValueListProperty : 'supplierName'
      }]
    }
  );
  plant @(
    Common.Label   : 'Filiale (Werk)',
    Common.ValueList: {
      $Type          : 'Common.ValueListType',
      CollectionPath : 'Plants',
      Parameters     : [
        {
          $Type             : 'Common.ValueListParameterInOut',
          LocalDataProperty : plant,
          ValueListProperty : 'plant'
        },
        {
          $Type             : 'Common.ValueListParameterDisplayOnly',
          ValueListProperty : 'storeName'
        }
      ]
    }
  );
  storeName   @Common.Label: 'Filiale';
  supplierId  @Common.Label: 'Lieferantennr.';
  quoteNumber @Common.Label: 'Angebotsnummer';
  quoteDate   @Common.Label: 'Angebotsdatum';
  totalAmount @(
    Common.Label       : 'Betrag',
    Measures.ISOCurrency: currency
  );
  status @(
    Common.Label   : 'Status',
    Common.Text    : statusText,
    Common.TextArrangement: #TextOnly,
    // Value list (entity Statuses): the filter gets a real
    // value help with the readable status texts (dialog + suggestions
    // while typing) instead of a free-text field for the raw codes
    // (Geprueft, BestellungAngelegt).
    // Deliberately NO ValueListWithFixedValues: this field additionally
    // carries the visual filter value list of the ALP app
    // (Common.ValueList #VisualFilter in app/analytics). With two
    // value lists on one field, UI5 rejects FixedValues
    // ("but not exactly one '...ValueList' for property .../status")
    // and the selection stays empty; the dialog value help as for
    // supplier/store, on the other hand, works with both lists.
    Common.ValueList: {
      $Type          : 'Common.ValueListType',
      CollectionPath : 'Statuses',
      Parameters     : [
        {
          $Type             : 'Common.ValueListParameterInOut',
          LocalDataProperty : status,
          ValueListProperty : 'status'
        },
        {
          $Type             : 'Common.ValueListParameterOut',
          LocalDataProperty : statusText,
          ValueListProperty : 'statusText'
        }
      ]
    }
  );
  statusText  @Common.Label: 'Status';
  sourceType @(
    Common.Label   : 'Quelle',
    // Fixed value list (entity Sources) as with the status: selection
    // instead of free-text code.
    Common.ValueList: {
      $Type          : 'Common.ValueListType',
      CollectionPath : 'Sources',
      Parameters     : [{
        $Type             : 'Common.ValueListParameterInOut',
        LocalDataProperty : sourceType,
        ValueListProperty : 'sourceType'
      }]
    },
    Common.ValueListWithFixedValues: true
  );
  poNumber    @Common.Label: 'PO-Nummer';
};

// ---------------------------------------------------------------------------
// List Report: header, filter, table, actions
// (no chart – rationale at Aggregation.ApplySupported below)
// ---------------------------------------------------------------------------
annotate ScanToPoService.PurchaseRequests with @(
  UI.HeaderInfo: {
    $Type          : 'UI.HeaderInfoType',
    TypeName       : 'Antrag',
    TypeNamePlural : 'Anträge',
    Title          : {
      $Type : 'UI.DataField',
      Value : quoteNumber
    },
    Description    : {
      $Type : 'UI.DataField',
      Value : supplierName
    }
  },
  UI.SelectionFields : [
    supplierName,
    status,
    plant,
    sourceType
  ],
  UI.LineItem : [
    {
      $Type : 'UI.DataField',
      Value : supplierId
    },
    {
      $Type : 'UI.DataField',
      Value : supplierName
    },
    {
      $Type : 'UI.DataField',
      Value : quoteNumber
    },
    {
      $Type : 'UI.DataField',
      Value : plant,
      Label : 'Filialnr.'
    },
    {
      $Type : 'UI.DataField',
      Value : storeName
    },
    {
      $Type : 'UI.DataField',
      Value : totalAmount
    },
    {
      $Type                     : 'UI.DataField',
      Value                     : statusText,
      Criticality               : statusCriticality,
      CriticalityRepresentation : #WithIcon
    },
    {
      $Type : 'UI.DataField',
      Value : sourceType
    },
    {
      $Type : 'UI.DataField',
      Value : poNumber
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.markReviewedBound',
      Label  : 'Als geprüft markieren'
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.releaseBound',
      Label  : 'Freigeben'
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.createPurchaseOrderBound',
      Label  : 'Bestellung anlegen'
    }
  ],
  // The same actions in the header of the Object Page
  UI.Identification : [
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.markReviewedBound',
      Label  : 'Als geprüft markieren'
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.releaseBound',
      Label  : 'Freigeben'
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.createPurchaseOrderBound',
      Label  : 'Bestellung anlegen'
    }
  ],
  // NO @UI.Chart anymore: the FE macros load the sap.chart library
  // for a chart; the public UI5 CDN (ui5.sap.com)
  // does not serve sap.chart for 1.120.0 (browser console:
  // "failed to load 'sap/chart/library-preload.json': 404" ->
  // ModuleError in sap/fe/macros loadChart -> blank page).
  // Therefore deliberately only the pure List Report here; the donut remains
  // reserved for the Freestyle app (there as sap.suite.ui.microchart,
  // which is served by the CDN). Details: LOCAL_RUN.md section 9.
  Aggregation.ApplySupported: {
    $Type              : 'Aggregation.ApplySupportedType',
    Transformations    : [
      'aggregate',
      'groupby',
      'filter'
    ],
    GroupableProperties: [
      status,
      supplierName,
      plant,
      sourceType
    ],
    AggregatableProperties: [{
      $Type    : 'Aggregation.AggregatablePropertyType',
      Property : totalAmount
    }]
  }
);

// ---------------------------------------------------------------------------
// Object Page: header field group + items as a table
// ---------------------------------------------------------------------------
annotate ScanToPoService.PurchaseRequests with @(
  UI.FieldGroup #Header: {
    $Type : 'UI.FieldGroupType',
    Data  : [
      {
        $Type : 'UI.DataField',
        Value : totalAmount
      },
      {
        $Type : 'UI.DataField',
        Value : storeName
      },
      {
        $Type : 'UI.DataField',
        Value : plant
      },
      {
        $Type : 'UI.DataField',
        Value : sourceType
      },
      {
        $Type : 'UI.DataField',
        Value : quoteDate
      },
      {
        $Type : 'UI.DataField',
        Value : poNumber
      },
      {
        $Type                     : 'UI.DataField',
        Value                     : statusText,
        Criticality               : statusCriticality,
        CriticalityRepresentation : #WithIcon
      }
    ]
  },
  UI.Facets : [
    {
      $Type  : 'UI.ReferenceFacet',
      ID     : 'HeaderData',
      Label  : 'Antragsdaten',
      Target : '@UI.FieldGroup#Header'
    },
    {
      $Type  : 'UI.ReferenceFacet',
      ID     : 'ItemsTable',
      Label  : 'Positionen',
      Target : 'items/@UI.LineItem'
    },
    // Created purchase order (BAPI_PO_CREATE1): header data, items
    // and RETURN table of the persisted purchase order. The whole
    // section is hidden via @UI.Hidden (path poFacetHidden from the
    // service projection) as long as no purchase order
    // exists for the request.
    {
      $Type  : 'UI.CollectionFacet',
      ID     : 'PoSection',
      Label  : 'Bestellung (BAPI_PO_CREATE1)',
      ![@UI.Hidden]: poFacetHidden,
      Facets : [
        {
          $Type  : 'UI.ReferenceFacet',
          ID     : 'PoHeader',
          Label  : 'Kopfdaten',
          Target : 'purchaseOrder/@UI.FieldGroup#PoHeader'
        },
        {
          $Type  : 'UI.ReferenceFacet',
          ID     : 'PoItems',
          Label  : 'Positionen',
          Target : 'purchaseOrder/items/@UI.LineItem#PoItems'
        },
        {
          $Type  : 'UI.ReferenceFacet',
          ID     : 'PoReturn',
          Label  : 'RETURN (BAPIRET2)',
          Target : 'purchaseOrder/returnLines/@UI.LineItem#PoReturn'
        }
      ]
    }
  ]
);

annotate ScanToPoService.PurchaseRequestItems with @(
  UI.LineItem: [
    {
      $Type : 'UI.DataField',
      Value : materialNumber,
      Label : 'Material'
    },
    {
      $Type : 'UI.DataField',
      Value : materialText,
      Label : 'Bezeichnung'
    },
    {
      $Type : 'UI.DataField',
      Value : quantity,
      Label : 'Menge'
    },
    {
      $Type : 'UI.DataField',
      Value : unit,
      Label : 'ME'
    },
    {
      $Type : 'UI.DataField',
      Value : unitPrice,
      Label : 'Einzelpreis'
    },
    {
      $Type : 'UI.DataField',
      Value : totalPrice,
      Label : 'Positionssumme'
    },
    {
      $Type : 'UI.DataField',
      Value : vatRate,
      Label : 'MwSt %'
    },
    {
      $Type : 'UI.DataField',
      Value : confidence,
      Label : 'Confidence'
    },
    {
      $Type : 'UI.DataField',
      Value : confirmed,
      Label : 'Bestätigt'
    }
  ]
);

// ---------------------------------------------------------------------------
// Purchase order (BAPI_PO_CREATE1): persisted creation for the request.
// Header data as a field group, items and RETURN table as LineItems
// with their own qualifiers, so that they differ from the request items
// (qualifier-less).
// ---------------------------------------------------------------------------
annotate ScanToPoService.PurchaseOrders with {
  poNumber   @Common.Label: 'Bestellnummer';
  docType    @Common.Label: 'Belegart';
  compCode   @Common.Label: 'Buchungskreis';
  vendor     @Common.Label: 'Lieferant';
  purchOrg   @Common.Label: 'Einkaufsorganisation';
  purchGroup @Common.Label: 'Einkäufergruppe';
  pmnttrms   @Common.Label: 'Zahlungsbedingung';
  currency   @Common.Label: 'Währung';
  docDate    @Common.Label: 'Belegdatum';
};

annotate ScanToPoService.PurchaseOrders with @(
  UI.FieldGroup #PoHeader: {
    $Type : 'UI.FieldGroupType',
    Data  : [
      { $Type : 'UI.DataField', Value : poNumber },
      { $Type : 'UI.DataField', Value : docType },
      { $Type : 'UI.DataField', Value : compCode },
      { $Type : 'UI.DataField', Value : vendor },
      { $Type : 'UI.DataField', Value : purchOrg },
      { $Type : 'UI.DataField', Value : purchGroup },
      { $Type : 'UI.DataField', Value : pmnttrms },
      { $Type : 'UI.DataField', Value : currency },
      { $Type : 'UI.DataField', Value : docDate }
    ]
  }
);

annotate ScanToPoService.PurchaseOrderItems with @(
  UI.LineItem #PoItems: [
    { $Type : 'UI.DataField', Value : poItem,       Label : 'Position' },
    { $Type : 'UI.DataField', Value : material,     Label : 'Material' },
    { $Type : 'UI.DataField', Value : shortText,    Label : 'Bezeichnung' },
    { $Type : 'UI.DataField', Value : plant,        Label : 'Werk' },
    { $Type : 'UI.DataField', Value : stgeLoc,      Label : 'Lagerort' },
    { $Type : 'UI.DataField', Value : quantity,     Label : 'Menge' },
    { $Type : 'UI.DataField', Value : orderUnit,    Label : 'ME' },
    { $Type : 'UI.DataField', Value : netPrice,     Label : 'Nettopreis' },
    { $Type : 'UI.DataField', Value : taxCode,      Label : 'Steuerkennzeichen' },
    { $Type : 'UI.DataField', Value : deliveryDate, Label : 'Lieferdatum' }
  ]
);

annotate ScanToPoService.PurchaseOrderReturnLines with @(
  UI.LineItem #PoReturn: [
    {
      $Type                     : 'UI.DataField',
      Value                     : msgType,
      Label                     : 'Typ',
      Criticality               : msgTypeCriticality,
      CriticalityRepresentation : #WithIcon
    },
    { $Type : 'UI.DataField', Value : msgId,     Label : 'Klasse' },
    { $Type : 'UI.DataField', Value : msgNumber, Label : 'Nr.' },
    { $Type : 'UI.DataField', Value : message,   Label : 'Nachricht' }
  ]
);
