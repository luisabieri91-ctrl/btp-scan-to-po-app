using ScanToPoService from '../../srv/service';

/*
 * Analytical List Page (ALP): drittes Frontend auf demselben Service.
 * Haupt-Chart = Saeulen "Betrag pro Filiale" (plant / Summe totalAmount,
 * gleiche Auswertung wie das Visual-Filter-Chart der Freestyle-App),
 * darunter die Antrags-Tabelle; Klick auf eine Saeule filtert die
 * Tabelle. Dazu ein Visual Filter "Betrag pro Status" in der Filterleiste.
 *
 * Alle Annotationen hier tragen Qualifier, damit sie die (qualifier-losen)
 * Annotationen der List-Report-App in app/fiori-elements/annotations.cds
 * nicht veraendern; beide Apps teilen sich Entitaet und LineItem.
 *
 * Warum hier Charts funktionieren, in der FE-List-Report-App aber nicht:
 * Die FE-Makros laden fuer Charts die Bibliothek sap.chart. Das
 * oeffentliche UI5-CDN liefert sap.chart fuer 1.120.0 nicht aus (404 auf
 * die Einzeldateien -> ModuleError -> weisse Seite, s. LOCAL_RUN.md §9).
 * Diese App startet deshalb mit UI5 1.120.54, wo das CDN die
 * sap.chart-Dateien ausliefert (per HTTP-Check verifiziert).
 *
 * OData V4 braucht fuer FE-Charts eine dynamische Measure:
 * Analytics.AggregatedProperty + DynamicMeasure im Chart (statt einer
 * festen Measure). Die Aggregation selbst laeuft serverseitig per
 * $apply (groupby plant, aggregate totalAmount with sum).
 */

annotate ScanToPoService.PurchaseRequests with @(
  Analytics.AggregatedProperty #TotalAmountSum: {
    $Type               : 'Analytics.AggregatedPropertyType',
    AggregatableProperty: totalAmount,
    AggregationMethod   : 'sum',
    Name                : 'TotalAmountSum',
    ![@Common.Label]    : 'Betrag (Summe)'
  },

  // Haupt-Chart: Saeulen pro Filiale (Werk)
  UI.Chart #ByPlant: {
    $Type              : 'UI.ChartDefinitionType',
    Title              : 'Betrag pro Filiale',
    ChartType          : #Column,
    Dimensions         : [plant],
    DimensionAttributes: [{
      $Type    : 'UI.ChartDimensionAttributeType',
      Dimension: plant,
      Role     : #Category
    }],
    DynamicMeasures    : ['@Analytics.AggregatedProperty#TotalAmountSum'],
    MeasureAttributes  : [{
      $Type         : 'UI.ChartMeasureAttributeType',
      DynamicMeasure: '@Analytics.AggregatedProperty#TotalAmountSum',
      Role          : #Axis1
    }]
  },

  // Praesentation der ALP: primaer das Chart, sekundaer die Tabelle
  // (beide views-Pfade im Manifest zeigen auf diese Variante; die
  // Tabelle zieht ihre Spalten aus dem qualifier-losen @UI.LineItem).
  UI.PresentationVariant #AlpMain: {
    $Type         : 'UI.PresentationVariantType',
    Visualizations: ['@UI.Chart#ByPlant']
  },

  // Visual Filter: Balken pro Status (Dimension = Filterfeld status)
  UI.Chart #ByStatus: {
    $Type              : 'UI.ChartDefinitionType',
    Title              : 'Betrag pro Status',
    ChartType          : #Bar,
    Dimensions         : [status],
    DimensionAttributes: [{
      $Type    : 'UI.ChartDimensionAttributeType',
      Dimension: status,
      Role     : #Category
    }],
    DynamicMeasures    : ['@Analytics.AggregatedProperty#TotalAmountSum'],
    MeasureAttributes  : [{
      $Type         : 'UI.ChartMeasureAttributeType',
      DynamicMeasure: '@Analytics.AggregatedProperty#TotalAmountSum',
      Role          : #Axis1
    }]
  },
  UI.PresentationVariant #ByStatus: {
    $Type         : 'UI.PresentationVariantType',
    Visualizations: ['@UI.Chart#ByStatus']
  }
);

// Visual Filter haengt an der qualifizierten Werteliste des Filterfelds
// status: CollectionPath = die Entitaet selbst (Distinct-Statuswerte),
// PresentationVariantQualifier verweist auf Chart/PV #ByStatus oben.
// Das Manifest der ALP aktiviert ihn unter SelectionFields.filterFields.
annotate ScanToPoService.PurchaseRequests with {
  status @Common.ValueList #VisualFilter: {
    $Type                       : 'Common.ValueListType',
    CollectionPath              : 'PurchaseRequests',
    PresentationVariantQualifier: 'ByStatus',
    Parameters                  : [{
      $Type            : 'Common.ValueListParameterInOut',
      LocalDataProperty: status,
      ValueListProperty: 'status'
    }]
  }
};
