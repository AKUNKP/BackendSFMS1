/**
 * monitoringRoutes.js — Routes for AI Monitoring API.
 */

const express = require("express");
const {
  startSession,
  stopSession,
  saveSmileDetection,
  getSession,
  getPetugasIdByUserId,
  getTellerIdByUserId,
  getSessionInsights,
  cleanupOldDetections,
  uploadSessionVideo,
  getSessionVideoUrl,
} = require("../controllers/monitoringController");
const upload = require("../middleware/uploadMiddleware");

const router = express.Router();

// Session management
router.post("/session/start", startSession);
router.post("/session/stop", stopSession);
router.post("/session/upload-video", upload.single("video"), uploadSessionVideo);
router.get("/session/:id/video-url", getSessionVideoUrl);

// Smile detection data
router.post("/smile", saveSmileDetection);

// Session info
router.get("/session/:id", getSession);

// [BARU] Insights per sesi (via session_insight)
router.get("/session/:id/insights", getSessionInsights);

// Petugas ID lookup
router.get("/petugas-id/:userId", getPetugasIdByUserId);
router.get("/teller-id/:userId", getPetugasIdByUserId);

// Cleanup data lama (agar DB tidak penuh)
// Contoh: DELETE /api/monitoring/cleanup?days=30
router.delete("/cleanup", cleanupOldDetections);

module.exports = router;
