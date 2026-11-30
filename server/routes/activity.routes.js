import express from "express";
import { getProjectActivities, getAuthAuditLogs } from "../controllers/activity.controller.js";
import protect, { authorize } from "../middleware/auth.middleware.js";
import { requireProjectMember } from "../middleware/ownershipGuard.js";

const router = express.Router();

router.get(
    "/auth-logs",
    protect,
    authorize("admin"),
    getAuthAuditLogs
);

router.get(
    "/project/:projectId",
    protect,
    requireProjectMember("projectId"),
    getProjectActivities
);

export default router;
