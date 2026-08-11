/**
 * tellerAccountsController.js
 *
 * GET    /api/teller-accounts          — Daftar akun teller & spv
 * POST   /api/teller-accounts          — Buat akun baru
 * POST   /api/teller-accounts/sync-tellers — Sync data tellers
 * PUT    /api/teller-accounts/:id      — Update akun
 * DELETE /api/teller-accounts/:id      — Hapus akun
 *
 * Dikonversi dari MySQL ke PostgreSQL (Supabase):
 *  - ? → $1, $2, ...
 *  - INSERT ... → RETURNING id_user untuk insertId
 *  - INSERT IGNORE → INSERT ... ON CONFLICT DO NOTHING
 *  - status_aktif: boolean di PostgreSQL (true/false), bukan integer 0/1
 *  - result.affectedRows → result.rowCount
 */

const bcrypt = require("bcryptjs");
const db = require("../config/db");

const VALID_ROLES = ["teller", "spv", "cs"];

/**
 * Validasi kekuatan password sesuai standar keamanan:
 * - Minimal 8 karakter
 * - Mengandung huruf besar (A-Z)
 * - Mengandung huruf kecil (a-z)
 * - Mengandung angka (0-9)
 * - Mengandung simbol (!@#$%^&* dst)
 */
const PASSWORD_RULES = [
  { regex: /.{8,}/, message: "minimal 8 karakter" },
  { regex: /[A-Z]/, message: "minimal 1 huruf besar" },
  { regex: /[a-z]/, message: "minimal 1 huruf kecil" },
  { regex: /[0-9]/, message: "minimal 1 angka" },
  { regex: /[^A-Za-z0-9]/, message: "minimal 1 simbol (contoh: !@#$%)" },
];

const validatePasswordStrength = (pwd) => {
  if (typeof pwd !== "string" || !pwd) return "Password wajib diisi.";
  const failed = PASSWORD_RULES.filter((r) => !r.regex.test(pwd));
  if (failed.length === 0) return null; // valid
  return `Password harus mengandung: ${failed.map((r) => r.message).join(", ")}.`;
};

/**
 * Normalisasi status ke boolean (PostgreSQL) atau integer (untuk backward compat)
 * PostgreSQL menggunakan boolean true/false untuk status_aktif
 */
const normalizeStatusBool = (value) => {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const lowered = value.toString().trim().toLowerCase();
  if (["active", "aktif", "1", "true"].includes(lowered)) return true;
  if (["inactive", "nonaktif", "0", "false"].includes(lowered)) return false;
  return null;
};

const mapRow = (row) => ({
  id: row.id_user,
  nama: row.nama,
  username: row.username,
  email: row.email,
  role: row.role,
  status: (row.status_aktif === true || row.status_aktif === 1) ? "active" : "inactive",
  created_at: row.created_at,
});

exports.getTellerAccounts = (req, res) => {
  const query = `
    SELECT id_user, nama, username, email, role, status_aktif, created_at
    FROM users
    WHERE role IN ('teller', 'spv', 'cs')
    ORDER BY created_at DESC
  `;

  db.query(query, (err, rows) => {
    if (err) {
      return res.status(500).json({ message: "Gagal mengambil data akun." });
    }
    return res.json({ data: rows.map(mapRow) });
  });
};

/**
 * POST /api/teller-accounts/sync-tellers
 * Auto-insert baris di tabel `tellers` untuk setiap user role=teller
 * yang belum punya record di sana.
 */
exports.syncTellers = (req, res) => {
  const findMissingSql = `
    SELECT u.id_user, u.nama, u.status_aktif, u.role
    FROM users u
    WHERE u.role IN ('teller', 'cs')
      AND NOT EXISTS (
        SELECT 1 FROM petugas p WHERE p.id_user = u.id_user
      )
  `;

  db.query(findMissingSql, (err, missing) => {
    if (err) return res.status(500).json({ message: "Gagal memeriksa data petugas." });
    if (!missing || missing.length === 0) {
      return res.json({ message: "Semua petugas sudah tersinkronisasi.", inserted: 0 });
    }

    let done = 0;
    let inserted = 0;

    missing.forEach((u) => {
      // Teller pakai prefix TLR, CS pakai prefix CS
      const prefix = u.role === "cs" ? "CS" : "TLR";
      const kode = `${prefix}${String(u.id_user).padStart(3, "0")}`;
      // ON CONFLICT DO NOTHING menggantikan INSERT IGNORE di MySQL
      db.query(
        `INSERT INTO petugas (id_user, kode_petugas, status_aktif)
         VALUES ($1, $2, $3)
         ON CONFLICT (id_user) DO NOTHING`,
        [u.id_user, kode, u.status_aktif],
        (iErr, rows, result) => {
          if (!iErr && result?.rowCount > 0) inserted++;
          done++;
          if (done === missing.length) {
            res.json({
              message: `Sinkronisasi selesai. ${inserted} petugas baru ditambahkan.`,
              inserted,
              tellers: missing.map((m) => ({
                id_user: m.id_user,
                nama: m.nama,
                role: m.role,
                kode: `${m.role === "cs" ? "CS" : "TLR"}${String(m.id_user).padStart(3, "0")}`,
              })),
            });
          }
        }
      );
    });
  });
};

exports.createTellerAccount = (req, res) => {
  const { nama, username, email, password, status, role, createdBy } = req.body || {};
  const cleanUsername = typeof username === "string" ? username.trim() : "";
  const cleanNama = typeof nama === "string" ? nama.trim() : "";
  const cleanEmail = typeof email === "string" ? email.trim() : "";
  const cleanRole =
    typeof role === "string" && VALID_ROLES.includes(role.trim().toLowerCase())
      ? role.trim().toLowerCase()
      : "teller";
  const createdByNumber = Number(createdBy);
  const cleanCreatedBy =
    Number.isInteger(createdByNumber) && createdByNumber > 0 ? createdByNumber : null;

  if (!cleanNama) return res.status(400).json({ message: "Nama wajib diisi." });
  if (!cleanUsername) return res.status(400).json({ message: "Username wajib diisi." });
  if (!cleanEmail) return res.status(400).json({ message: "Email wajib diisi." });

  const pwdError = validatePasswordStrength(password);
  if (pwdError) return res.status(400).json({ message: pwdError });

  const statusBool = normalizeStatusBool(status);
  const statusValue = statusBool === null ? true : statusBool;

  // Resolve created_by: gunakan yang dikirim, atau cari SPV pertama
  const resolveCreatedBy = (callback) => {
    if (cleanCreatedBy) return callback(null, cleanCreatedBy);

    db.query(
      "SELECT id_user FROM users WHERE role = 'spv' ORDER BY id_user ASC LIMIT 1",
      (spvErr, spvRows) => {
        if (spvErr) return callback(spvErr);
        if (!spvRows || spvRows.length === 0) return callback(new Error("SPV_NOT_FOUND"));
        return callback(null, spvRows[0].id_user);
      }
    );
  };

  resolveCreatedBy((spvResolveErr, resolvedCreatedBy) => {
    if (spvResolveErr) {
      if (spvResolveErr.message === "SPV_NOT_FOUND") {
        return res.status(400).json({ message: "Tidak ada akun SPV untuk mengisi created_by." });
      }
      return res.status(500).json({ message: "Gagal menentukan akun SPV." });
    }

    // Cek username unik
    db.query(
      "SELECT id_user FROM users WHERE username = $1 LIMIT 1",
      [cleanUsername],
      (err, rows) => {
        if (err) return res.status(500).json({ message: "Gagal memeriksa username." });
        if (rows.length > 0) return res.status(409).json({ message: "Username sudah digunakan." });

        bcrypt.hash(password, 10, (hashErr, hashedPassword) => {
          if (hashErr) return res.status(500).json({ message: "Gagal memproses password." });

          // RETURNING id_user menggantikan result.insertId di MySQL
          const insertQuery = `
            INSERT INTO users (nama, username, email, password, role, status_aktif, created_by, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
            RETURNING id_user
          `;

          db.query(
            insertQuery,
            [cleanNama, cleanUsername, cleanEmail, hashedPassword, cleanRole, statusValue, resolvedCreatedBy],
            (insertErr, insertRows) => {
              if (insertErr) return res.status(500).json({ message: "Gagal menambahkan akun." });

              const newUserId = insertRows[0].id_user;

              // Jika role teller atau cs → otomatis buat record di tabel petugas
              if (cleanRole === "teller" || cleanRole === "cs") {
                const prefix = cleanRole === "cs" ? "CS" : "TLR";
                const kodeStaff = `${prefix}${String(newUserId).padStart(3, "0")}`;
                db.query(
                  "INSERT INTO petugas (id_user, kode_petugas, status_aktif) VALUES ($1, $2, $3)",
                  [newUserId, kodeStaff, statusValue],
                  (tErr) => {
                    if (tErr) console.error("[TellerAccounts] gagal auto-create petugas row:", tErr);
                  }
                );
              }

              return res.status(201).json({
                data: mapRow({
                  id_user: newUserId,
                  nama: cleanNama,
                  username: cleanUsername,
                  email: cleanEmail,
                  role: cleanRole,
                  status_aktif: statusValue,
                  created_at: new Date(),
                }),
              });
            }
          );
        });
      }
    );
  });
};

exports.updateTellerAccount = (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isInteger(id)) {
    return res.status(400).json({ message: "ID tidak valid." });
  }

  const { nama, username, email, password, status, role } = req.body || {};
  const hasNama = typeof nama === "string";
  const cleanNama = hasNama ? nama.trim() : "";
  const hasEmail = typeof email === "string";
  const cleanEmail = hasEmail ? email.trim() : "";
  const hasUsername = typeof username === "string";
  const cleanUsername = hasUsername ? username.trim() : "";
  const hasPassword = typeof password === "string" && password.trim().length > 0;
  const hasStatus = status !== undefined;
  const statusBool = hasStatus ? normalizeStatusBool(status) : null;
  const hasRole = typeof role === "string" && VALID_ROLES.includes(role.trim().toLowerCase());
  const cleanRole = hasRole ? role.trim().toLowerCase() : null;

  if (hasNama && !cleanNama) return res.status(400).json({ message: "Nama wajib diisi." });
  if (hasUsername && !cleanUsername) return res.status(400).json({ message: "Username wajib diisi." });
  if (hasEmail && !cleanEmail) return res.status(400).json({ message: "Email wajib diisi." });

  if (hasPassword) {
    const pwdError = validatePasswordStrength(password.trim());
    if (pwdError) return res.status(400).json({ message: pwdError });
  }

  if (hasStatus && statusBool === null) {
    return res.status(400).json({ message: "Status tidak valid." });
  }

  if (!hasNama && !hasUsername && !hasEmail && !hasPassword && !hasStatus && !hasRole) {
    return res.status(400).json({ message: "Tidak ada perubahan untuk disimpan." });
  }

  const continueUpdate = (passwordHash) => {
    const updates = [];
    const values = [];
    const nextIdx = () => values.length + 1;

    if (hasNama) { updates.push(`nama = $${nextIdx()}`); values.push(cleanNama); }
    if (hasUsername) { updates.push(`username = $${nextIdx()}`); values.push(cleanUsername); }
    if (hasEmail) { updates.push(`email = $${nextIdx()}`); values.push(cleanEmail); }
    if (hasStatus) { updates.push(`status_aktif = $${nextIdx()}`); values.push(statusBool); }
    if (hasRole) { updates.push(`role = $${nextIdx()}`); values.push(cleanRole); }
    if (passwordHash) { updates.push(`password = $${nextIdx()}`); values.push(passwordHash); }

    values.push(id);
    const query = `UPDATE users SET ${updates.join(", ")} WHERE id_user = $${nextIdx() - 1}`;

    db.query(query, values, (err) => {
      if (err) return res.status(500).json({ message: "Gagal memperbarui akun." });

      const selectQuery = `
        SELECT id_user, nama, username, email, role, status_aktif, created_at
        FROM users WHERE id_user = $1
      `;

      db.query(selectQuery, [id], (selectErr, rows) => {
        if (selectErr) return res.status(500).json({ message: "Gagal mengambil data akun." });
        if (!rows || rows.length === 0) return res.status(404).json({ message: "Akun tidak ditemukan." });
        return res.json({ data: mapRow(rows[0]) });
      });
    });
  };

  const handlePassword = () => {
    if (!hasPassword) return continueUpdate(null);
    bcrypt.hash(password, 10, (hashErr, hashedPassword) => {
      if (hashErr) return res.status(500).json({ message: "Gagal memproses password." });
      return continueUpdate(hashedPassword);
    });
  };

  const ensureUniqueUsername = () => {
    if (!hasUsername) return handlePassword();

    db.query(
      "SELECT id_user FROM users WHERE username = $1 AND id_user <> $2 LIMIT 1",
      [cleanUsername, id],
      (err, rows) => {
        if (err) return res.status(500).json({ message: "Gagal memeriksa username." });
        if (rows.length > 0) return res.status(409).json({ message: "Username sudah digunakan." });
        return handlePassword();
      }
    );
  };

  return ensureUniqueUsername();
};

exports.deleteTellerAccount = (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isInteger(id)) {
    return res.status(400).json({ message: "ID tidak valid." });
  }

  db.query(
    "DELETE FROM users WHERE id_user = $1 RETURNING id_user",
    [id],
    (err, rows) => {
      if (err) return res.status(500).json({ message: "Gagal menghapus akun." });
      if (!rows || rows.length === 0) return res.status(404).json({ message: "Akun tidak ditemukan." });
      return res.json({ message: "Akun berhasil dihapus." });
    }
  );
};
