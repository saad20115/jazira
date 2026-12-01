/**
 * P2-T10 §12 — the most rows one CSV export of quote requests returns (the newest first), so one
 * click cannot load the whole table into memory or into a spreadsheet. A pure module: the export
 * endpoint and the list's export button share it.
 */
export const QUOTE_CSV_MAX_ROWS = 5000
