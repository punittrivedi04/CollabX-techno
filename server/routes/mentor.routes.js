import express from "express";
import protect, { authorize } from "../middleware/auth.middleware.js";
import {
    getMentorOverview,
    getMentorStudents,
    getMentorEligibleStudents,
    getMentorStudentById,
    getMentorTeams,
    getMentorTeamById,
    leaveMentorProject,
    removeMentorTeamMember,
    switchTeamLeader,
    inviteMentorTeamStudent,
    addMentorToProject,
    submitMentorProjectReview,
    createMentorTask,
    reviewMentorTask,
    getMentorAnnouncements,
    createMentorAnnouncement,
    getMentorInvitations,
    acceptMentorInvitation,
    rejectMentorInvitation,
    getMentorRemovalRequests,
    decideMemberRemovalRequest,
} from "../controllers/mentor.controller.js";

const router = express.Router();

// Strict Mentor RBAC on all /api/mentor/* endpoints
router.use(protect, authorize("mentor"));

// Overview
router.get("/overview", getMentorOverview);

// Assigned Students & Eligible Student Directory
router.get("/eligible-students", getMentorEligibleStudents);
router.get("/students", getMentorStudents);
router.get("/students/:id", getMentorStudentById);

// Assigned Teams & Team Leader management
router.get("/teams", getMentorTeams);
router.get("/teams/:projectId", getMentorTeamById);
router.post("/teams/:projectId/leave", leaveMentorProject);
router.delete("/teams/:projectId/members/:memberId", removeMentorTeamMember);
router.patch("/teams/:projectId/leader", switchTeamLeader);
router.post("/teams/:projectId/invitations", inviteMentorTeamStudent);
router.post("/teams/:projectId/mentors", addMentorToProject);
router.post("/teams/:projectId/review", submitMentorProjectReview);

// Tasks assignment & review
router.post("/tasks", createMentorTask);
router.patch("/tasks/:id/review", reviewMentorTask);

// Team-scoped Announcements
router.get("/announcements", getMentorAnnouncements);
router.post("/announcements", createMentorAnnouncement);

// Mentor Invitations (Student-driven mentor requests)
router.get("/invitations", getMentorInvitations);
router.patch("/invitations/:invitationId/accept", acceptMentorInvitation);
router.patch("/invitations/:invitationId/reject", rejectMentorInvitation);

// Member Removal Permission Requests
router.get("/removal-requests", getMentorRemovalRequests);
router.patch("/teams/:projectId/removal-requests/:requestId", decideMemberRemovalRequest);

export default router;
