import express from "express";
import protect, { authorize } from "../middleware/auth.middleware.js";
import { blockDirectorMutations } from "../middleware/directorGuard.js";
import {
    getHardwareRequests,
    createHardwareRequest,
    verifyHardwareRequest,
    offerHardwareHelp,
    respondHardwareOffer,
    updateHardwareRequestStatus,
    deleteHardwareRequest,
} from "../controllers/hardware.controller.js";

const router = express.Router();

router.use(protect);

router.get("/", getHardwareRequests);
router.post("/", blockDirectorMutations("Director operates in read-only executive mode."), createHardwareRequest);
router.patch("/:id/verify", authorize("mentor", "admin"), verifyHardwareRequest);
router.post("/:id/offer", blockDirectorMutations("Director operates in read-only executive mode."), offerHardwareHelp);
router.patch("/:id/offers/:offerId", blockDirectorMutations("Director operates in read-only executive mode."), respondHardwareOffer);
router.patch("/:id/status", blockDirectorMutations("Director operates in read-only executive mode."), updateHardwareRequestStatus);
router.delete("/:id", blockDirectorMutations("Director operates in read-only executive mode."), deleteHardwareRequest);

export default router;
