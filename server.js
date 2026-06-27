const app = require("./src/app");
const cron = require("node-cron");
const { generateDailySummaryInsight } = require("./src/controllers/dashboardController");

const port = Number(process.env.PORT) || 5000;

app.listen(port, () => {
  console.log(`Server jalan di http://localhost:${port}`);

  // ─── Cron Job: Ringkasan Harian jam 18:00 setiap hari ──────────────────────
  // Format cron: menit jam hari bulan hari-minggu
  // "0 18 * * *" = setiap hari tepat pukul 18:00
  cron.schedule("0 18 * * *", () => {
    console.log("[Cron 18:00] Menjalankan generate Ringkasan Harian ke ai_insights...");
    generateDailySummaryInsight();
  }, {
    timezone: "Asia/Jakarta"  // WIB (UTC+7)
  });

  console.log("[Cron] Scheduler aktif — Ringkasan Harian akan di-generate setiap hari pukul 18:00 WIB");
});