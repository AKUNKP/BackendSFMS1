const express = require("express");
const router  = express.Router();
const ctrl    = require("../controllers/laporanController");

router.get("/stats",         ctrl.getStats);
router.get("/teller-rank",   ctrl.getTellerRank);
router.get("/smile-trend",   ctrl.getSmileTrend);

// [BARU] Riwayat laporan dari tabel reports
router.get("/history",       ctrl.getReportHistory);

// Export — semua support ?period=today|week|month|all
router.get("/export-csv",    ctrl.exportCsv);
router.get("/export-excel",  ctrl.exportExcel);
router.get("/export-pdf",    ctrl.exportPdf);
router.get("/export-word",   ctrl.exportWord);

module.exports = router;

