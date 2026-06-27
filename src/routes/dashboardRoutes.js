const express = require("express");
const router  = express.Router();
const ctrl    = require("../controllers/dashboardController");

// KPI stat cards — data hari ini dari DB
router.get("/stats",    ctrl.getStats);

// Chart data — ?period=day|week|month|year
router.get("/chart",    ctrl.getChart);
router.get("/chart-tellers", ctrl.getChartTellers);

// AI Insights berbasis data 7 hari terakhir (juga simpan ke DB)
router.get("/insights", ctrl.getInsights);

// [BARU] Riwayat ai_insights dari DB (?limit=10)
router.get("/insight-history", ctrl.getInsightHistory);

module.exports = router;
