/**
 * monitoringRoutes.js — Routes for AI Monitoring API.
 */

const express = require("express");
const {
  startSession,
  stopSession,
  saveSmileDetection,
  getSession,
  getTellerIdByUserId,
  getSessionInsights,
  cleanupOldDetections,
} = require("../controllers/monitoringController");

const router = express.Router();

// Session management
router.post("/session/start", startSession);
router.post("/session/stop", stopSession);

// Smile detection data
router.post("/smile", saveSmileDetection);

// Session info
router.get("/session/:id", getSession);

// [BARU] Insights per sesi (via session_insight)
router.get("/session/:id/insights", getSessionInsights);

// Teller ID lookup
router.get("/teller-id/:userId", getTellerIdByUserId);

// Cleanup data lama (agar DB tidak penuh)
// Contoh: DELETE /api/monitoring/cleanup?days=30
router.delete("/cleanup", cleanupOldDetections);

module.exports = router;
