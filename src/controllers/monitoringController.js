/**
 * monitoringController.js — Controller for AI Monitoring with Supabase PostgreSQL.
 *
 * Manages service_sessions, smile_detections, activity_logs,
 * ai_insights, dan session_insight tables.
 *
 * Dikonversi dari MySQL ke PostgreSQL (Supabase):
 *  - INSERT ... → tambah RETURNING untuk mendapatkan insertId
 *  - result.insertId → rows[0].id_transaksi (dari RETURNING)
 *  - result.affectedRows → result.rowCount (dari pg)
 *  - TIMESTAMPDIFF(SECOND, a, b) → EXTRACT(EPOCH FROM (b - a))::int
 *  - NOW() → NOW() (tetap valid)
 *  - DELETE ... JOIN (MySQL) → DELETE ... WHERE id IN (subquery)
 *  - ? → $1, $2, ...
 */

const db = require("../config/db");

// ─── Helper: Generate teks insight dari data sesi ──────────────────────────
/**
 * Membuat 2 baris insight per sesi:
 *  1. 'Performa Teller'  — analisis durasi & SLA
 *  2. 'Analisis Senyum'  — analisis smile score & kategori
 *
 * Kemudian INSERT ke ai_insights dan session_insight.
 */
function generateAndSaveInsight(idTransaksi, durasiLayanan, smileAvg, statusDeteksi, namaTeller) {
  // ── Insight 1: Performa Teller ──────────────────────────────────────────
  const durasiMenit = Math.round(durasiLayanan / 60);
  let hasilPerforma;
  if (durasiLayanan === 0) {
    hasilPerforma = `${namaTeller} menyelesaikan sesi tanpa durasi tercatat.`;
  } else if (durasiLayanan <= 300) {
    hasilPerforma = `${namaTeller} menyelesaikan layanan dalam ${durasiMenit} menit — dalam batas SLA 5 menit.`;
  } else {
    hasilPerforma = `${namaTeller} melebihi SLA dengan durasi ${durasiMenit} menit. Evaluasi alur layanan disarankan.`;
  }
  const inputPerforma = `Sesi #${idTransaksi} | Durasi: ${durasiLayanan}s | Status SLA: ${durasiLayanan <= 300 ? "Lulus" : "Melanggar"}`;

  // ── Insight 2: Analisis Senyum ──────────────────────────────────────────
  const smilePct = Math.round(smileAvg * 100);
  let hasilSenyum;
  if (statusDeteksi === "Terdeteksi") {
    hasilSenyum = `Ekspresi positif terdeteksi pada sesi ini. Smile score rata-rata ${smilePct}% — kualitas interaksi baik.`;
  } else if (statusDeteksi === "Kurang") {
    hasilSenyum = `Smile score ${smilePct}% pada sesi ini masih di bawah standar. Disarankan coaching untuk meningkatkan ekspresi layanan.`;
  } else if (statusDeteksi === "Tidak Senyum") {
    hasilSenyum = `Tidak terdeteksi senyum yang memadai pada sesi ini (score ${smilePct}%). Perlu perhatian segera.`;
  } else {
    hasilSenyum = `Wajah tidak terdeteksi dengan baik pada sesi ini. Pastikan pencahayaan dan posisi kamera optimal.`;
  }
  const inputSenyum = `Sesi #${idTransaksi} | Smile Score: ${smilePct}% | Status: ${statusDeteksi}`;

  // ── INSERT ke ai_insights (Performa Teller) ────────────────────────────
  const insightQuery1 = `
    INSERT INTO ai_insights (tipe_insight, hasil_insight, input_summary, tanggal_generate)
    VALUES ($1, $2, $3, NOW())
    RETURNING id_insight
  `;

  db.query(insightQuery1, ["Performa Teller", hasilPerforma, inputPerforma], (err1, rows1) => {
    if (err1) {
      console.error("[Monitoring] INSERT ai_insights (Performa) error:", err1.message);
      return;
    }
    const idInsight1 = rows1?.[0]?.id_insight;
    if (idInsight1) {
      db.query(
        "INSERT INTO session_insight (id_transaksi, id_insight) VALUES ($1, $2)",
        [idTransaksi, idInsight1],
        (err) => { if (err) console.error("[Monitoring] INSERT session_insight (Performa) error:", err.message); }
      );
    }
  });

  // ── INSERT ke ai_insights (Analisis Senyum) ───────────────────────────
  const insightQuery2 = `
    INSERT INTO ai_insights (tipe_insight, hasil_insight, input_summary, tanggal_generate)
    VALUES ($1, $2, $3, NOW())
    RETURNING id_insight
  `;

  db.query(insightQuery2, ["Analisis Senyum", hasilSenyum, inputSenyum], (err2, rows2) => {
    if (err2) {
      console.error("[Monitoring] INSERT ai_insights (Senyum) error:", err2.message);
      return;
    }
    const idInsight2 = rows2?.[0]?.id_insight;
    if (idInsight2) {
      db.query(
        "INSERT INTO session_insight (id_transaksi, id_insight) VALUES ($1, $2)",
        [idTransaksi, idInsight2],
        (err) => { if (err) console.error("[Monitoring] INSERT session_insight (Senyum) error:", err.message); }
      );
    }
  });
}

/**
 * POST /api/monitoring/session/start
 *
 * Start a new monitoring session when nasabah is detected.
 * Inserts a row into service_sessions.
 *
 * Body: { id_teller: number }
 * Returns: { success: true, id_transaksi: number }
 */
function startSession(req, res) {
  const { id_teller } = req.body || {};

  if (!id_teller) {
    return res.status(400).json({
      success: false,
      message: "id_teller wajib diisi.",
    });
  }

  // PostgreSQL: gunakan RETURNING untuk mendapatkan id yang baru dibuat
  const query = `
    INSERT INTO service_sessions (id_teller, waktu_mulai, metode_input, status_selesai)
    VALUES ($1, NOW(), 'camera', false)
    RETURNING id_transaksi
  `;

  db.query(query, [id_teller], (err, rows) => {
    if (err) {
      console.error("[Monitoring] startSession error:", err);
      return res.status(500).json({
        success: false,
        message: "Gagal memulai sesi monitoring.",
      });
    }

    return res.json({
      success: true,
      id_transaksi: rows[0].id_transaksi,
      message: "Sesi monitoring dimulai.",
    });
  });
}

/**
 * POST /api/monitoring/session/stop
 *
 * Stop a monitoring session. Updates service_sessions with end time and duration.
 * Also creates an activity_logs entry with the average smile score.
 * [BARU] Generates ai_insights and session_insight records automatically.
 *
 * Body: { id_transaksi: number }
 */
function stopSession(req, res) {
  const { id_transaksi } = req.body || {};

  if (!id_transaksi) {
    return res.status(400).json({
      success: false,
      message: "id_transaksi wajib diisi.",
    });
  }

  // 1. Update service_sessions
  const updateQuery = `
    UPDATE service_sessions
    SET waktu_selesai   = NOW(),
        durasi_layanan  = EXTRACT(EPOCH FROM (NOW() - waktu_mulai))::int,
        status_selesai  = true
    WHERE id_transaksi = $1 AND status_selesai = false
    RETURNING id_transaksi
  `;

  db.query(updateQuery, [id_transaksi], (err, updateRows, updateResult) => {
    if (err) {
      console.error("[Monitoring] stopSession update error:", err);
      return res.status(500).json({
        success: false,
        message: "Gagal menghentikan sesi monitoring.",
      });
    }

    if (!updateRows || updateRows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Sesi tidak ditemukan atau sudah selesai.",
      });
    }

    // 2. Calculate average smile score for this session
    const avgQuery = `
      SELECT
        AVG(smile_score) AS smile_score_avg,
        COUNT(*) AS detection_count
      FROM smile_detections
      WHERE id_transaksi = $1
    `;

    db.query(avgQuery, [id_transaksi], (avgErr, avgRows) => {
      const smileAvg = Number(avgRows?.[0]?.smile_score_avg) || 0;
      const detectionCount = Number(avgRows?.[0]?.detection_count) || 0;

      // Determine status_deteksi
      let statusDeteksi = "Tidak Terdeteksi";
      if (detectionCount > 0) {
        if (smileAvg >= 0.6) statusDeteksi = "Terdeteksi";
        else if (smileAvg >= 0.3) statusDeteksi = "Kurang";
        else statusDeteksi = "Tidak Senyum";
      }

      // 3. Get session info for activity_logs
      const sessionQuery = `
        SELECT ss.id_teller, ss.durasi_layanan, u.nama
        FROM service_sessions ss
        JOIN tellers t ON ss.id_teller = t.id_teller
        JOIN users u ON t.id_user = u.id_user
        WHERE ss.id_transaksi = $1
      `;

      db.query(sessionQuery, [id_transaksi], (sessionErr, sessionRows) => {
        const session = sessionRows?.[0];
        const idTeller = session?.id_teller;
        const durasiLayanan = Number(session?.durasi_layanan) || 0;
        const namaTeller = session?.nama || "Teller";

        // 4. Insert activity_logs
        const logQuery = `
          INSERT INTO activity_logs (id_transaksi, id_teller, waktu_selesai, durasi_layanan, smile_score_avg, status_deteksi)
          VALUES ($1, $2, NOW(), $3, $4, $5)
        `;

        db.query(
          logQuery,
          [id_transaksi, idTeller, durasiLayanan, smileAvg, statusDeteksi],
          (logErr) => {
            if (logErr) {
              console.error("[Monitoring] activity_logs insert error:", logErr);
            }
          }
        );

        // 5. [BARU] Generate & simpan ai_insights + session_insight
        generateAndSaveInsight(id_transaksi, durasiLayanan, smileAvg, statusDeteksi, namaTeller);

        return res.json({
          success: true,
          message: "Sesi monitoring selesai.",
          data: {
            id_transaksi,
            durasi_layanan: durasiLayanan,
            smile_score_avg: Math.round(smileAvg * 100) / 100,
            status_deteksi: statusDeteksi,
            detection_count: detectionCount,
          },
        });
      });
    });
  });
}

/**
 * POST /api/monitoring/smile
 *
 * Save a smile detection data point.
 * Frontend sends this every ~5 seconds during monitoring.
 *
 * Body: { id_transaksi: number, smile_score: float (0-1), kategori: string }
 */
function saveSmileDetection(req, res) {
  const { id_transaksi, smile_score, kategori } = req.body || {};

  if (!id_transaksi || smile_score === undefined) {
    return res.status(400).json({
      success: false,
      message: "id_transaksi dan smile_score wajib diisi.",
    });
  }

  const query = `
    INSERT INTO smile_detections (id_transaksi, smile_score, kategori, waktu_deteksi)
    VALUES ($1, $2, $3, NOW())
  `;

  db.query(query, [id_transaksi, smile_score, kategori || "Netral"], (err) => {
    if (err) {
      console.error("[Monitoring] saveSmileDetection error:", err);
      return res.status(500).json({
        success: false,
        message: "Gagal menyimpan data smile detection.",
      });
    }

    return res.json({ success: true });
  });
}

/**
 * GET /api/monitoring/session/:id
 *
 * Get current session info including live duration.
 */
function getSession(req, res) {
  const { id } = req.params;

  const query = `
    SELECT
      ss.id_transaksi,
      ss.id_teller,
      ss.waktu_mulai,
      ss.waktu_selesai,
      ss.durasi_layanan,
      ss.status_selesai,
      EXTRACT(EPOCH FROM (NOW() - ss.waktu_mulai))::int AS durasi_live,
      u.nama AS nama_teller
    FROM service_sessions ss
    JOIN tellers t ON ss.id_teller = t.id_teller
    JOIN users u ON t.id_user = u.id_user
    WHERE ss.id_transaksi = $1
  `;

  db.query(query, [id], (err, rows) => {
    if (err) {
      return res.status(500).json({ success: false, message: "Gagal mengambil data sesi." });
    }

    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, message: "Sesi tidak ditemukan." });
    }

    return res.json({ success: true, data: rows[0] });
  });
}

/**
 * GET /api/monitoring/teller-id/:userId
 *
 * Get teller ID from user ID (needed because frontend stores user.id, not teller.id_teller).
 */
function getTellerIdByUserId(req, res) {
  const { userId } = req.params;

  const query = `
    SELECT id_teller FROM tellers WHERE id_user = $1 AND status_aktif = true LIMIT 1
  `;

  db.query(query, [userId], (err, rows) => {
    if (err) {
      return res.status(500).json({ success: false, message: "Gagal mengambil data teller." });
    }

    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, message: "Teller tidak ditemukan." });
    }

    return res.json({ success: true, id_teller: rows[0].id_teller });
  });
}

/**
 * GET /api/monitoring/session/:id/insights
 * [BARU] Mengambil insight yang terhubung ke suatu sesi (via session_insight).
 */
function getSessionInsights(req, res) {
  const { id } = req.params;

  const query = `
    SELECT
      ai.id_insight,
      ai.tipe_insight,
      ai.hasil_insight,
      ai.input_summary,
      ai.tanggal_generate
    FROM session_insight si
    JOIN ai_insights ai ON si.id_insight = ai.id_insight
    WHERE si.id_transaksi = $1
    ORDER BY ai.tanggal_generate DESC
  `;

  db.query(query, [id], (err, rows) => {
    if (err) {
      return res.status(500).json({ success: false, message: "Gagal mengambil insight sesi." });
    }
    return res.json({ success: true, data: rows || [] });
  });
}

/**
 * DELETE /api/monitoring/cleanup
 *
 * Hapus data smile_detections lama untuk menjaga DB tidak penuh.
 * Default: hapus data lebih dari 30 hari.
 */
function cleanupOldDetections(req, res) {
  const days = parseInt(req.query.days, 10) || 30;

  if (days < 1 || days > 365) {
    return res.status(400).json({
      success: false,
      message: "Parameter days harus antara 1-365.",
    });
  }

  const deleteDetectionsQuery = `
    DELETE FROM smile_detections
    WHERE id_transaksi IN (
      SELECT ss.id_transaksi
      FROM service_sessions ss
      WHERE ss.status_selesai = true
        AND ss.waktu_selesai < NOW() - ($1 || ' days')::interval
    )
  `;

  db.query(deleteDetectionsQuery, [days], (err, rows, result) => {
    if (err) {
      console.error("[Monitoring] cleanup smile_detections error:", err);
      return res.status(500).json({ success: false, message: "Gagal menghapus data deteksi lama." });
    }

    const deletedDetections = result?.rowCount || 0;

    return res.json({
      success: true,
      message: `Cleanup selesai. Data lebih dari ${days} hari dihapus.`,
      deleted: {
        smile_detections: deletedDetections,
      },
    });
  });
}

module.exports = {
  startSession,
  stopSession,
  saveSmileDetection,
  getSession,
  getTellerIdByUserId,
  getSessionInsights,
  cleanupOldDetections,
};
