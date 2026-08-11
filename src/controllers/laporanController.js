/**
 * laporanController.js — Laporan & Analitik
 *
 * GET /api/laporan/stats         — Statistik periode
 * GET /api/laporan/teller-rank   — Ranking teller
 * GET /api/laporan/smile-trend   — Tren smile score
 * GET /api/laporan/export-csv    — Export CSV  (+ upload Supabase Storage + INSERT reports)
 * GET /api/laporan/export-excel  — Export Excel (.xlsx) (+ upload + INSERT reports)
 * GET /api/laporan/export-pdf    — Export PDF  (+ upload + INSERT reports)
 * GET /api/laporan/export-word   — Export Word (.docx) (+ upload + INSERT reports)
 * GET /api/laporan/history       — Riwayat laporan dari tabel reports
 *
 * Dikonversi dari MySQL ke PostgreSQL (Supabase):
 *  - CURDATE()                          → CURRENT_DATE
 *  - DATE_SUB(CURDATE(), INTERVAL x DAY)→ CURRENT_DATE - INTERVAL 'x days'
 *  - DATE_FORMAT(x, '%d/%m')            → TO_CHAR(x, 'DD/MM')
 *  - DATE_FORMAT(x, '%b')               → TO_CHAR(x, 'Mon')
 *  - YEAR(x) / MONTH(x)                 → EXTRACT(YEAR/MONTH FROM x)
 *  - DATE(x) = CURDATE()                → x::date = CURRENT_DATE
 *  - ? → tidak ada params di helper (SQL dibangun sebagai string literal)
 */

const db      = require("../config/db");
const PDFDocument = require("pdfkit");
const ExcelJS = require("exceljs");
const {
  Document, Packer, Paragraph, Table, TableRow, TableCell,
  TextRun, HeadingLevel, AlignmentType, WidthType,
} = require("docx");

// Nama file path prefix (sesuai pola data di ERD, tanpa upload ke Storage)
const REPORT_PATH_PREFIX = "/reports";

/**
 * Simpan record ke tabel reports (tanpa upload ke Storage).
 * file_path diisi dengan path deskriptif, sesuai pola ERD:
 *   contoh: /reports/laporan_today_2026-06-27.pdf
 *
 * @param {string} filename   - nama file (e.g. 'laporan_today_2026-06-27.pdf')
 * @param {string} jenisFile  - 'PDF' | 'Excel' | 'CSV' | 'Word'
 * @param {number} idUser     - dari req.user.id (JWT)
 */
function saveReportRecord(filename, jenisFile, idUser) {
  const filePath = `${REPORT_PATH_PREFIX}/${filename}`;
  db.query(
    `INSERT INTO reports (id_user, tanggal_generate, jenis_file, file_path)
     VALUES ($1, NOW(), $2, $3)`,
    [idUser || null, jenisFile, filePath],
    (err) => {
      if (err) console.error("[Reports] INSERT reports error:", err.message);
      else console.log(`[Reports] Laporan ${jenisFile} dicatat: ${filePath}`);
    }
  );
}


function fmtDur(s) {
  if (!s || s <= 0) return "0m 0s";
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

/**
 * Menghasilkan filter SQL PostgreSQL berdasarkan period.
 * Tidak menggunakan parameter binding karena nilai period sudah divalidasi secara enum.
 */
function getPeriodFilter(period, alias = "al") {
  switch (period) {
    case "week":
      return `${alias}.waktu_selesai >= CURRENT_DATE - INTERVAL '6 days'`;
    case "month":
      return `EXTRACT(YEAR FROM ${alias}.waktu_selesai) = EXTRACT(YEAR FROM CURRENT_DATE)
        AND EXTRACT(MONTH FROM ${alias}.waktu_selesai) = EXTRACT(MONTH FROM CURRENT_DATE)`;
    case "all":
      return "1=1";
    default: // today
      return `${alias}.waktu_selesai::date = CURRENT_DATE`;
  }
}

function getPrevFilter(period, alias = "al") {
  switch (period) {
    case "week":
      return `${alias}.waktu_selesai >= CURRENT_DATE - INTERVAL '13 days'
        AND ${alias}.waktu_selesai < CURRENT_DATE - INTERVAL '6 days'`;
    case "month":
      return `EXTRACT(YEAR FROM ${alias}.waktu_selesai) = EXTRACT(YEAR FROM CURRENT_DATE - INTERVAL '1 month')
        AND EXTRACT(MONTH FROM ${alias}.waktu_selesai) = EXTRACT(MONTH FROM CURRENT_DATE - INTERVAL '1 month')`;
    case "all":
      return "1=0";
    default: // today
      return `${alias}.waktu_selesai::date = CURRENT_DATE - INTERVAL '1 day'`;
  }
}

// ─── Helper: ambil data laporan lengkap ──────────────────────────────────────
function fetchLaporanData(period, callback) {
  const dateFilter = getPeriodFilter(period);

  const statsSql = `
    SELECT
      COUNT(*)                                                                        AS total_sesi,
      AVG(al.durasi_layanan)                                                          AS avg_durasi,
      AVG(al.smile_score_avg * 100)                                                   AS avg_smile,
      SUM(CASE WHEN al.status_deteksi = 'Terdeteksi'                THEN 1 ELSE 0 END) AS terdeteksi,
      SUM(CASE WHEN al.status_deteksi IN ('Kurang','Tidak Senyum')  THEN 1 ELSE 0 END) AS kurang,
      SUM(CASE WHEN al.durasi_layanan > 300                         THEN 1 ELSE 0 END) AS pelanggaran_sla,
      MIN(al.smile_score_avg * 100)                                                   AS smile_min,
      MAX(al.smile_score_avg * 100)                                                   AS smile_max
    FROM activity_logs al
    WHERE ${dateFilter}
  `;

  const tellerCountSql = `
    SELECT COUNT(*) AS jumlah_teller
    FROM users
    WHERE role = 'teller' AND status_aktif = true
  `;

  const csCountSql = `
    SELECT COUNT(*) AS jumlah_cs
    FROM users
    WHERE role = 'cs' AND status_aktif = true
  `;

  const rankSql = `
    SELECT
      u.nama, t.kode_petugas AS kode_teller,
      COUNT(al.id_log)               AS jumlah_sesi,
      AVG(al.smile_score_avg * 100)  AS avg_smile,
      AVG(al.durasi_layanan)         AS avg_durasi,
      SUM(CASE WHEN al.status_deteksi = 'Terdeteksi' THEN 1 ELSE 0 END) AS terdeteksi,
      SUM(CASE WHEN al.durasi_layanan > 300           THEN 1 ELSE 0 END) AS pelanggaran_sla
    FROM activity_logs al
    JOIN petugas t ON al.id_petugas = t.id_petugas
    JOIN users u   ON t.id_user     = u.id_user
    WHERE ${dateFilter}
    GROUP BY al.id_petugas, u.nama, t.kode_petugas
    ORDER BY avg_smile DESC
  `;

  let done = 0;
  let statsRow = null, tellerCount = 0, csCount = 0, rankRows = [];
  let hasError = null;

  const check = () => {
    done++;
    if (done < 4) return;
    if (hasError) return callback(hasError);
    callback(null, { statsRow, tellerCount, csCount, rankRows });
  };

  db.query(statsSql, (err, rows) => {
    if (err) { hasError = err; return check(); }
    statsRow = rows[0];
    check();
  });

  db.query(tellerCountSql, (err, rows) => {
    if (err) { hasError = err; return check(); }
    tellerCount = Number(rows[0]?.jumlah_teller) || 0;
    check();
  });

  db.query(csCountSql, (err, rows) => {
    if (err) { hasError = err; return check(); }
    csCount = Number(rows[0]?.jumlah_cs) || 0;
    check();
  });

  db.query(rankSql, (err, rows) => {
    if (err) { hasError = err; return check(); }
    rankRows = rows;
    check();
  });
}

// ─── GET /api/laporan/stats ───────────────────────────────────────────────────
exports.getStats = (req, res) => {
  const period = req.query.period || "today";

  fetchLaporanData(period, (err, data) => {
    if (err) return res.status(500).json({ message: "Gagal mengambil statistik." });

    const { statsRow: r, tellerCount, csCount } = data;
    const total       = Number(r?.total_sesi)      || 0;
    const terdeteksi  = Number(r?.terdeteksi)      || 0;
    const pelanggaran = Number(r?.pelanggaran_sla) || 0;
    const smileAvg    = Math.round(Number(r?.avg_smile) || 0);
    const avgDur      = Number(r?.avg_durasi)      || 0;
    const kurang      = Number(r?.kurang)          || 0;

    if (period === "all") {
      return sendStatsResponse(
        res,
        { total, terdeteksi, pelanggaran, smileAvg, avgDur, kurang, tellerCount, csCount, r, period },
        null
      );
    }

    const prevFilter = getPrevFilter(period);
    db.query(
      `SELECT COUNT(*) AS ts, AVG(smile_score_avg * 100) AS as2 FROM activity_logs al WHERE ${prevFilter}`,
      (pErr, pRows) => {
        const prev = pRows?.[0] || {};
        const prevTs  = Number(prev.ts)  || 0;
        const prevAs2 = Number(prev.as2) || 0;
        const deltaSesi  = prevTs  > 0 ? Math.round(((total    - prevTs)  / prevTs)  * 100) : null;
        const deltaSmile = prevAs2 > 0 ? Math.round(((smileAvg - prevAs2) / prevAs2) * 100) : null;
        sendStatsResponse(
          res,
          { total, terdeteksi, pelanggaran, smileAvg, avgDur, kurang, tellerCount, csCount, r, period },
          { deltaSesi, deltaSmile }
        );
      }
    );
  });
};

function sendStatsResponse(res, d, delta) {
  const { total, terdeteksi, pelanggaran, smileAvg, avgDur, kurang, tellerCount, csCount, r, period } = d;
  res.json({
    period,
    total_sesi:       total,
    avg_durasi:       fmtDur(avgDur),
    avg_durasi_detik: Math.round(avgDur),
    avg_smile:        smileAvg,
    smile_min:        Math.round(Number(r?.smile_min) || 0),
    smile_max:        Math.round(Number(r?.smile_max) || 0),
    terdeteksi,
    kurang,
    pelanggaran_sla:  pelanggaran,
    jumlah_teller:    tellerCount,
    jumlah_cs:        csCount ?? 0,
    progress_smile:   Math.min(1, smileAvg / 100),
    progress_sla:     total > 0 ? Math.min(1, (total - pelanggaran) / total) : 0,
    progress_senyum:  total > 0 ? Math.min(1, terdeteksi / total) : 0,
    delta_sesi:       delta?.deltaSesi  ?? null,
    delta_smile:      delta?.deltaSmile ?? null,
    note_smile:
      smileAvg >= 85 ? "Di atas standar minimal 85%"
      : smileAvg >= 70 ? "Mendekati standar 85%"
      : "Di bawah standar minimal 85%",
    note_sla:
      pelanggaran === 0 ? "Semua sesi dalam SLA"
      : `${pelanggaran} sesi melebihi SLA 5 menit`,
    note_senyum:
      total > 0 ? `${terdeteksi} dari ${total} sesi senyum terdeteksi`
      : "Belum ada data",
  });
}

// ─── GET /api/laporan/teller-rank ─────────────────────────────────────────────
exports.getTellerRank = (req, res) => {
  const period = req.query.period || "today";
  const role   = req.query.role   || "";  // "" | "teller" | "cs"
  const dateFilter = getPeriodFilter(period);

  const conditions = [dateFilter];
  if (role) conditions.push(`u.role = '${role === "cs" ? "cs" : "teller"}'`);

  const sql = `
    SELECT
      u.nama, u.role, t.kode_petugas AS kode_teller,
      COUNT(al.id_log)               AS jumlah_sesi,
      AVG(al.smile_score_avg * 100)  AS avg_smile,
      AVG(al.durasi_layanan)         AS avg_durasi,
      SUM(CASE WHEN al.status_deteksi = 'Terdeteksi' THEN 1 ELSE 0 END) AS terdeteksi,
      SUM(CASE WHEN al.durasi_layanan > 300           THEN 1 ELSE 0 END) AS pelanggaran_sla
    FROM activity_logs al
    JOIN petugas t ON al.id_petugas = t.id_petugas
    JOIN users u   ON t.id_user     = u.id_user
    WHERE ${conditions.join(" AND ")}
    GROUP BY al.id_petugas, u.nama, u.role, t.kode_petugas
    ORDER BY avg_smile DESC
  `;

  db.query(sql, (err, rows) => {
    if (err) return res.status(500).json({ message: "Gagal mengambil ranking." });
    res.json({
      data: rows.map((r, i) => ({
        rank:            i + 1,
        nama:            r.nama,
        role:            r.role || "teller",
        kode_teller:     r.kode_teller,
        jumlah_sesi:     Number(r.jumlah_sesi) || 0,
        avg_smile:       Math.round(Number(r.avg_smile) || 0),
        avg_durasi:      fmtDur(r.avg_durasi),
        terdeteksi:      Number(r.terdeteksi)      || 0,
        pelanggaran_sla: Number(r.pelanggaran_sla) || 0,
      })),
    });
  });
};

// ─── GET /api/laporan/smile-trend ─────────────────────────────────────────────
exports.getSmileTrend = (req, res) => {
  const period = req.query.period || "week";
  let sql;

  switch (period) {
    case "month":
      sql = `
        SELECT
          TO_CHAR(waktu_selesai, 'DD/MM')    AS label,
          AVG(smile_score_avg * 100)         AS avg_smile,
          COUNT(*)                           AS sesi
        FROM activity_logs
        WHERE EXTRACT(YEAR FROM waktu_selesai) = EXTRACT(YEAR FROM CURRENT_DATE)
          AND EXTRACT(MONTH FROM waktu_selesai) = EXTRACT(MONTH FROM CURRENT_DATE)
        GROUP BY waktu_selesai::date, TO_CHAR(waktu_selesai, 'DD/MM')
        ORDER BY waktu_selesai::date
      `;
      break;
    case "year":
      sql = `
        SELECT
          TO_CHAR(waktu_selesai, 'Mon')      AS label,
          AVG(smile_score_avg * 100)         AS avg_smile,
          COUNT(*)                           AS sesi
        FROM activity_logs
        WHERE EXTRACT(YEAR FROM waktu_selesai) = EXTRACT(YEAR FROM CURRENT_DATE)
        GROUP BY EXTRACT(MONTH FROM waktu_selesai), TO_CHAR(waktu_selesai, 'Mon')
        ORDER BY EXTRACT(MONTH FROM waktu_selesai)
      `;
      break;
    default: // week
      sql = `
        SELECT
          TO_CHAR(waktu_selesai, 'DD/MM')    AS label,
          AVG(smile_score_avg * 100)         AS avg_smile,
          COUNT(*)                           AS sesi
        FROM activity_logs
        WHERE waktu_selesai >= CURRENT_DATE - INTERVAL '6 days'
        GROUP BY waktu_selesai::date, TO_CHAR(waktu_selesai, 'DD/MM')
        ORDER BY waktu_selesai::date
      `;
  }

  db.query(sql, (err, rows) => {
    if (err) return res.status(500).json({ message: "Gagal mengambil tren." });
    res.json({
      labels:   rows.map((r) => r.label),
      smileAvg: rows.map((r) => Math.round(Number(r.avg_smile) || 0)),
      sesi:     rows.map((r) => Number(r.sesi) || 0),
      isEmpty:  rows.length === 0,
    });
  });
};

// ─── Helper: ambil semua baris untuk export ───────────────────────────────────
function fetchExportRows(period, callback) {
  const dateFilter = getPeriodFilter(period);
  const sql = `
    SELECT
      al.id_log, al.id_transaksi,
      u.nama AS nama_teller, t.kode_petugas AS kode_teller,
      al.waktu_selesai, al.durasi_layanan,
      ROUND(al.smile_score_avg * 100) AS smile_pct,
      al.status_deteksi
    FROM activity_logs al
    JOIN petugas t ON al.id_petugas = t.id_petugas
    JOIN users u   ON t.id_user     = u.id_user
    WHERE ${dateFilter}
    ORDER BY al.waktu_selesai DESC
  `;
  db.query(sql, callback);
}

const PERIOD_LABEL = { today: "Hari Ini", week: "7 Hari Terakhir", month: "Bulan Ini", all: "Semua Waktu" };

// ─── GET /api/laporan/export-csv ─────────────────────────────────────────────
exports.exportCsv = (req, res) => {
  const period = req.query.period || "today";
  const idUser = req.user?.id || null;
  fetchExportRows(period, (err, rows) => {
    if (err) return res.status(500).json({ message: "Export CSV gagal." });
    const hdr = "ID Log,ID Transaksi,Nama Teller,Kode Teller,Waktu Selesai,Durasi (detik),Smile Score (%),Status Deteksi\n";
    const csv = rows.map((r) =>
      [r.id_log, r.id_transaksi, `"${r.nama_teller}"`, r.kode_teller,
       r.waktu_selesai ? new Date(r.waktu_selesai).toLocaleString("id-ID") : "",
       r.durasi_layanan || 0, r.smile_pct || 0, r.status_deteksi || ""].join(",")
    ).join("\n");
    const filename = `laporan_${period}_${new Date().toISOString().slice(0, 10)}.csv`;

    // [BARU] Catat ke tabel reports (tanpa upload ke Storage)
    saveReportRecord(filename, "CSV", idUser);

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send("\uFEFF" + hdr + csv);
  });
};

// ─── GET /api/laporan/export-excel ───────────────────────────────────────────
exports.exportExcel = async (req, res) => {
  const period = req.query.period || "today";
  const idUser = req.user?.id || null;
  fetchExportRows(period, async (err, rows) => {
    if (err) return res.status(500).json({ message: "Export Excel gagal." });

    try {
      const wb = new ExcelJS.Workbook();
      wb.creator = "SFMS.AI";
      wb.created = new Date();

      const ws = wb.addWorksheet("Laporan Activity");

      // Title
      ws.mergeCells("A1:H1");
      ws.getCell("A1").value = `Laporan Activity Logs — ${PERIOD_LABEL[period] || period}`;
      ws.getCell("A1").font  = { bold: true, size: 14, color: { argb: "FF1E3A5F" } };
      ws.getCell("A1").alignment = { horizontal: "center" };

      ws.mergeCells("A2:H2");
      ws.getCell("A2").value = `Digenerate: ${new Date().toLocaleString("id-ID")}`;
      ws.getCell("A2").font  = { size: 10, color: { argb: "FF64748B" } };
      ws.getCell("A2").alignment = { horizontal: "center" };

      ws.addRow([]); // spacer

      // Header row
      const headerRow = ws.addRow([
        "ID Log", "ID Transaksi", "Nama Teller", "Kode Teller",
        "Waktu Selesai", "Durasi (detik)", "Smile Score (%)", "Status Deteksi",
      ]);
      headerRow.eachCell((cell) => {
        cell.fill   = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
        cell.font   = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
        cell.alignment = { horizontal: "center", vertical: "middle" };
        cell.border = { bottom: { style: "thin", color: { argb: "FFCBD5E1" } } };
      });
      ws.getRow(4).height = 22;

      // Data rows
      rows.forEach((r, i) => {
        const row = ws.addRow([
          r.id_log, r.id_transaksi, r.nama_teller, r.kode_teller,
          r.waktu_selesai ? new Date(r.waktu_selesai).toLocaleString("id-ID") : "",
          r.durasi_layanan || 0, r.smile_pct || 0, r.status_deteksi || "",
        ]);
        if (i % 2 === 0) {
          row.eachCell((cell) => {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
          });
        }
        const smileCell = row.getCell(7);
        const smileVal = r.smile_pct || 0;
        smileCell.font = {
          color: { argb: smileVal >= 60 ? "FF16A34A" : smileVal >= 40 ? "FFD97706" : "FFDC2626" },
          bold: true,
        };
        smileCell.alignment = { horizontal: "center" };
      });

      ws.columns = [
        { width: 8 }, { width: 14 }, { width: 20 }, { width: 12 },
        { width: 20 }, { width: 14 }, { width: 14 }, { width: 18 },
      ];

      const filename = `laporan_${period}_${new Date().toISOString().slice(0, 10)}.xlsx`;
      const excelBuffer = await wb.xlsx.writeBuffer();

      // [BARU] Catat ke tabel reports (tanpa upload ke Storage)
      saveReportRecord(filename, "Excel", idUser);

      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(Buffer.from(excelBuffer));
    } catch (e) {
      console.error("[Laporan] excel error:", e);
      res.status(500).json({ message: "Gagal generate Excel." });
    }
  });
};

// ─── GET /api/laporan/export-pdf ─────────────────────────────────────────────
exports.exportPdf = (req, res) => {
  const period = req.query.period || "today";
  const idUser = req.user?.id || null;
  fetchExportRows(period, (err, rows) => {
    if (err) return res.status(500).json({ message: "Export PDF gagal." });

    try {
      const chunks = [];
      const doc = new PDFDocument({ margin: 40, size: "A4", layout: "landscape" });
      doc.on("data", (chunk) => chunks.push(chunk));
      doc.on("end", () => {
        const pdfBuffer = Buffer.concat(chunks);
        const filename = `laporan_${period}_${new Date().toISOString().slice(0, 10)}.pdf`;

        // [BARU] Catat ke tabel reports (tanpa upload ke Storage)
        saveReportRecord(filename, "PDF", idUser);

        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        res.send(pdfBuffer);
      });

      // Header
      doc.rect(0, 0, doc.page.width, 70).fill("#1E3A5F");
      doc.fillColor("#FFFFFF")
        .fontSize(18).font("Helvetica-Bold")
        .text("SFMS.AI — Laporan Activity Logs", 40, 18);
      doc.fontSize(10).font("Helvetica")
        .text(`Periode: ${PERIOD_LABEL[period] || period}   |   Digenerate: ${new Date().toLocaleString("id-ID")}`, 40, 44);

      // Summary box
      const totalRows = rows.length;
      const smileAvg  = rows.length
        ? Math.round(rows.reduce((s, r) => s + (Number(r.smile_pct) || 0), 0) / rows.length)
        : 0;
      doc.fillColor("#1E3A5F").rect(40, 85, 200, 50).stroke();
      doc.fillColor("#1E3A5F").fontSize(10).font("Helvetica-Bold").text("Total Sesi", 50, 92);
      doc.fontSize(20).text(totalRows.toString(), 50, 104);
      doc.fillColor("#1E3A5F").rect(260, 85, 200, 50).stroke();
      doc.fillColor("#1E3A5F").fontSize(10).font("Helvetica-Bold").text("Rata-rata Smile Score", 270, 92);
      doc.fontSize(20).text(`${smileAvg}%`, 270, 104);

      // Table
      const startY = 155;
      const cols   = [45, 100, 160, 250, 310, 420, 510, 580];
      const headers = ["#", "ID Log", "Nama Teller", "Kode", "Waktu Selesai", "Durasi (dtk)", "Smile %", "Status"];

      doc.rect(40, startY, doc.page.width - 80, 20).fill("#1E3A5F");
      doc.fillColor("#FFFFFF").fontSize(8).font("Helvetica-Bold");
      headers.forEach((h, i) => doc.text(h, cols[i], startY + 6, { width: 60, ellipsis: true }));

      let y = startY + 20;
      rows.slice(0, 40).forEach((r, i) => {
        if (y > doc.page.height - 60) { doc.addPage(); y = 40; }
        const bg = i % 2 === 0 ? "#F8FAFC" : "#FFFFFF";
        doc.rect(40, y, doc.page.width - 80, 18).fill(bg);
        doc.fillColor("#334155").fontSize(7.5).font("Helvetica");

        const waktu = r.waktu_selesai
          ? new Date(r.waktu_selesai).toLocaleString("id-ID", { dateStyle: "short", timeStyle: "short" })
          : "—";
        const smileColor = (Number(r.smile_pct) || 0) >= 60 ? "#16A34A"
          : (Number(r.smile_pct) || 0) >= 40 ? "#D97706" : "#DC2626";

        doc.text(String(i + 1), cols[0], y + 5);
        doc.text(String(r.id_log), cols[1], y + 5);
        doc.text(r.nama_teller || "—", cols[2], y + 5, { width: 85, ellipsis: true });
        doc.text(r.kode_teller || "—", cols[3], y + 5);
        doc.text(waktu, cols[4], y + 5, { width: 100 });
        doc.text(String(r.durasi_layanan || 0), cols[5], y + 5);
        doc.fillColor(smileColor).text(`${r.smile_pct || 0}%`, cols[6], y + 5);
        doc.fillColor("#334155").text(r.status_deteksi || "—", cols[7], y + 5, { width: 80, ellipsis: true });

        y += 18;
      });

      if (rows.length > 40) {
        doc.fillColor("#64748B").fontSize(8)
          .text(`... dan ${rows.length - 40} baris lainnya. Gunakan export Excel untuk data lengkap.`, 40, y + 8);
      }

      doc.end();
    } catch (e) {
      console.error("[Laporan] pdf error:", e);
    }
  });
};

// ─── GET /api/laporan/export-word ────────────────────────────────────────────
exports.exportWord = async (req, res) => {
  const period = req.query.period || "today";
  const idUser = req.user?.id || null;
  fetchExportRows(period, async (err, rows) => {
    if (err) return res.status(500).json({ message: "Export Word gagal." });

    try {
      const totalRows = rows.length;
      const smileAvg  = rows.length
        ? Math.round(rows.reduce((s, r) => s + (Number(r.smile_pct) || 0), 0) / rows.length)
        : 0;

      const tableRows = [
        new TableRow({
          tableHeader: true,
          children: ["No", "Nama Teller", "Kode", "Waktu Selesai", "Durasi (dtk)", "Smile (%)", "Status"].map(
            (h) => new TableCell({
              children: [new Paragraph({
                children: [new TextRun({ text: h, bold: true, color: "FFFFFF", size: 18 })],
                alignment: AlignmentType.CENTER,
              })],
              shading: { fill: "1E3A5F" },
            })
          ),
        }),
        ...rows.map((r, i) =>
          new TableRow({
            children: [
              String(i + 1),
              r.nama_teller || "—",
              r.kode_teller || "—",
              r.waktu_selesai
                ? new Date(r.waktu_selesai).toLocaleString("id-ID", { dateStyle: "short", timeStyle: "short" })
                : "—",
              String(r.durasi_layanan || 0),
              `${r.smile_pct || 0}%`,
              r.status_deteksi || "—",
            ].map((val, ci) =>
              new TableCell({
                children: [new Paragraph({
                  children: [new TextRun({ text: val, size: 17 })],
                  alignment: ci === 0 ? AlignmentType.CENTER : AlignmentType.LEFT,
                })],
                shading: { fill: i % 2 === 0 ? "F8FAFC" : "FFFFFF" },
              })
            ),
          })
        ),
      ];

      const doc = new Document({
        sections: [{
          children: [
            new Paragraph({ text: "SFMS.AI — Laporan Activity Logs", heading: HeadingLevel.HEADING_1 }),
            new Paragraph({
              children: [new TextRun({
                text: `Periode: ${PERIOD_LABEL[period] || period}   |   Digenerate: ${new Date().toLocaleString("id-ID")}`,
                color: "64748B", size: 18,
              })],
            }),
            new Paragraph({ text: "" }),
            new Paragraph({
              children: [new TextRun({
                text: `Total Sesi: ${totalRows}   |   Rata-rata Smile Score: ${smileAvg}%`,
                bold: true, size: 20,
              })],
            }),
            new Paragraph({ text: "" }),
            new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: tableRows }),
          ],
        }],
      });

      const buf = await Packer.toBuffer(doc);
      const filename = `laporan_${period}_${new Date().toISOString().slice(0, 10)}.docx`;
      
      // [BARU] Catat ke tabel reports (tanpa upload ke Storage)
      saveReportRecord(filename, "Word", idUser);

      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(buf);
    } catch (e) {
      console.error("[Laporan] word error:", e);
      res.status(500).json({ message: "Gagal generate Word." });
    }
  });
};

// ─── GET /api/laporan/history ──────────────────────────────────────────────────────
// [BARU] Mengambil riwayat laporan dari tabel reports
exports.getReportHistory = (req, res) => {
  const limit = Math.min(50, parseInt(req.query.limit, 10) || 20);
  const idUser = req.user?.id || null;

  // SPV (admin) bisa lihat semua laporan, teller hanya miliknya
  const isAdmin = req.user?.role === "spv";
  const sql = isAdmin
    ? `SELECT r.id_report, r.tanggal_generate, r.jenis_file, r.file_path,
              u.nama AS nama_user
       FROM reports r
       LEFT JOIN users u ON r.id_user = u.id_user
       ORDER BY r.tanggal_generate DESC
       LIMIT $1`
    : `SELECT r.id_report, r.tanggal_generate, r.jenis_file, r.file_path,
              u.nama AS nama_user
       FROM reports r
       LEFT JOIN users u ON r.id_user = u.id_user
       WHERE r.id_user = $2
       ORDER BY r.tanggal_generate DESC
       LIMIT $1`;

  const params = isAdmin ? [limit] : [limit, idUser];

  // Pastikan memanggil db.query (di luar scope db.client jika ada, tapi karena db = require("../config/db"), kita asumsikan db.query berjalan dengan PG)
  const db = require("../config/db");
  db.query(sql, params, (err, rows) => {
    if (err) {
      console.error("[Laporan] getReportHistory error:", err);
      return res.status(500).json({ message: "Gagal mengambil riwayat laporan." });
    }
    return res.json({
      success: true,
      data: (rows || []).map((r) => ({
        id_report:        r.id_report,
        tanggal_generate: r.tanggal_generate,
        jenis_file:       r.jenis_file,
        file_path:        r.file_path,
        nama_user:        r.nama_user || "—",
      })),
    });
  });
};
