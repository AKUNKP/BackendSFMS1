/**
 * authController.js
 *
 * POST /api/auth/login — Login dengan username/email + password
 *
 * Dikonversi dari MySQL (mysql2) ke PostgreSQL (Supabase via pg driver).
 * Perubahan utama:
 *  - Query params: ? → $1, $2, ...
 *  - callback signature: (err, rows) — rows sudah berupa array
 */

const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const db = require("../config/db");

exports.login = (req, res) => {
  // Field "username" bisa berisi username ATAU email
  const { username, password } = req.body || {};

  if (!username || !password) {
    return res.status(400).json({ message: "Username/email dan password wajib diisi." });
  }

  const identifier = username.trim();

  // Cek apakah identifier mengandung '@' → kemungkinan email
  const isEmail = identifier.includes("@");

  // Query mendukung login via username ATAU email
  const query = isEmail
    ? `SELECT id_user, nama, username, email, role, password, status_aktif
       FROM users WHERE email = $1 LIMIT 1`
    : `SELECT id_user, nama, username, email, role, password, status_aktif
       FROM users WHERE username = $1 OR email = $2 LIMIT 1`;

  const queryParams = isEmail ? [identifier] : [identifier, identifier];

  db.query(query, queryParams, (err, rows) => {
    if (err) {
      console.error("[Auth] Login query error:", err);
      return res.status(500).json({ message: "Terjadi kesalahan server." });
    }

    if (!rows || rows.length === 0) {
      return res.status(401).json({ message: "Username/email atau password salah." });
    }

    const user = rows[0];

    // Cek apakah akun aktif (PostgreSQL boolean atau integer)
    const isAktif = user.status_aktif === true || user.status_aktif === 1;
    if (!isAktif) {
      return res.status(403).json({ message: "Akun Anda dinonaktifkan. Hubungi supervisor." });
    }

    const storedPassword = user.password;

    // Cek apakah password di DB sudah di-hash (bcrypt) atau plaintext
    const isBcryptHash =
      typeof storedPassword === "string" &&
      (storedPassword.startsWith("$2a$") ||
        storedPassword.startsWith("$2b$") ||
        storedPassword.startsWith("$2y$"));

    if (isBcryptHash) {
      // Bandingkan dengan bcrypt
      bcrypt.compare(password, storedPassword, (compareErr, isMatch) => {
        if (compareErr) {
          return res.status(500).json({ message: "Gagal memverifikasi password." });
        }

        if (!isMatch) {
          return res.status(401).json({ message: "Username/email atau password salah." });
        }

        // Generate JWT token
        const token = jwt.sign(
          { id: user.id_user, role: user.role, username: user.username },
          process.env.JWT_SECRET || "supersecret123",
          { expiresIn: "1d" } // Token berlaku 1 hari
        );

        return res.json({
          message: "Login berhasil.",
          token, // Kembalikan token
          data: {
            id: user.id_user,
            nama: user.nama,
            username: user.username,
            email: user.email,
            role: user.role,
          },
        });
      });
    } else {
      // Password plaintext — bandingkan langsung
      if (password !== storedPassword) {
        return res.status(401).json({ message: "Username/email atau password salah." });
      }

      // Login berhasil, hash password plaintext untuk keamanan
      bcrypt.hash(password, 10, (hashErr, hashedPassword) => {
        if (!hashErr) {
          db.query(
            "UPDATE users SET password = $1 WHERE id_user = $2",
            [hashedPassword, user.id_user],
            () => {
              // Silent update — tidak perlu response error
            }
          );
        }
      });

      // Generate JWT token
      const token = jwt.sign(
        { id: user.id_user, role: user.role, username: user.username },
        process.env.JWT_SECRET || "supersecret123",
        { expiresIn: "1d" } // Token berlaku 1 hari
      );

      return res.json({
        message: "Login berhasil.",
        token, // Kembalikan token
        data: {
          id: user.id_user,
          nama: user.nama,
          username: user.username,
          email: user.email,
          role: user.role,
        },
      });
    }
  });
};
