const multer = require("multer");

// Simpan file di memory buffer agar langsung di-stream ke Supabase Storage
const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // Limit 50MB (sesuai free tier Supabase)
  },
});

module.exports = upload;
