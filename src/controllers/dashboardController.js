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
      COUNT(DISTINCT ss.id_petugas) AS aktif,
      (SELECT COUNT(*) FROM users WHERE role = 'teller' AND status_aktif = true) AS total
    FROM service_sessions ss
    WHERE ss.waktu_mulai::date = CURRENT_DATE
  `;
  const qCS = `
    SELECT
      COUNT(DISTINCT ss.id_petugas) AS aktif,
      (SELECT COUNT(*) FROM users WHERE role = 'cs' AND status_aktif = true) AS total
    FROM service_sessions ss
    JOIN petugas t ON ss.id_petugas = t.id_petugas
    JOIN users u   ON t.id_user    = u.id_user
    WHERE ss.waktu_mulai::date = CURRENT_DATE
      AND u.role = 'cs'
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
  const queries = { qSesi, qDurasi, qSmile, qTeller, qSmileStatus, qCS };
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
      const csAktif     = Number(results.qCS?.aktif)              || 0;
      const csTotal     = Number(results.qCS?.total)              || 0;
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
        csAktif,
        csTotal,
        sesiNote: totalSesi === 0 ? "Belum ada sesi hari ini" : `${totalSesi} sesi selesai`,
        durasiNote,
        smileNote,
        tellerNote: tellerTotal > 0
          ? `${tellerTotal - tellerAktif} teller belum melayani`
          : "Data teller tidak tersedia",
        csNote: csTotal > 0
          ? `${csTotal - csAktif} CS belum melayani`
          : "Data CS tidak tersedia",
      });
    });
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/chart?period=day|week|month|year
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/chart?period=day|week|month|year&role=teller|cs&tellerId=...
// ─────────────────────────────────────────────────────────────────────────────
exports.getChart = (req, res) => {
  const period = req.query.period || "day";
  const tellerId = parseTellerId(req.query.tellerId || req.query.petugasId);
  const role = req.query.role; // "teller" | "cs"

  // Base JOIN untuk filter berdasarkan role user / petugas
  const joinClause = `
    JOIN petugas p ON al.id_petugas = p.id_petugas
    JOIN users u ON p.id_user = u.id_user
  `;

  let filterWhere = "";
  let filterParams = [];

  if (tellerId) {
    filterWhere = " AND al.id_petugas = $1";
    filterParams = [tellerId];
  } else if (role) {
    filterWhere = " AND LOWER(u.role::text) = LOWER($1)";
    filterParams = [role];
  }

  // Formula normalisasi smile_score (menangani skala 0..1 dan 0..100)
  const smileExpr = "AVG(CASE WHEN al.smile_score_avg <= 1 THEN al.smile_score_avg * 100 ELSE al.smile_score_avg END)";

  // Step 1: cari tanggal/bulan/tahun terakhir yang ada data sesuai filter
  const metaSql = `
    SELECT
      TO_CHAR(MAX(al.waktu_selesai), 'YYYY-MM-DD')    AS max_date,
      EXTRACT(MONTH FROM MAX(al.waktu_selesai))::int  AS max_month,
      EXTRACT(YEAR FROM MAX(al.waktu_selesai))::int   AS max_year
    FROM activity_logs al
    ${joinClause}
    WHERE al.waktu_selesai IS NOT NULL${filterWhere}
  `;

  db.query(metaSql, filterParams, (err, meta) => {
    if (err || !meta?.[0] || !meta[0].max_date) {
      return res.json({ success: true, labels: [], volume: [], smileAvg: [], isEmpty: true });
    }

    const maxDate  = meta[0].max_date  || new Date().toISOString().slice(0, 10);
    const maxMonth = meta[0].max_month || new Date().getMonth() + 1;
    const maxYear  = meta[0].max_year  || new Date().getFullYear();

    // Helper untuk menyusun klausa WHERE filter sekunder dengan offset param
    const makeFilterWhere = (startIdx) => {
      if (tellerId) return ` AND al.id_petugas = $${startIdx}`;
      if (role) return ` AND LOWER(u.role::text) = LOWER($${startIdx})`;
      return "";
    };

    let sql = "";
    let params = [];

    if (period === "day") {
      const fw = makeFilterWhere(2);
      sql = `
        SELECT
          LPAD(EXTRACT(HOUR FROM al.waktu_selesai)::text, 2, '0') || ':00' AS label,
          COUNT(*) AS volume,
          ${smileExpr} AS smile_avg
        FROM activity_logs al
        ${joinClause}
        WHERE al.waktu_selesai::date = $1${fw}
        GROUP BY EXTRACT(HOUR FROM al.waktu_selesai)
        ORDER BY EXTRACT(HOUR FROM al.waktu_selesai)
      `;
      params = [maxDate, ...filterParams];

    } else if (period === "week") {
      const fw = makeFilterWhere(3);
      sql = `
        SELECT
          TO_CHAR(al.waktu_selesai::date, 'DD/MM') AS label,
          COUNT(*) AS volume,
          ${smileExpr} AS smile_avg
        FROM activity_logs al
        ${joinClause}
        WHERE al.waktu_selesai::date >= ($1::date - INTERVAL '6 days')
          AND al.waktu_selesai::date <= $2::date${fw}
        GROUP BY al.waktu_selesai::date
        ORDER BY al.waktu_selesai::date
      `;
      params = [maxDate, maxDate, ...filterParams];

    } else if (period === "month") {
      const fw = makeFilterWhere(3);
      sql = `
        SELECT
          'Mg ' || (EXTRACT(WEEK FROM al.waktu_selesai) - EXTRACT(WEEK FROM DATE_TRUNC('month', al.waktu_selesai)) + 1)::int AS label,
          COUNT(*) AS volume,
          ${smileExpr} AS smile_avg
        FROM activity_logs al
        ${joinClause}
        WHERE EXTRACT(YEAR FROM al.waktu_selesai) = $1
          AND EXTRACT(MONTH FROM al.waktu_selesai) = $2${fw}
        GROUP BY EXTRACT(WEEK FROM al.waktu_selesai), DATE_TRUNC('month', al.waktu_selesai)
        ORDER BY EXTRACT(WEEK FROM al.waktu_selesai)
      `;
      params = [maxYear, maxMonth, ...filterParams];

    } else {
      // year
      const fw = makeFilterWhere(2);
      sql = `
        SELECT
          TO_CHAR(DATE_TRUNC('month', al.waktu_selesai), 'Mon') AS label,
          COUNT(*) AS volume,
          ${smileExpr} AS smile_avg
        FROM activity_logs al
        ${joinClause}
        WHERE EXTRACT(YEAR FROM al.waktu_selesai) = $1${fw}
        GROUP BY DATE_TRUNC('month', al.waktu_selesai)
        ORDER BY DATE_TRUNC('month', al.waktu_selesai)
      `;
      params = [maxYear, ...filterParams];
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
      t.id_petugas,
      t.kode_petugas,
      u.nama,
      u.role
    FROM petugas t
    INNER JOIN users u ON t.id_user = u.id_user
    WHERE u.role IN ('teller', 'cs')
      AND u.status_aktif = true
      AND t.status_aktif = true
    ORDER BY u.role ASC, u.nama ASC, t.kode_petugas ASC
  `;

  db.query(sql, (err, rows) => {
    if (err) {
      console.error("[Dashboard] chart tellers error:", err);
      return res.status(500).json({ success: false, message: "Gagal mengambil data petugas." });
    }

    res.json({
      success: true,
      data: rows.map((row) => ({
        id_teller:    row.id_petugas,
        id_petugas:   row.id_petugas,
        kode_teller:  row.kode_petugas,
        kode_petugas: row.kode_petugas,
        nama:         row.nama,
        role:         row.role,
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

  // Query 4: Rata-rata smile per teller & CS (7 hari, min 1 sesi)
  const qTellers = `
    SELECT
      u.nama,
      u.role,
      AVG(al.smile_score_avg) AS avg_smile,
      COUNT(*)                AS sesi
    FROM activity_logs al
    LEFT JOIN petugas t ON al.id_petugas = t.id_petugas
    LEFT JOIN users   u ON t.id_user     = u.id_user
    WHERE al.waktu_selesai >= NOW() - INTERVAL '7 days'
      AND u.nama IS NOT NULL
      AND u.role IN ('teller', 'cs')
    GROUP BY al.id_petugas, u.nama, u.role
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
      const roleLabel = (r) => r === "cs" ? "CS" : "Teller";
      if (smilePct >= 70) {
        interaction = `Kualitas interaksi sangat baik — ${smilePct}% sesi menunjukkan senyum terdeteksi dalam 7 hari.`;
        if (bestTeller) {
          const best = bestTeller;
          interaction += ` ${roleLabel(best.role)} terbaik: ${best.nama} (${Math.round(Number(best.avg_smile) * 100)}%).`;
        }
      } else if (smilePct >= 40) {
        interaction = `Kualitas interaksi cukup — ${smilePct}% sesi senyum terdeteksi. Disarankan coaching untuk Teller/CS dengan skor rendah.`;
      } else {
        interaction = `Perhatian: hanya ${smilePct}% sesi menunjukkan senyum dalam 7 hari. Segera lakukan evaluasi standar layanan Teller & CS.`;
      }

      // Teller/CS perlu coaching
      let worstTellerText = null;
      if (worstTeller && worstTeller.avg_smile !== null) {
        const worstPct = Math.round(Number(worstTeller.avg_smile) * 100);
        const wRole = roleLabel(worstTeller.role);
        worstTellerText = `${wRole} ${worstTeller.nama} — smile score ${worstPct}% (${worstTeller.sesi} sesi)`;
      }

      // Ringkasan satu kalimat
      let summary;
      if (smilePct >= 70 && avgDurasi <= 300) {
        summary = "Performa layanan Teller & CS minggu ini sangat baik. Pertahankan standar yang ada.";
      } else if (smilePct >= 40 && avgDurasi <= 300) {
        summary = "Performa layanan cukup baik. Ada ruang untuk peningkatan kualitas interaksi Teller & CS.";
      } else if (avgDurasi > 300 && smilePct < 40) {
        summary = "Performa perlu perhatian serius: durasi dan kualitas senyum Teller/CS di bawah standar.";
      } else if (avgDurasi > 300) {
        summary = "Durasi layanan melebihi SLA. Evaluasi alur dan efisiensi proses layanan Teller & CS.";
      } else {
        summary = "Kualitas senyum Teller/CS perlu ditingkatkan. Lakukan coaching rutin.";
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
