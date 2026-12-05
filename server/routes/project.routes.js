import express from "express";

import {
    createProject,
    getProjects,
    getProjectById,
    updateProject,
    deleteProject,
} from "../controllers/project.controller.js";

import protect from "../middleware/auth.middleware.js";
import { blockDirector, blockDirectorMutations } from "../middleware/directorGuard.js";
import { requireProjectLeader, requireProjectMember } from "../middleware/ownershipGuard.js";
import {
    getProjectWeeklyUpdates,
    createProjectWeeklyUpdate,
    updateProjectWeeklyUpdate,
    deleteProjectWeeklyUpdate,
    getProjectMeetings,
    createProjectMeeting,
    updateProjectMeeting,
    deleteProjectMeeting,
} from "../controllers/collaboration.controller.js";

const router = express.Router();

// CREATE
router.post("/", protect, blockDirectorMutations("Director operates in read-only executive mode. Project creation is not permitted."), createProject);

// READ ALL
router.get("/", protect, getProjects);

// READ SINGLE
router.get("/:id", protect, requireProjectMember("id"), getProjectById);

// UPDATE
router.put("/:id", protect, blockDirectorMutations("Director operates in read-only executive mode. Project updates are not permitted."), requireProjectLeader("id"), updateProject);
router.patch("/:id", protect, blockDirectorMutations("Director operates in read-only executive mode. Project updates are not permitted."), requireProjectLeader("id"), updateProject);

// DELETE
router.delete("/:id", protect, blockDirectorMutations("Director operates in read-only executive mode. Project deletion is not permitted."), requireProjectLeader("id"), deleteProject);

// WEEKLY UPDATES (Team members, Project Owner, Assigned Mentors & Admin have write access; Director read-only)
router.get("/:projectId/weekly-updates", protect, requireProjectMember("projectId"), getProjectWeeklyUpdates);
router.post("/:projectId/weekly-updates", protect, blockDirectorMutations("Director operates in read-only executive mode. Weekly updates cannot be modified."), requireProjectMember("projectId"), createProjectWeeklyUpdate);
router.put("/:projectId/weekly-updates/:updateId", protect, blockDirectorMutations("Director operates in read-only executive mode. Weekly updates cannot be modified."), requireProjectMember("projectId"), updateProjectWeeklyUpdate);
router.patch("/:projectId/weekly-updates/:updateId", protect, blockDirectorMutations("Director operates in read-only executive mode. Weekly updates cannot be modified."), requireProjectMember("projectId"), updateProjectWeeklyUpdate);
router.delete("/:projectId/weekly-updates/:updateId", protect, blockDirectorMutations("Director operates in read-only executive mode. Weekly updates cannot be modified."), requireProjectMember("projectId"), deleteProjectWeeklyUpdate);

// CALENDAR & MEETINGS (Mentor or Admin can organize/edit/cancel; Team & Project Manager can view; Director blocked)
router.get("/:projectId/meetings", protect, blockDirector("Director operates in executive view-only mode and does not access meetings."), requireProjectMember("projectId"), getProjectMeetings);
router.post("/:projectId/meetings", protect, blockDirectorMutations("Director operates in read-only executive mode. Meetings cannot be modified."), requireProjectMember("projectId"), createProjectMeeting);
router.put("/:projectId/meetings/:meetingId", protect, blockDirectorMutations("Director operates in read-only executive mode. Meetings cannot be modified."), requireProjectMember("projectId"), updateProjectMeeting);
router.patch("/:projectId/meetings/:meetingId", protect, blockDirectorMutations("Director operates in read-only executive mode. Meetings cannot be modified."), requireProjectMember("projectId"), updateProjectMeeting);
router.delete("/:projectId/meetings/:meetingId", protect, blockDirectorMutations("Director operates in read-only executive mode. Meetings cannot be modified."), requireProjectMember("projectId"), deleteProjectMeeting);

export default router;
