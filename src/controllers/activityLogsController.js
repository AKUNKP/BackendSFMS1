/**
 * activityLogsController.js
 *
 * GET /api/activity-logs          — Daftar log (pagination, filter, search)
 * GET /api/activity-logs/summary  — Ringkasan statistik
 * GET /api/activity-logs/export   — Export CSV
 *
 * Dikonversi dari MySQL ke PostgreSQL (Supabase):
 *  - ? → $1, $2, ... (dengan helper buildParams)
 *  - DATE(x) → x::date
 *  - LIKE '%?' → ILIKE $n (case-insensitive di PostgreSQL)
 *  - LIMIT ? OFFSET ? → LIMIT $n OFFSET $m
 */

const db = require("../config/db");

/** Format detik → "Xm Ys" */
function fmtDur(s) {
  if (!s || s <= 0) return "0m 0s";
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

// ─── GET /api/activity-logs ───────────────────────────────────────────────────
exports.getActivityLogs = (req, res) => {
  const page    = Math.max(1, parseInt(req.query.page)  || 1);
  const limit   = Math.min(100, parseInt(req.query.limit) || 20);
  const offset  = (page - 1) * limit;
  const search   = req.query.search   || "";
  const status   = req.query.status   || "";
  const role     = req.query.role     || "";   // "teller" | "cs" | ""
  const tellerId = req.query.tellerId || "";   // id_teller spesifik
  const dateFrom = req.query.dateFrom || "";
  const dateTo   = req.query.dateTo   || "";

  const params = [];
  const where  = [];
  const nextParam = () => `$${params.length + 1}`;

  if (search) {
    const p1 = nextParam(); params.push(`%${search}%`);
    const p2 = nextParam(); params.push(`%${search}%`);
    where.push(`(u.nama ILIKE ${p1} OR t.kode_petugas ILIKE ${p2})`);
  }
  if (status) {
    where.push(`al.status_deteksi = ${nextParam()}`);
    params.push(status);
  }
  if (role) {
    where.push(`u.role = ${nextParam()}`);
    params.push(role);
  }
  if (tellerId) {
    where.push(`al.id_petugas = ${nextParam()}`);
    params.push(parseInt(tellerId, 10));
  }
  if (dateFrom) {
    where.push(`al.waktu_selesai::date >= ${nextParam()}`);
    params.push(dateFrom);
  }
  if (dateTo) {
    where.push(`al.waktu_selesai::date <= ${nextParam()}`);
    params.push(dateTo);
  }

  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const countSql = `
    SELECT COUNT(*) AS total
    FROM activity_logs al
    JOIN petugas t ON al.id_petugas = t.id_petugas
    JOIN users u   ON t.id_user     = u.id_user
    ${whereClause}
  `;

  // Param index untuk LIMIT dan OFFSET (setelah filter params)
  const limitIdx  = params.length + 1;
  const offsetIdx = params.length + 2;

  const dataSql = `
    SELECT
      al.id_log,
      al.id_transaksi,
      al.id_petugas,
      al.waktu_selesai,
      al.durasi_layanan,
      al.smile_score_avg,
      al.status_deteksi,
      u.nama           AS nama_teller,
      u.role           AS role_petugas,
      t.kode_petugas   AS kode_teller,
      ss.recording_url AS recording_url
    FROM activity_logs al
    JOIN petugas t ON al.id_petugas = t.id_petugas
    JOIN users u   ON t.id_user     = u.id_user
    LEFT JOIN service_sessions ss ON al.id_transaksi = ss.id_transaksi
    ${whereClause}
    ORDER BY al.waktu_selesai DESC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  db.query(countSql, params, (cErr, cRows) => {
    if (cErr) {
      console.error("[ActivityLogs] count error:", cErr);
      return res.status(500).json({ message: "Gagal menghitung data." });
    }

    const total = Number(cRows[0]?.total) || 0;

    db.query(dataSql, [...params, limit, offset], (dErr, rows) => {
      if (dErr) {
        console.error("[ActivityLogs] data error:", dErr);
        return res.status(500).json({ message: "Gagal mengambil activity logs." });
      }

      res.json({
        data: rows.map((r) => ({
          id_log:         r.id_log,
          id_transaksi:   r.id_transaksi,
          id_petugas:     r.id_petugas,
          id_teller:      r.id_petugas,
          nama_teller:    r.nama_teller,
          role_petugas:   r.role_petugas || "teller",
          kode_teller:    r.kode_teller,
          waktu_selesai:  r.waktu_selesai,
          durasi_layanan: r.durasi_layanan,
          durasi_fmt:     fmtDur(r.durasi_layanan),
          smile_score:    r.smile_score_avg !== null ? Math.round(Number(r.smile_score_avg) * 100) : null,
          status_deteksi: r.status_deteksi || "—",
          has_recording:  Boolean(r.recording_url),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      });
    });
  });
};

// ─── GET /api/activity-logs/summary ──────────────────────────────────────────
exports.getSummary = (req, res) => {
  const sql = `
    SELECT
      COUNT(*)                                                                   AS total_sesi,
      AVG(durasi_layanan)                                                        AS avg_durasi,
      AVG(smile_score_avg * 100)                                                 AS avg_smile,
      SUM(CASE WHEN status_deteksi = 'Terdeteksi'       THEN 1 ELSE 0 END)      AS terdeteksi,
      SUM(CASE WHEN status_deteksi = 'Kurang'           THEN 1 ELSE 0 END)      AS kurang,
      SUM(CASE WHEN status_deteksi = 'Tidak Senyum'     THEN 1 ELSE 0 END)      AS tidak_senyum,
      SUM(CASE WHEN status_deteksi = 'Tidak Terdeteksi' THEN 1 ELSE 0 END)      AS tidak_terdeteksi,
      SUM(CASE WHEN durasi_layanan > 300                THEN 1 ELSE 0 END)      AS pelanggaran_sla
    FROM activity_logs
  `;

  db.query(sql, (err, rows) => {
    if (err) {
      return res.status(500).json({ message: "Gagal mengambil ringkasan." });
    }

    const r = rows[0];
    res.json({
      total_sesi:       Number(r.total_sesi)       || 0,
      avg_durasi_fmt:   fmtDur(r.avg_durasi),
      avg_smile:        Math.round(Number(r.avg_smile) || 0),
      terdeteksi:       Number(r.terdeteksi)        || 0,
      kurang:           Number(r.kurang)            || 0,
      tidak_senyum:     Number(r.tidak_senyum)      || 0,
      tidak_terdeteksi: Number(r.tidak_terdeteksi)  || 0,
      pelanggaran_sla:  Number(r.pelanggaran_sla)   || 0,
    });
  });
};

// ─── GET /api/activity-logs/export ───────────────────────────────────────────
exports.exportCsv = (req, res) => {
  const dateFrom = req.query.dateFrom || "";
  const dateTo   = req.query.dateTo   || "";
  const status   = req.query.status   || "";

  const params = [];
  const where  = [];
  const nextParam = () => `$${params.length + 1}`;

  if (dateFrom) { where.push(`al.waktu_selesai::date >= ${nextParam()}`); params.push(dateFrom); }
  if (dateTo)   { where.push(`al.waktu_selesai::date <= ${nextParam()}`); params.push(dateTo); }
  if (status)   { where.push(`al.status_deteksi = ${nextParam()}`);       params.push(status); }

  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const sql = `
    SELECT
      al.id_log, al.id_transaksi,
      u.nama AS nama_teller, t.kode_teller,
      al.waktu_selesai, al.durasi_layanan,
      ROUND(al.smile_score_avg * 100) AS smile_score_pct,
      al.status_deteksi
    FROM activity_logs al
    JOIN petugas t ON al.id_petugas = t.id_petugas
    JOIN users u   ON t.id_user     = u.id_user
    ${whereClause}
    ORDER BY al.waktu_selesai DESC
    LIMIT 5000
  `;

  db.query(sql, params, (err, rows) => {
    if (err) {
      return res.status(500).json({ message: "Gagal export data." });
    }

    const header = "ID Log,ID Transaksi,Nama Teller,Kode Teller,Waktu Selesai,Durasi (detik),Smile Score (%),Status Deteksi\n";
    const csv = rows.map((r) =>
      [r.id_log, r.id_transaksi, `"${r.nama_teller}"`, r.kode_teller,
       r.waktu_selesai ? new Date(r.waktu_selesai).toISOString() : "",
       r.durasi_layanan || 0, r.smile_score_pct || 0, r.status_deteksi || ""].join(",")
    ).join("\n");

    const filename = `activity_logs_${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(header + csv);
  });
};
