/**
 * db.js — Konfigurasi koneksi ke Supabase (PostgreSQL)
 *
 * Menggunakan driver `pg` (node-postgres) yang terhubung langsung
 * ke Supabase PostgreSQL via DATABASE_URL (Transaction Pooler).
 *
 * Cara mendapatkan DATABASE_URL:
 *   Supabase Dashboard → Settings → Database → Connection string → Transaction (Port 6543)
 *   Format: postgresql://postgres.[project-ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres
 */

const { Pool } = require("pg");
const { createClient } = require("@supabase/supabase-js");
require("dotenv").config();

// ── Supabase JS Client (untuk auth, storage, realtime jika dibutuhkan) ──────
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error("❌ SUPABASE_URL dan SUPABASE_SERVICE_KEY wajib diisi di .env");
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

// ── PostgreSQL Pool (untuk raw SQL query ke Supabase DB) ────────────────────
if (!process.env.DATABASE_URL) {
  console.error("❌ DATABASE_URL wajib diisi di .env (Supabase → Settings → Database → Connection string → Transaction)");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }, // Required untuk Supabase
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

// Verifikasi koneksi saat startup & siapkan kolom recording_url jika belum ada
pool.query("SELECT 1 AS ok", (err) => {
  if (err) {
    console.error("❌ Supabase PostgreSQL Connection Error:", err.message);
  } else {
    console.log("✅ Supabase PostgreSQL Connected");
    pool.query(
      "ALTER TABLE service_sessions ADD COLUMN IF NOT EXISTS recording_url TEXT",
      (alterErr) => {
        if (alterErr) {
          console.error("⚠️ Gagal verifikasi kolom recording_url:", alterErr.message);
        } else {
          console.log("✅ Kolom recording_url pada service_sessions siap");
        }
      }
    );
  }
});

pool.on("error", (err) => {
  console.error("PostgreSQL Pool Error:", err.message);
});

/**
 * Wrapper db yang kompatibel dengan pola penggunaan mysql2 lama.
 *
 * Semua query menggunakan $1, $2, ... placeholder (PostgreSQL style).
 * Controller sudah dikonversi dari ? → $1, $2, ...
 *
 * Signature: db.query(sql, [params], callback)
 *   - callback: (err, rows, result) => {}
 *   - rows: array of row objects (seperti mysql2)
 *   - result: object dengan { rowCount, rows, insertId (untuk INSERT RETURNING) }
 */
const db = {
  query(sql, paramsOrCallback, callback) {
    let params = [];
    let cb = callback;

    if (typeof paramsOrCallback === "function") {
      cb = paramsOrCallback;
      params = [];
    } else if (Array.isArray(paramsOrCallback)) {
      params = paramsOrCallback;
    }

    pool.query(sql, params, (err, result) => {
      if (err) {
        console.error("[DB] Query Error:", err.message, "\nSQL:", sql.trim().slice(0, 200));
        return cb(err, null, null);
      }

      const rows = result.rows || [];

      // Inject insertId jika ada (dari RETURNING clause)
      // Contoh: INSERT ... RETURNING id_transaksi → rows[0].id_transaksi
      const enrichedResult = {
        rows,
        rowCount: result.rowCount || 0,
        affectedRows: result.rowCount || 0,
        // insertId diambil dari rows[0] jika ada (set per-controller)
      };

      cb(null, rows, enrichedResult);
    });
  },

  /** Akses langsung ke pg pool untuk transaksi */
  pool,

  /** Akses Supabase JS client untuk fitur lainnya */
  client: supabase,
};

module.exports = db;