using ScanToPoService from '../../srv/service';

/*
 * Analytical List Page (ALP): third frontend on the same service.
 * Main chart = columns "Amount per store" (plant / sum of totalAmount,
 * same evaluation as the visual filter chart of the Freestyle app),
 * below it the request table; clicking a column filters the
 * table. Plus three visual filters in the filter bar: "Amount per
 * status", "Amount per supplier" and "Amount per source" (§23) –
 * the ALP is the controlling overview: several aggregation
 * perspectives with totals, clicking any visual filter and any
 * column filters the main chart and the table together.
 *
 * All annotations here carry qualifiers so that they do not change the
 * (qualifier-less) annotations of the List Report app in
 * app/fiori-elements/annotations.cds; both apps share entity and LineItem.
 *
 * Why charts work here but not in the FE List Report app:
 * The FE macros load the sap.chart library for charts. The
 * public UI5 CDN does not serve sap.chart for 1.120.0 (404 on
 * the individual files -> ModuleError -> blank page, see LOCAL_RUN.md §9).
 * This app therefore starts with UI5 1.120.54, where the CDN does
 * serve the sap.chart files (verified via HTTP check).
 *
 * OData V4 needs a dynamic measure for FE charts:
 * Analytics.AggregatedProperty + DynamicMeasure in the chart (instead of a
 * fixed measure). The aggregation itself runs server-side via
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

  // Main chart: columns per store (plant)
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

  // Presentation of the ALP: primarily the chart, secondarily the table
  // (both views paths in the manifest point to this variant; the
  // table takes its columns from the qualifier-less @UI.LineItem).
  UI.PresentationVariant #AlpMain: {
    $Type         : 'UI.PresentationVariantType',
    Text          : 'Filiale',
    Visualizations: ['@UI.Chart#ByPlant', '@UI.LineItem']
  },

  // Visual filter: bars per status (dimension = filter field status)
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
  },

  // ------------------------------------------------------------------
  // Further analysis perspectives as VISUAL FILTERS in the filter bar
  // (§23): The ALP is the controlling/overview level. The ALP variant of
  // the List Report in UI5 1.120 does not support multiple views
  // (tabs) via manifest views.paths without losing the table – the
  // canonical ALP way for further perspectives is additional
  // visual filters: one mini chart each with totals per dimension, clicking
  // a bar / a segment filters the main chart AND the table
  // (same behaviour as the status visual filter from §19).
  // ------------------------------------------------------------------

  // Visual filter "Supplier": bar chart in the filter bar
  // (parallel to the status visual filter) – clicking a bar filters the
  // whole page to this supplier. Shows the top suppliers by
  // amount (leader Retail Bedarf AG with CHF 9'054).
  UI.Chart #BySupplierFilter: {
    $Type              : 'UI.ChartDefinitionType',
    Title              : 'Betrag pro Lieferant',
    ChartType          : #Bar,
    Dimensions         : [supplierName],
    DimensionAttributes: [{
      $Type    : 'UI.ChartDimensionAttributeType',
      Dimension: supplierName,
      Role     : #Category
    }],
    DynamicMeasures    : ['@Analytics.AggregatedProperty#TotalAmountSum'],
    MeasureAttributes  : [{
      $Type         : 'UI.ChartMeasureAttributeType',
      DynamicMeasure: '@Analytics.AggregatedProperty#TotalAmountSum',
      Role          : #Axis1
    }]
  },
  UI.PresentationVariant #BySupplierFilter: {
    $Type         : 'UI.PresentationVariantType',
    Visualizations: ['@UI.Chart#BySupplierFilter']
  },

  // Visual filter "Source": bars of amount per intake channel
  // (PDF CHF 11'229 / Email CHF 5'436 / Photo CHF 2'410) – clicking a bar
  // filters the whole page to this channel.
  // Note: Donut is NOT allowed as a visual filter chart (FE
  // reports "Chart type is not supported for visual filters. Use a
  // line chart or a bar chart.") – therefore #Bar here as with the
  // other two visual filters.
  UI.Chart #BySourceFilter: {
    $Type              : 'UI.ChartDefinitionType',
    Title              : 'Betrag pro Quelle',
    ChartType          : #Bar,
    Dimensions         : [sourceType],
    DimensionAttributes: [{
      $Type    : 'UI.ChartDimensionAttributeType',
      Dimension: sourceType,
      Role     : #Category
    }],
    DynamicMeasures    : ['@Analytics.AggregatedProperty#TotalAmountSum'],
    MeasureAttributes  : [{
      $Type         : 'UI.ChartMeasureAttributeType',
      DynamicMeasure: '@Analytics.AggregatedProperty#TotalAmountSum',
      Role          : #Axis1
    }]
  },
  UI.PresentationVariant #BySourceFilter: {
    $Type         : 'UI.PresentationVariantType',
    Visualizations: ['@UI.Chart#BySourceFilter']
  }
);

// The visual filter hangs on the qualified value list of the filter field
// status: CollectionPath = the entity itself (distinct status values),
// PresentationVariantQualifier refers to chart/PV #ByStatus above.
// The ALP manifest activates it under SelectionFields.filterFields.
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
  };

  // Visual filter "Supplier": qualified value list on the same
  // filter field; qualifier #VisualFilter, PV qualifier BySupplierFilter.
  // ATTENTION: The List Report app uses its own qualifier-less value list
  // for supplierName – this one here is only active in the ALP
  // (the ALP manifest filterFields points to #VisualFilter).
  supplierName @Common.ValueList #VisualFilter: {
    $Type                       : 'Common.ValueListType',
    CollectionPath              : 'PurchaseRequests',
    PresentationVariantQualifier: 'BySupplierFilter',
    Parameters                  : [{
      $Type            : 'Common.ValueListParameterInOut',
      LocalDataProperty: supplierName,
      ValueListProperty: 'supplierName'
    }]
  };

  // Visual filter "Source": PV qualifier BySourceFilter (bars above).
  sourceType @Common.ValueList #VisualFilter: {
    $Type                       : 'Common.ValueListType',
    CollectionPath              : 'PurchaseRequests',
    PresentationVariantQualifier: 'BySourceFilter',
    Parameters                  : [{
      $Type            : 'Common.ValueListParameterInOut',
      LocalDataProperty: sourceType,
      ValueListProperty: 'sourceType'
    }]
  }
};

