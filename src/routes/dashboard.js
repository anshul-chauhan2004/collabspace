const express = require("express");
const { isObjectIdOrHexString } = require("mongoose");
const { requireAuth } = require("../middleware/auth");
const { catchAsync } = require("../middleware/errorHandler");
const {
  cacheMiddleware,
  invalidateCacheMiddleware,
} = require("../middleware/cache");
const Team = require("../models/Team");
const Task = require("../models/Task");
const User = require("../models/User");
const Message = require("../models/Message");
const TeamInvitation = require("../models/TeamInvitation");

const router = express.Router();

function mentionFilter(user, teamIds) {
  return {
    team: { $in: teamIds },
    isDeleted: false,
    $or: [
      { "mentions.user": user._id },
      { mentions: { $elemMatch: { user: null, username: user.username } } },
    ],
  };
}

function recentMentions(filter, limit) {
  return Message.find(filter)
    .select("team sender content createdAt")
    .populate("team", "name")
    .populate("sender", "firstName lastName username")
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .lean();
}

router.get("/my-work", requireAuth, catchAsync(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const { team } = req.query;
  if (team !== undefined && !isObjectIdOrHexString(team)) {
    return res.status(400).json({ success: false, message: "Choose a valid team" });
  }

  const userId = req.user._id;
  const membership = { members: userId };
  if (team) membership._id = team;
  const teamIds = await Team.find(membership).distinct("_id");
  if (team && !teamIds.length) {
    return res.status(403).json({ success: false, message: "You no longer have access to this team" });
  }

  const [tasks, mentions] = await Promise.all([
    Task.find({
      team: { $in: teamIds },
      isArchived: { $ne: true },
      status: { $nin: ["completed", "cancelled"] },
      $or: [{ assignedTo: userId }, { assignedTo: null, createdBy: userId }],
    })
      .select("title team status priority dueDate sourceMessage")
      .populate("team", "name")
      .sort({ dueDate: 1, createdAt: -1 })
      .lean(),
    req.query.includeMentions === "false" ? [] : recentMentions(mentionFilter(req.user, teamIds), 15),
  ]);

  res.json({ success: true, data: { tasks, mentions } });
}));

router.get("/inbox", requireAuth, catchAsync(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const asOf = new Date();
  const user = req.user;
  const teamIds = await Team.find({ members: user._id }).distinct("_id");
  const mentions = { ...mentionFilter(user, teamIds), createdAt: { $lte: asOf } };
  const pending = { status: "pending", createdAt: { $lte: asOf } };
  const incoming = { ...pending, invitedUser: user._id };
  const sent = { ...pending, invitedBy: user._id, type: "request" };
  const unseen = { $gt: user.inboxSeenAt || new Date(0), $lte: asOf };
  const loadRequests = (query) => TeamInvitation.find(query)
    .select("team invitedBy message type createdAt")
    .populate("team", "name")
    .populate("invitedBy", "firstName lastName username")
    .sort({ createdAt: -1 })
    .lean();

  const [recent, received, requested, unreadMentions, unreadRequests] = await Promise.all([
    recentMentions(mentions, 30),
    loadRequests(incoming),
    loadRequests(sent),
    Message.countDocuments({ ...mentions, createdAt: unseen }),
    TeamInvitation.countDocuments({ ...incoming, createdAt: unseen }),
  ]);

  res.json({ success: true, data: {
    asOf,
    seenAt: user.inboxSeenAt || null,
    unread: unreadMentions + unreadRequests,
    mentions: recent,
    incoming: received,
    sent: requested,
  } });
}));

router.post("/inbox/read", requireAuth, catchAsync(async (req, res) => {
  const through = req.body?.through;
  const timestamp = typeof through === "string" ? Date.parse(through) : NaN;
  if (!Number.isFinite(timestamp) || timestamp > Date.now()) {
    return res.status(400).json({ success: false, message: "Refresh Inbox and try again" });
  }
  await User.updateOne({ _id: req.user._id }, { $max: { inboxSeenAt: new Date(timestamp) } });
  res.json({ success: true });
}));

// @desc    Get dashboard stats (teams, tasks, member counts) for organisers
// @route   GET /api/dashboard/stats
// @access  Private
// NOTE: No Redis caching - use client-side cache for dashboard stats
router.get(
  "/stats",
  requireAuth,
  cacheMiddleware(10, (req) => `dashboard:stats:${req.user._id}`), // Cache for 10 seconds
  catchAsync(async (req, res) => {
    // Set headers to indicate client should cache this data
    res.setHeader("Cache-Control", "private, max-age=300"); // 5 minutes
    res.setHeader("X-Cache-Strategy", "client-side");
    res.setHeader("X-Cache-Category", "dashboard");
    const userId = req.user._id;

    try {
      // Get teams where user is admin
      const teams = await Team.find({ admin: userId })
        .populate("admin", "firstName lastName email")
        .populate("members", "firstName lastName email")
        .sort({ createdAt: 1 });

      // Get tasks for organiser's teams
      const teamIds = teams.map((team) => team._id);
      const tasks = await Task.find({
        $or: [{ createdBy: userId }, { team: { $in: teamIds } }],
      })
        .populate("team", "name")
        .sort({ createdAt: -1 });

      // Get user info
      const user = await User.findById(userId).select(
        "firstName lastName email role createdAt bio"
      );

      // Calculate stats
      const totalTeams = teams.length;

      // Calculate unique members across all teams
      const uniqueMembers = new Set();
      teams.forEach((team) => {
        if (Array.isArray(team.members)) {
          team.members.forEach((member) => {
            const memberId = typeof member === 'object' ? member._id.toString() : member.toString();
            uniqueMembers.add(memberId);
          });
        }
      });
      const totalMembers = uniqueMembers.size;

      const totalTasks = tasks.length;
      const completedTasks = tasks.filter(
        (task) => task.status === "completed"
      ).length;
      const activeTasks = totalTasks - completedTasks; // Active tasks = total - completed
      const completionRate =
        totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

      // Stats calculated

      res.json({
        success: true,
        data: {
          user,
          teams,
          tasks,
          stats: {
            totalTeams,
            totalMembers,
            totalTasks,
            activeTasks,
            completedTasks,
            completionRate,
          },
        },
      });
    } catch (error) {
      console.error("Dashboard stats error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to load dashboard stats",
      });
    }
  })
);

// @desc    Get dashboard updates for real-time notifications
// @route   GET /api/dashboard/updates
// @access  Private
router.get(
  "/updates",
  requireAuth,
  catchAsync(async (req, res) => {
    // Mock real-time updates - in a real app, this would check for actual updates
    const mockUpdates = {
      hasUpdates: false,
      updates: [],
    };

    // Randomly generate some mock updates for testing
    if (Math.random() > 0.8) {
      mockUpdates.hasUpdates = true;
      mockUpdates.updates = [
        {
          type: "new_join_request",
          data: {
            userName: "John Doe",
          },
          timestamp: new Date(),
        },
      ];
    }

    res.json({
      success: true,
      data: mockUpdates,
    });
  })
);

module.exports = router;
