/**
 * dashboardController.js — Real-data dashboard endpoints.
 *
 * GET /api/dashboard/stats         — KPI cards (hari ini)
 * GET /api/dashboard/chart         — Chart data (?period=day|week|month|year)
 * GET /api/dashboard/chart-tellers — Daftar teller untuk chart filter
 * GET /api/dashboard/insights      — AI insights dari 7 hari terakhir (+ simpan ke DB)
 * GET /api/dashboard/insight-history — Riwayat 10 ai_insights terbaru dari DB
 *
 * Dikonversi dari MySQL ke PostgreSQL (Supabase):
 *  - CURDATE()                            → CURRENT_DATE
 *  - DATE_SUB(x, INTERVAL y DAY)         → x - INTERVAL 'y days'
 *  - DATE_FORMAT(x, '%Y-%m-%d')          → TO_CHAR(x, 'YYYY-MM-DD')
 *  - DATE_FORMAT(x, '%d/%m')             → TO_CHAR(x, 'DD/MM')
 *  - DATE_FORMAT(x, '%b')                → TO_CHAR(x, 'Mon')
 *  - HOUR(x)                             → EXTRACT(HOUR FROM x)
 *  - DATE(x)                             → x::date
 *  - WEEK(x, 1)                          → EXTRACT(WEEK FROM x)
 *  - MONTH(x) / YEAR(x)                  → EXTRACT(MONTH/YEAR FROM x)
 *  - STR_TO_DATE(DATE_FORMAT(...))       → DATE_TRUNC('month', x)
 *  - CONCAT(LPAD(h,2,'0'), ':00')        → LPAD(EXTRACT(HOUR...)::text,2,'0') || ':00'
 *  - Query params ? → $1, $2, ...
 */

const db = require("../config/db");

/** Format detik → "Xm Ys" */
function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return "0m 0s";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}m ${s}s`;
}

function parseTellerId(value) {
  if (value === undefined || value === null || value === "" || value === "all") {
    return null;
  }
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/stats
// ─────────────────────────────────────────────────────────────────────────────
exports.getStats = (req, res) => {
  const qSesi = `
    SELECT COUNT(*) AS val
    FROM service_sessions
    WHERE waktu_selesai::date = CURRENT_DATE AND status_selesai = true
  `;
  const qDurasi = `
    SELECT AVG(durasi_layanan) AS val
    FROM service_sessions
    WHERE waktu_selesai::date = CURRENT_DATE AND status_selesai = true
  `;
  const qSmile = `
    SELECT COALESCE(
      (SELECT AVG(smile_score_avg) FROM activity_logs WHERE waktu_selesai::date = CURRENT_DATE),
      (SELECT AVG(smile_score_avg) FROM activity_logs WHERE waktu_selesai >= CURRENT_DATE - INTERVAL '30 days')
    ) AS val
  `;
  const qTeller = `
    SELECT
      COUNT(DISTINCT ss.id_teller) AS aktif,
      (SELECT COUNT(*) FROM users WHERE role = 'teller' AND status_aktif = true) AS total
    FROM service_sessions ss
    WHERE ss.waktu_mulai::date = CURRENT_DATE
  `;
  const qSmileStatus = `
    SELECT
      SUM(CASE WHEN status_deteksi = 'Terdeteksi' THEN 1 ELSE 0 END) AS terdeteksi,
      COUNT(*) AS total
    FROM activity_logs
    WHERE waktu_selesai::date = CURRENT_DATE
  `;

  const results = {};
  let done = 0;
  const queries = { qSesi, qDurasi, qSmile, qTeller, qSmileStatus };
  const keys = Object.keys(queries);

  keys.forEach((key) => {
    db.query(queries[key], (err, rows) => {
      results[key] = err ? null : rows[0];
      done++;
      if (done < keys.length) return;

      const totalSesi   = Number(results.qSesi?.val)              || 0;
      const avgDurasi   = Number(results.qDurasi?.val)            || 0;
      const avgSmile    = Number(results.qSmile?.val)             || 0;
      const tellerAktif = Number(results.qTeller?.aktif)          || 0;
      const tellerTotal = Number(results.qTeller?.total)          || 0;
      const smileTerdeteksi = Number(results.qSmileStatus?.terdeteksi) || 0;
      const smileTotal      = Number(results.qSmileStatus?.total)      || 0;

      const smilePct = smileTotal > 0 ? Math.round((smileTerdeteksi / smileTotal) * 100) : 0;

      const smileNote = smileTotal === 0
        ? "Belum ada log deteksi hari ini"
        : smilePct >= 70 ? `${smilePct}% sesi senyum terdeteksi dengan baik`
        : smilePct >= 40 ? `${smilePct}% sesi terdeteksi — perlu perhatian`
        : smilePct > 0   ? `Hanya ${smilePct}% sesi senyum terdeteksi`
        : "Belum ada sesi yang terdeteksi hari ini";

      const durasiNote = avgDurasi === 0
        ? "Belum ada sesi hari ini"
        : avgDurasi <= 300 ? "Di bawah SLA 5 menit"
        : "Melebihi SLA 5 menit";

      res.json({
        totalSesi,
        avgDurasi: formatDuration(avgDurasi),
        avgSmile: avgSmile > 0 ? `${Math.round(avgSmile * 100)}%` : "0%",
        tellerAktif,
        tellerTotal,
        sesiNote: totalSesi === 0 ? "Belum ada sesi hari ini" : `${totalSesi} sesi selesai`,
        durasiNote,
        smileNote,
        tellerNote: tellerTotal > 0
          ? `${tellerTotal - tellerAktif} teller belum melayani`
          : "Data teller tidak tersedia",
      });
    });
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/chart?period=day|week|month|year
// ─────────────────────────────────────────────────────────────────────────────
exports.getChart = (req, res) => {
  const period = req.query.period || "day";
  const tellerId = parseTellerId(req.query.tellerId);
  const tellerWhere = tellerId ? " AND id_teller = $1" : "";
  const tellerParams = tellerId ? [tellerId] : [];

  // Step 1: cari tanggal/bulan/tahun terakhir yang ada data
  const metaSql = `
    SELECT
      TO_CHAR(MAX(waktu_selesai), 'YYYY-MM-DD')    AS max_date,
      EXTRACT(MONTH FROM MAX(waktu_selesai))::int  AS max_month,
      EXTRACT(YEAR FROM MAX(waktu_selesai))::int   AS max_year
    FROM activity_logs
    WHERE waktu_selesai IS NOT NULL${tellerWhere}
  `;

  db.query(metaSql, tellerParams, (err, meta) => {
    if (err || !meta?.[0]) {
      return res.json({ success: true, labels: [], volume: [], smileAvg: [], isEmpty: true });
    }

    const maxDate  = meta[0].max_date  || new Date().toISOString().slice(0, 10);
    const maxMonth = meta[0].max_month || new Date().getMonth() + 1;
    const maxYear  = meta[0].max_year  || new Date().getFullYear();

    // Step 2: pilih SQL berdasarkan period
    let sql = "";
    let params = [];
    let paramIdx = tellerParams.length + 1; // offset untuk $1 jika ada tellerId

    // Helper: buat tellerWhere dengan param index yang tepat
    const makeTellerWhere = (startIdx) =>
      tellerId ? ` AND id_teller = $${startIdx}` : "";

    if (period === "day") {
      const tw = makeTellerWhere(2);
      sql = `
        SELECT
          LPAD(EXTRACT(HOUR FROM waktu_selesai)::text, 2, '0') || ':00' AS label,
          COUNT(*) AS volume,
          AVG(smile_score_avg * 100) AS smile_avg
        FROM activity_logs
        WHERE waktu_selesai::date = $1${tw}
        GROUP BY EXTRACT(HOUR FROM waktu_selesai)
        ORDER BY EXTRACT(HOUR FROM waktu_selesai)
      `;
      params = [maxDate, ...(tellerId ? [tellerId] : [])];

    } else if (period === "week") {
      const tw = makeTellerWhere(3);
      sql = `
        SELECT
          TO_CHAR(waktu_selesai::date, 'DD/MM') AS label,
          COUNT(*) AS volume,
          AVG(smile_score_avg * 100) AS smile_avg
        FROM activity_logs
        WHERE waktu_selesai::date >= ($1::date - INTERVAL '6 days')
          AND waktu_selesai::date <= $2::date${tw}
        GROUP BY waktu_selesai::date
        ORDER BY waktu_selesai::date
      `;
      params = [maxDate, maxDate, ...(tellerId ? [tellerId] : [])];

    } else if (period === "month") {
      const tw = makeTellerWhere(3);
      sql = `
        SELECT
          'Mg ' || (EXTRACT(WEEK FROM waktu_selesai) - EXTRACT(WEEK FROM DATE_TRUNC('month', waktu_selesai)) + 1)::int AS label,
          COUNT(*) AS volume,
          AVG(smile_score_avg * 100) AS smile_avg
        FROM activity_logs
        WHERE EXTRACT(YEAR FROM waktu_selesai) = $1
          AND EXTRACT(MONTH FROM waktu_selesai) = $2${tw}
        GROUP BY EXTRACT(WEEK FROM waktu_selesai), DATE_TRUNC('month', waktu_selesai)
        ORDER BY EXTRACT(WEEK FROM waktu_selesai)
      `;
      params = [maxYear, maxMonth, ...(tellerId ? [tellerId] : [])];

    } else {
      // year
      const tw = makeTellerWhere(2);
      sql = `
        SELECT
          TO_CHAR(DATE_TRUNC('month', waktu_selesai), 'Mon') AS label,
          COUNT(*) AS volume,
          AVG(smile_score_avg * 100) AS smile_avg
        FROM activity_logs
        WHERE EXTRACT(YEAR FROM waktu_selesai) = $1${tw}
        GROUP BY DATE_TRUNC('month', waktu_selesai)
        ORDER BY DATE_TRUNC('month', waktu_selesai)
      `;
      params = [maxYear, ...(tellerId ? [tellerId] : [])];
    }

    db.query(sql, params, (err2, rows) => {
      if (err2) {
        console.error("[Dashboard] chart error:", err2);
        return res.status(500).json({ success: false, message: "Gagal mengambil data grafik." });
      }

      if (!rows || rows.length === 0) {
        return res.json({ success: true, labels: [], volume: [], smileAvg: [], isEmpty: true });
      }

      res.json({
        success:  true,
        labels:   rows.map((r) => r.label),
        volume:   rows.map((r) => Number(r.volume) || 0),
        smileAvg: rows.map((r) => Math.round(Number(r.smile_avg) || 0)),
        isEmpty:  false,
      });
    });
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/chart-tellers
// ─────────────────────────────────────────────────────────────────────────────
exports.getChartTellers = (req, res) => {
  const sql = `
    SELECT
      t.id_teller,
      t.kode_teller,
      u.nama
    FROM tellers t
    INNER JOIN users u ON t.id_user = u.id_user
    WHERE u.role = 'teller'
      AND u.status_aktif = true
      AND t.status_aktif = true
    ORDER BY u.nama ASC, t.kode_teller ASC
  `;

  db.query(sql, (err, rows) => {
    if (err) {
      console.error("[Dashboard] chart tellers error:", err);
      return res.status(500).json({ success: false, message: "Gagal mengambil data teller." });
    }

    res.json({
      success: true,
      data: rows.map((row) => ({
        id_teller: row.id_teller,
        kode_teller: row.kode_teller,
        nama: row.nama,
      })),
    });
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/insights
// ─────────────────────────────────────────────────────────────────────────────
exports.getInsights = (req, res) => {
  // Query 1: Agregat 7 hari terakhir
  const qCurrent = `
    SELECT
      COUNT(*)                                                              AS total,
      SUM(CASE WHEN status_deteksi = 'Terdeteksi' THEN 1 ELSE 0 END)      AS terdeteksi,
      AVG(smile_score_avg)                                                  AS avg_smile,
      AVG(durasi_layanan)                                                   AS avg_durasi
    FROM activity_logs
    WHERE waktu_selesai >= NOW() - INTERVAL '7 days'
  `;

  // Query 2: Agregat 7 hari sebelumnya (untuk deteksi tren)
  const qPrev = `
    SELECT
      AVG(smile_score_avg) AS avg_smile,
      AVG(durasi_layanan)  AS avg_durasi
    FROM activity_logs
    WHERE waktu_selesai >= NOW() - INTERVAL '14 days'
      AND waktu_selesai <  NOW() - INTERVAL '7 days'
  `;

  // Query 3: Jam tersibuk hari ini
  const qBusy = `
    SELECT EXTRACT(HOUR FROM waktu_selesai)::int AS h, COUNT(*) AS cnt
    FROM activity_logs
    WHERE waktu_selesai::date = CURRENT_DATE
    GROUP BY EXTRACT(HOUR FROM waktu_selesai)
    ORDER BY cnt DESC
    LIMIT 1
  `;

  // Query 4: Rata-rata smile per teller (7 hari, min 1 sesi)
  const qTellers = `
    SELECT
      u.nama,
      AVG(al.smile_score_avg) AS avg_smile,
      COUNT(*)                AS sesi
    FROM activity_logs al
    LEFT JOIN tellers t ON al.id_teller = t.id_teller
    LEFT JOIN users   u ON t.id_user    = u.id_user
    WHERE al.waktu_selesai >= NOW() - INTERVAL '7 days'
      AND u.nama IS NOT NULL
    GROUP BY al.id_teller, u.nama
    HAVING COUNT(*) >= 1
    ORDER BY avg_smile DESC
  `;

  const queries = { qCurrent, qPrev, qBusy, qTellers };
  const results = {};
  let done = 0;
  const keys = Object.keys(queries);

  keys.forEach((key) => {
    db.query(queries[key], (err, rows) => {
      if (err) console.error(`[Dashboard] insights query ${key} error:`, err);
      results[key] = err ? null : rows;
      done++;
      if (done < keys.length) return;

      // Cek apakah ada data
      const curr = results.qCurrent?.[0];
      if (!curr || !curr.total || Number(curr.total) === 0) {
        return res.json({
          success: true,
          operational: "Belum ada data sesi dalam 7 hari terakhir. Mulai monitoring untuk melihat insights.",
          interaction: "Sistem siap digunakan. Data akan tampil setelah ada sesi layanan yang selesai.",
          trend: null,
          worstTeller: null,
          summary: "Sistem siap. Belum ada data untuk dianalisis.",
        });
      }

      const total      = Number(curr.total)      || 0;
      const terdeteksi = Number(curr.terdeteksi) || 0;
      const avgSmile   = Number(curr.avg_smile)  || 0;
      const avgDurasi  = Number(curr.avg_durasi) || 0;
      const smilePct   = Math.round((terdeteksi / total) * 100);

      // Tren dibanding 7 hari sebelumnya
      const prev       = results.qPrev?.[0];
      const prevSmile  = prev?.avg_smile  ? Number(prev.avg_smile)  : null;
      const prevDurasi = prev?.avg_durasi ? Number(prev.avg_durasi) : null;

      let smileTrend = "stabil", smileDelta = 0;
      let durasiTrend = "stabil", durasiDelta = 0;

      if (prevSmile !== null && prevSmile > 0) {
        smileDelta = Math.round((avgSmile - prevSmile) * 100);
        smileTrend = smileDelta > 3 ? "naik" : smileDelta < -3 ? "turun" : "stabil";
      }
      if (prevDurasi !== null && prevDurasi > 0) {
        durasiDelta = Math.round(avgDurasi - prevDurasi);
        durasiTrend = durasiDelta > 15 ? "naik" : durasiDelta < -15 ? "turun" : "stabil";
      }

      const busyRow = results.qBusy?.[0] || null;

      const tellerRows  = results.qTellers || [];
      const bestTeller  = tellerRows[0]                             || null;
      const worstTeller = tellerRows.length > 1
        ? tellerRows[tellerRows.length - 1]
        : null;

      // Teks insight operasional
      let operational;
      if (busyRow) {
        const nextH = parseInt(busyRow.h) + 1;
        operational = `Jam tersibuk hari ini pukul ${String(busyRow.h).padStart(2, "0")}:00 (${busyRow.cnt} sesi).`;
        if (nextH <= 17) operational += ` Antisipasi kepadatan sekitar pukul ${String(nextH).padStart(2, "0")}:00.`;
      } else {
        const menit = Math.round(avgDurasi / 60);
        operational  = `Rata-rata durasi layanan 7 hari: ${menit} menit. `;
        operational += avgDurasi > 300
          ? "Durasi melebihi SLA 5 menit — evaluasi alur layanan."
          : "Durasi dalam batas SLA yang baik.";
      }

      // Teks insight interaksi
      let interaction;
      if (smilePct >= 70) {
        interaction = `Kualitas interaksi sangat baik — ${smilePct}% sesi menunjukkan senyum terdeteksi dalam 7 hari.`;
        if (bestTeller) interaction += ` Teller terbaik: ${bestTeller.nama} (${Math.round(Number(bestTeller.avg_smile) * 100)}%).`;
      } else if (smilePct >= 40) {
        interaction = `Kualitas interaksi cukup — ${smilePct}% sesi senyum terdeteksi. Disarankan coaching untuk teller dengan skor rendah.`;
      } else {
        interaction = `Perhatian: hanya ${smilePct}% sesi menunjukkan senyum dalam 7 hari. Segera lakukan evaluasi standar layanan.`;
      }

      // Teller perlu coaching
      let worstTellerText = null;
      if (worstTeller && worstTeller.avg_smile !== null) {
        const worstPct = Math.round(Number(worstTeller.avg_smile) * 100);
        worstTellerText = `${worstTeller.nama} — smile score ${worstPct}% (${worstTeller.sesi} sesi)`;
      }

      // Ringkasan satu kalimat
      let summary;
      if (smilePct >= 70 && avgDurasi <= 300) {
        summary = "Performa layanan minggu ini sangat baik. Pertahankan standar yang ada.";
      } else if (smilePct >= 40 && avgDurasi <= 300) {
        summary = "Performa layanan cukup baik. Ada ruang untuk peningkatan kualitas interaksi.";
      } else if (avgDurasi > 300 && smilePct < 40) {
        summary = "Performa perlu perhatian serius: durasi dan kualitas senyum di bawah standar.";
      } else if (avgDurasi > 300) {
        summary = "Durasi layanan melebihi SLA. Evaluasi alur dan efisiensi proses layanan.";
      } else {
        summary = "Kualitas senyum teller perlu ditingkatkan. Lakukan coaching rutin.";
      }

      // ── [BARU] Simpan Ringkasan Harian ke ai_insights ─────────────────────
      const hasilInsight = `${summary} | Operasional: ${operational} | Interaksi: ${interaction}`;
      const inputSummary = `Total: ${total} sesi | Smile: ${smilePct}% | Durasi rata-rata: ${Math.round(avgDurasi / 60)} menit`;

      db.query(
        `INSERT INTO ai_insights (tipe_insight, hasil_insight, input_summary, tanggal_generate)
         VALUES ($1, $2, $3, NOW())`,
        ["Ringkasan Harian", hasilInsight, inputSummary],
        (insErr) => {
          if (insErr) console.error("[Dashboard] INSERT ai_insights error:", insErr.message);
        }
      );
      // ── [END BARU] ────────────────────────────────────────────────────────

      res.json({
        success: true,
        operational,
        interaction,
        trend: {
          smile:       smileTrend,
          smileDelta:  Math.abs(smileDelta),
          durasi:      durasiTrend,
          durasiDelta: Math.abs(Math.round(durasiDelta / 60)),
        },
        worstTeller: worstTellerText,
        summary,
        meta: {
          totalSesi:      total,
          smilePct,
          avgDurasiMenit: Math.round(avgDurasi / 60),
        },
      });
    });
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/insight-history
// [BARU] Membaca 10 ai_insights terbaru dari database
// ─────────────────────────────────────────────────────────────────────────────
exports.getInsightHistory = (req, res) => {
  const limit = Math.min(50, parseInt(req.query.limit, 10) || 10);

  const sql = `
    SELECT id_insight, tipe_insight, hasil_insight, input_summary, tanggal_generate
    FROM ai_insights
    ORDER BY tanggal_generate DESC
    LIMIT $1
  `;

  db.query(sql, [limit], (err, rows) => {
    if (err) {
      console.error("[Dashboard] getInsightHistory error:", err);
      return res.status(500).json({ success: false, message: "Gagal mengambil riwayat insight." });
    }
    return res.json({ success: true, data: rows || [] });
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// generateDailySummaryInsight
// [BARU] Dipanggil oleh cron job setiap hari jam 18:00
// Menghitung ringkasan hari ini dan menyimpannya ke ai_insights
// ─────────────────────────────────────────────────────────────────────────────
function generateDailySummaryInsight() {
  const sql = `
    SELECT
      COUNT(*)                                                               AS total,
      SUM(CASE WHEN status_deteksi = 'Terdeteksi' THEN 1 ELSE 0 END)        AS terdeteksi,
      AVG(smile_score_avg)                                                   AS avg_smile,
      AVG(durasi_layanan)                                                    AS avg_durasi,
      SUM(CASE WHEN durasi_layanan > 300 THEN 1 ELSE 0 END)                 AS pelanggaran_sla
    FROM activity_logs
    WHERE waktu_selesai::date = CURRENT_DATE
  `;

  db.query(sql, (err, rows) => {
    if (err) {
      console.error("[Cron 18:00] Query error:", err.message);
      return;
    }

    const r = rows?.[0];
    const total = Number(r?.total) || 0;

    if (total === 0) {
      console.log("[Cron 18:00] Tidak ada sesi hari ini, skip generate insight.");
      return;
    }

    const terdeteksi = Number(r?.terdeteksi) || 0;
    const avgSmile = Number(r?.avg_smile) || 0;
    const avgDurasi = Number(r?.avg_durasi) || 0;
    const smilePct = Math.round((terdeteksi / total) * 100);
    const pelanggaran = Number(r?.pelanggaran_sla) || 0;

    const hasilInsight =
      `Ringkasan harian per 18:00 WIB: Total ${total} sesi selesai hari ini. ` +
      `Smile score rata-rata ${Math.round(avgSmile * 100)}%, ` +
      `${smilePct}% sesi senyum terdeteksi. ` +
      `Rata-rata durasi layanan ${Math.round(avgDurasi / 60)} menit. ` +
      (pelanggaran > 0 ? `${pelanggaran} sesi melebihi SLA 5 menit.` : `Semua sesi dalam SLA.`);

    const inputSummary = `Harian | Total: ${total} | Smile: ${smilePct}% | Avg Durasi: ${Math.round(avgDurasi / 60)}m | Pelanggaran SLA: ${pelanggaran}`;

    db.query(
      `INSERT INTO ai_insights (tipe_insight, hasil_insight, input_summary, tanggal_generate)
       VALUES ($1, $2, $3, NOW())`,
      ["Ringkasan Harian", hasilInsight, inputSummary],
      (insErr) => {
        if (insErr) {
          console.error("[Cron 18:00] INSERT ai_insights error:", insErr.message);
        } else {
          console.log("[Cron 18:00] Ringkasan harian berhasil disimpan ke ai_insights.");
        }
      }
    );
  });
}

exports.generateDailySummaryInsight = generateDailySummaryInsight;
