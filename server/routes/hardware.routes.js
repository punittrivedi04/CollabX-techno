import express from "express";
import protect, { authorize } from "../middleware/auth.middleware.js";
import { blockDirectorMutations } from "../middleware/directorGuard.js";
import {
    getHardwareRequests,
    getHardwareRequestById,
    createHardwareRequest,
    updateHardwareRequest,
    verifyHardwareRequest,
    markHardwareRequestGiven,
    updateHardwareRequestStatus,
    deleteHardwareRequest,
} from "../controllers/hardware.controller.js";

const router = express.Router();

router.use(protect);

router.get("/", getHardwareRequests);
router.get("/:id", getHardwareRequestById);
router.post("/", authorize("student", "mentor", "admin"), blockDirectorMutations("Director operates in read-only executive mode."), createHardwareRequest);
router.patch("/:id", authorize("admin", "mentor"), blockDirectorMutations("Director operates in read-only executive mode."), updateHardwareRequest);
router.put("/:id", authorize("admin", "mentor"), blockDirectorMutations("Director operates in read-only executive mode."), updateHardwareRequest);
router.patch("/:id/verify", authorize("mentor"), verifyHardwareRequest);
router.patch("/:id/given", authorize("admin", "director"), markHardwareRequestGiven);
router.patch("/:id/status", authorize("admin"), updateHardwareRequestStatus);
router.delete("/:id", authorize("admin", "mentor"), blockDirectorMutations("Director operates in read-only executive mode."), deleteHardwareRequest);

export default router;
