const express = require("express");
const router  = express.Router();
const ctrl    = require("../controllers/dashboardController");

// KPI stat cards — data hari ini dari DB
router.get("/stats",    ctrl.getStats);

// Chart data — ?period=day|week|month|year
router.get("/chart",    ctrl.getChart);
router.get("/chart-tellers", ctrl.getChartTellers);

// AI Insights berbasis data 7 hari terakhir
router.get("/insights", ctrl.getInsights);

module.exports = router;
