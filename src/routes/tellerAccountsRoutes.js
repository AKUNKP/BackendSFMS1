const express    = require("express");
const router     = express.Router();
const controller = require("../controllers/tellerAccountsController");

// Sinkronisasi: insert tellers row yang hilang untuk user role=teller
router.post("/sync-tellers", controller.syncTellers);

router.get("/",       controller.getTellerAccounts);
router.post("/",      controller.createTellerAccount);
router.put("/:id",    controller.updateTellerAccount);
router.delete("/:id", controller.deleteTellerAccount);

module.exports = router;
