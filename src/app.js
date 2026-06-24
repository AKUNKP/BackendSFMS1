const express = require("express");
const cors = require("cors");

const authRoutes = require("./routes/authRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const activityLogsRoutes = require("./routes/activityLogsRoutes");
const tellerAccountsRoutes = require("./routes/tellerAccountsRoutes");
const monitoringRoutes = require("./routes/monitoringRoutes");
const laporanRoutes = require("./routes/laporanRoutes");

const app = express();

app.use(cors());
app.use(express.json());

app.use("/api/auth", authRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/activity-logs", activityLogsRoutes);
app.use("/api/teller-accounts", tellerAccountsRoutes);
app.use("/api/monitoring", monitoringRoutes);
app.use("/api/laporan", laporanRoutes);

module.exports = app;