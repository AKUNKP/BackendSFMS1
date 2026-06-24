const express = require("express");
const cors = require("cors");

const authRoutes = require("./routes/authRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const activityLogsRoutes = require("./routes/activityLogsRoutes");
const tellerAccountsRoutes = require("./routes/tellerAccountsRoutes");
const monitoringRoutes = require("./routes/monitoringRoutes");
const laporanRoutes = require("./routes/laporanRoutes");

const app = express();

app.use(cors(
    {
        origin: [
            "http://localhost:3000",
            "https://sfms-ai.vercel.app",
            'http://localhost:3000',
            'http://127.0.0.1:3000'
        ],
        credentials: true
    }
));
app.use(express.json());

const authMiddleware = require("./middleware/authMiddleware");

app.use("/api/auth", authRoutes);
app.use("/api/dashboard", authMiddleware, dashboardRoutes);
app.use("/api/activity-logs", authMiddleware, activityLogsRoutes);
app.use("/api/teller-accounts", authMiddleware, tellerAccountsRoutes);
app.use("/api/monitoring", authMiddleware, monitoringRoutes);
app.use("/api/laporan", authMiddleware, laporanRoutes);

module.exports = app;