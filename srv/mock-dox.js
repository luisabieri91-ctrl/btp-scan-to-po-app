'use strict';
/**
 * Mock for SAP Document Information Extraction (DOX).
 * In production: create a DOX job via REST, polling, parse the result JSON.
 * Here: deterministic dummy extraction of sample quotes from the
 * retail scenario (store supplies of a Swiss retail chain).
 * No real company data – all sample data.
 *
 * Variants:
 *  - 'retail' : quote from Retail Bedarf AG (8 items, CHF 7'640.00) –
 *               identical for PDF upload, photo and e-mail import (MAIL-001).
 *  - 'bakery' : smaller quote from Baeckerei Muster AG (3 items,
 *               CHF 464.00) – only via e-mail import (MAIL-002).
 *
 * Photo intake (F1a/F1c): images are merged into a PDF in capture order
 * and run through the same pipeline; the confidence values are
 * realistically somewhat lower than for a native PDF (-0.06), so that the
 * < 0.80 confirmation logic triggers more often (F3).
 *
 * Confidence values are only available at item level (the DOX mock
 * provides no field-level confidence values for the header data). In the
 * retail variant, three of the eight items are below 0.80 and must be
 * confirmed individually by the reviewer.
 */
module.exports = {
  extract(fileName = 'beispielrechnung.pdf', opts = {}) {
    const variant = ['retail', 'bakery', 'problems', 'expired', 'opening'].includes(opts.variant)
      ? opts.variant : 'retail';
    const isPhoto = !!opts.photo;
    const pages = Number.isInteger(opts.pageCount) && opts.pageCount > 0 ? opts.pageCount : 1;
    // Photo captures are harder to read -> flat -0.06 on every confidence value
    const conf = (pdfConf) => (isPhoto ? Math.max(0.3, Number((pdfConf - 0.06).toFixed(2))) : pdfConf);
    const item = (materialNumber, materialText, materialGroup, quantity, unitPrice, confidence, vatRate = 8.1) => ({
      materialNumber, materialText, materialGroup,
      quantity, unit: 'ST', unitPrice,
      totalPrice: Math.round(quantity * unitPrice * 100) / 100,
      confidence: conf(confidence), vatRate,
    });

    if (variant === 'bakery') {
      // Example E "Local direct supplier" (= e-mail MAIL-002): delivery date
      // is a Tuesday (bakery only delivers Mon/Wed/Fri -> warning) and the
      // sandwich platters incorrectly carry 8.1 % instead of 2.6 % VAT (warning).
      return {
        header: {
          plant: '1000',
          storeName: 'Filiale Zürich HB (Beispiel)',
          supplierName: 'Bäckerei Muster AG (Beispiel)',
          supplierId: null,
          quoteNumber: 'ANG-2026-0912',
          quoteDate: '2026-12-27',
          quoteValidTo: '2027-01-20',
          currency: 'CHF',
          deliveryDate: '2027-01-05', // Tuesday
          paymentTerms: '30 Tage netto',
          totalAmount: 381.0,
        },
        items: [
          item('200001', 'Gipfeli (Beispiel)', 'FRISCHWARE', 120, 1.1, 0.95, 2.6),
          item('200002', 'Zopf 500 g (Beispiel)', 'FRISCHWARE', 30, 4.6, 0.91, 2.6),
          item('200003', 'Sandwich-Platten gemischt (Beispiel)', 'FRISCHWARE', 6, 18.5, 0.68, 8.1), // < 0.80, VAT wrong
        ],
        pages,
        raw: { mock: true, source: fileName, engine: 'DOX-Mock v2 (Retail)', variant, inputFormat: isPhoto ? 'image' : 'pdf' },
      };
    }

    if (variant === 'opening') {
      // Example D "New store opening": project order CHF 24'500 –
      // runs cleanly through the chain, fails at creation only on the
      // approval limit (authority rules) and the store budget.
      return {
        header: {
          plant: '1000',
          storeName: 'Filiale Zürich HB (Beispiel)',
          supplierName: 'Retail Bedarf AG (Beispiel)',
          supplierId: null,
          quoteNumber: 'ANG-2026-1251',
          quoteDate: '2026-12-21',
          quoteValidTo: '2027-02-28',
          currency: 'CHF',
          deliveryDate: '2027-02-15',
          paymentTerms: '30 Tage netto, 2 % Skonto innert 10 Tagen',
          totalAmount: 24500.0,
        },
        items: [
          item('100002', 'Regalelement Metall 90 cm (Beispiel)', 'FILIALBEDARF', 40, 145.0, 0.96),
          item('100001', 'Einkaufswagen 145 L (Beispiel)', 'FILIALBEDARF', 30, 189.0, 0.97),
          item('100003', 'Kassensystem POS Terminal (Beispiel)', 'FILIALBEDARF', 4, 920.0, 0.94),
          item('100009', 'Kühlregal Theke (Beispiel)', 'FILIALBEDARF', 1, 4850.0, 0.91),
          item('100010', 'Warensicherungssystem EAS (Beispiel)', 'FILIALBEDARF', 1, 4500.0, 0.89),
        ],
        pages,
        raw: { mock: true, source: fileName, engine: 'DOX-Mock v2 (Retail)', variant, inputFormat: isPhoto ? 'image' : 'pdf' },
      };
    }

    if (variant === 'problems') {
      // Example B "Quote with problems": triggers several exceptions at
      // purchase order creation (not listed, free text, packaging unit,
      // price deviation + EUR currency as warnings). Quote in EUR.
      // Details: mock-masterdata.js / mock-po.js.
      return {
        header: {
          plant: '1000',
          storeName: 'Filiale Zürich HB (Beispiel)',
          supplierName: 'Retail Bedarf AG (Beispiel)',
          supplierId: null,
          quoteNumber: 'ANG-2026-1248',
          quoteDate: '2026-12-21',
          quoteValidTo: '2027-01-20',
          currency: 'EUR',
          deliveryDate: '2027-01-15',
          paymentTerms: '30 Tage netto, 2 % Skonto innert 10 Tagen',
          totalAmount: 5813.45,
        },
        items: [
          item('100001', 'Einkaufswagen 145 L (Beispiel)', 'FILIALBEDARF', 10, 189.0, 0.97), // clean
          item('100008', 'Gartenmöbel-Set (Beispiel)', 'FILIALBEDARF', 3, 349.0, 0.90), // not listed -> E
          item(null, 'Dekoration nach Absprache (Beispiel)', 'FILIALBEDARF', 1, 120.0, 0.85), // free text without material number -> E
          item('100003', 'Kassensystem POS Terminal (Beispiel)', 'FILIALBEDARF', 2, 1150.0, 0.93), // +25 % above contract price -> W
          item('100005', 'Tragetaschen Papier gross (Beispiel)', 'FILIALBEDARF', 537, 0.85, 0.74), // not a unit of 100 -> E, < 0.80
        ],
        pages,
        raw: { mock: true, source: fileName, engine: 'DOX-Mock v2 (Retail)', variant, inputFormat: isPhoto ? 'image' : 'pdf' },
      };
    }

    if (variant === 'expired') {
      // Example C "Expired / operation closed": Winterthur store
      // (plant 2000, closed) + quote validity in the past.
      return {
        header: {
          plant: '2000',
          storeName: 'Filiale Winterthur (Beispiel)',
          supplierName: 'Retail Bedarf AG (Beispiel)',
          supplierId: null,
          quoteNumber: 'ANG-2026-1250',
          quoteDate: '2026-11-30',
          quoteValidTo: '2026-12-15',
          currency: 'CHF',
          deliveryDate: '2027-01-15',
          paymentTerms: '30 Tage netto, 2 % Skonto innert 10 Tagen',
          totalAmount: 756.0,
        },
        items: [
          item('100001', 'Einkaufswagen 145 L (Beispiel)', 'FILIALBEDARF', 4, 189.0, 0.95),
        ],
        pages,
        raw: { mock: true, source: fileName, engine: 'DOX-Mock v2 (Retail)', variant, inputFormat: isPhoto ? 'image' : 'pdf' },
      };
    }

    // Example A "Standard quote" (happy path)
    return {
      header: {
        plant: '1000',
        storeName: 'Filiale Zürich HB (Beispiel)',
        supplierName: 'Retail Bedarf AG (Beispiel)',
        supplierId: null, // not matchable without master data
        quoteNumber: 'ANG-2026-1247',
        quoteDate: '2026-12-21',
        quoteValidTo: '2027-01-20',
        currency: 'CHF',
        deliveryDate: '2027-01-15',
        paymentTerms: '30 Tage netto, 2 % Skonto innert 10 Tagen',
        totalAmount: 7640.0,
      },
      items: [
        item('100001', 'Einkaufswagen 145 L (Beispiel)', 'FILIALBEDARF', 10, 189.0, 0.97),
        item('100002', 'Regalelement Metall 90 cm (Beispiel)', 'FILIALBEDARF', 12, 145.0, 0.88),
        item('100003', 'Kassensystem POS Terminal (Beispiel)', 'FILIALBEDARF', 2, 1150.0, 0.93),
        item('100004', 'Preisschilder-Set (Beispiel)', 'FILIALBEDARF', 50, 6.4, 0.66), // < 0.80
        item('100005', 'Tragetaschen Papier gross (Beispiel)', 'FILIALBEDARF', 500, 0.85, 0.74), // < 0.80
        item('100011', 'Einkaufskorb Kunststoff (Beispiel)', 'FILIALBEDARF', 40, 12.5, 0.92),
        item('100012', 'Warenschild-Halter A4 (Beispiel)', 'FILIALBEDARF', 200, 1.9, 0.84),
        item('100006', 'Anlieferung Filiale (Beispiel)', 'FILIALBEDARF', 1, 85.0, 0.59), // < 0.80
      ],
      pages,
      raw: {
        mock: true,
        source: fileName,
        engine: 'DOX-Mock v2 (Retail)',
        variant,
        // Photo path A: merge step becomes visible in the audit JSON (F1c)
        ...(isPhoto ? {
          inputFormat: 'image',
          mergedToPdf: true,
          mergeOrder: 'Aufnahmereihenfolge',
          mergedFileName: 'Foto-Upload_merged.pdf',
        } : { inputFormat: 'pdf' }),
      },
    };
  },
};
