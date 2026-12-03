import express from "express";

import {
    getProjectTeam,
    sendInvitation,
    resendInvitation,
    cancelInvitation,
    getMyInvitations,
    acceptInvitation,
    acceptInvitationByToken,
    rejectInvitation,
    removeTeamMember,
    cancelRemovalRequest,
    removeProjectMentor,
    leaveProject,
    transferOwnership,
} from "../controllers/team.controller.js";

import protect, { authorize } from "../middleware/auth.middleware.js";
import { blockDirectorMutations } from "../middleware/directorGuard.js";
import { requireProjectLeader, requireProjectMember, requireProjectMentorOrLeader } from "../middleware/ownershipGuard.js";

const router = express.Router();

router.use(protect);
router.use(blockDirectorMutations("Director operates in read-only executive mode. Team modifications are not permitted."));

// Received invitations
router.get("/invitations/received", getMyInvitations);
router.post("/invitations/accept-token", acceptInvitationByToken);
router.patch("/invitations/:invitationId/accept", acceptInvitation);
router.patch("/invitations/:invitationId/reject", rejectInvitation);

// Project team
router.get("/:projectId", requireProjectMember("projectId"), getProjectTeam);
router.post("/:projectId/invitations", requireProjectMentorOrLeader("projectId"), sendInvitation);
router.post("/:projectId/invitations/:invitationId/resend", requireProjectMentorOrLeader("projectId"), resendInvitation);
router.delete("/:projectId/invitations/:invitationId", cancelInvitation);

// Membership management
router.delete("/:projectId/members/:memberId", requireProjectLeader("projectId"), removeTeamMember);
router.delete("/:projectId/removal-requests/:requestId", requireProjectLeader("projectId"), cancelRemovalRequest);
router.delete("/:projectId/mentor", authorize("admin"), removeProjectMentor);
router.delete("/:projectId/mentor/:mentorId", authorize("admin"), removeProjectMentor);
router.post("/:projectId/leave", leaveProject);
router.patch("/:projectId/transfer-ownership", requireProjectMentorOrLeader("projectId"), transferOwnership);

export default router;
