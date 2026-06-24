const express = require("express");
const router  = express.Router();
const ctrl    = require("../controllers/activityLogsController");

// Daftar log (pagination, filter, search)
// GET /api/activity-logs?page=1&limit=20&search=&status=&dateFrom=&dateTo=
router.get("/", ctrl.getActivityLogs);

// Ringkasan statistik
router.get("/summary", ctrl.getSummary);

// Export CSV
// GET /api/activity-logs/export?dateFrom=&dateTo=&status=
router.get("/export", ctrl.exportCsv);

module.exports = router;
