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
            "https://nama-frontend-anda.onrender.com",
            'http://localhost:3000',
            'http://127.0.0.1:3000'
        ],
        credentials: true
    }
));
app.use(express.json());

app.use("/api/auth", authRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/activity-logs", activityLogsRoutes);
app.use("/api/teller-accounts", tellerAccountsRoutes);
app.use("/api/monitoring", monitoringRoutes);
app.use("/api/laporan", laporanRoutes);

module.exports = app;