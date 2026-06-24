const jwt = require("jsonwebtoken");

const authMiddleware = (req, res, next) => {
  // Ambil token dari header Authorization
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Akses ditolak. Token tidak ditemukan atau format salah." });
  }

  const token = authHeader.split(" ")[1];

  try {
    // Verifikasi token
    const decoded = jwt.verify(token, process.env.JWT_SECRET || "supersecret123");
    req.user = decoded; // Menyimpan data user dari token ke req.user
    next();
  } catch (error) {
    return res.status(401).json({ message: "Token tidak valid atau sudah kadaluarsa." });
  }
};

module.exports = authMiddleware;
