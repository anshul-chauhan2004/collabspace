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
const DirectMessage = require("../models/DirectMessage");
const TeamInvitation = require("../models/TeamInvitation");
const ScheduledEvent = require("../models/ScheduledEvent");
const {
  postTeamEventMessage,
  formatScheduledTime,
  processDueTeamEvents,
  scheduleServerTimerForEvent,
} = require("../utils/scheduledEventNotifier");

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

function recentActivityMessages(teamIds, limit) {
  return Message.find({
    team: { $in: teamIds },
    isDeleted: false,
    messageType: { $ne: "system" },
  })
    .select("team sender content messageType fileName createdAt")
    .populate("team", "name")
    .populate("sender", "firstName lastName username avatar")
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .lean();
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

  const includeMentions = req.query.includeMentions !== "false";
  const includeActivity = req.query.includeActivity === "true";

  const [tasks, mentions, activity] = await Promise.all([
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
    includeMentions ? recentMentions(mentionFilter(req.user, teamIds), 15) : [],
    includeActivity ? recentActivityMessages(teamIds, 6) : [],
  ]);

  res.json({ success: true, data: { tasks, mentions, activity } });
}));

router.get("/search", requireAuth, catchAsync(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const q = String(req.query.q || "").trim();
  const teamIds = await Team.find({ members: req.user._id }).distinct("_id");
  if (!q) {
    const [recentTasks, joinedTeams, recentFiles] = await Promise.all([
      Task.find({
        team: { $in: teamIds },
        isArchived: { $ne: true },
        status: { $nin: ["completed", "cancelled"] },
      })
        .select("title team status priority dueDate")
        .populate("team", "name")
        .sort({ updatedAt: -1 })
        .limit(5)
        .lean(),
      Team.find({ _id: { $in: teamIds } }).select("name description").sort({ updatedAt: -1 }).limit(5).lean(),
      Message.find({
        team: { $in: teamIds },
        isDeleted: false,
        messageType: { $in: ["file", "image"] },
      })
        .select("team sender content fileName fileUrl messageType createdAt")
        .populate("team", "name")
        .populate("sender", "firstName lastName username")
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
    ]);
    return res.json({ success: true, data: { tasks: recentTasks, teams: joinedTeams, messages: [], files: recentFiles } });
  }

  const regex = new RegExp(escapeRegex(q), "i");
  const [tasks, teams, messages, files] = await Promise.all([
    Task.find({
      team: { $in: teamIds },
      isArchived: { $ne: true },
      $or: [{ title: regex }, { description: regex }],
    })
      .select("title team status priority dueDate")
      .populate("team", "name")
      .sort({ updatedAt: -1 })
      .limit(8)
      .lean(),
    Team.find({
      _id: { $in: teamIds },
      $or: [{ name: regex }, { description: regex }],
    })
      .select("name description")
      .sort({ name: 1 })
      .limit(6)
      .lean(),
    Message.find({
      team: { $in: teamIds },
      isDeleted: false,
      content: regex,
    })
      .select("team sender content createdAt")
      .populate("team", "name")
      .populate("sender", "firstName lastName username")
      .sort({ createdAt: -1 })
      .limit(8)
      .lean(),
    Message.find({
      team: { $in: teamIds },
      isDeleted: false,
      messageType: { $in: ["file", "image"] },
      $or: [{ fileName: regex }, { content: regex }],
    })
      .select("team sender content fileName fileUrl messageType createdAt")
      .populate("team", "name")
      .populate("sender", "firstName lastName username")
      .sort({ createdAt: -1 })
      .limit(8)
      .lean(),
  ]);

  res.json({ success: true, data: { tasks, teams, messages, files } });
}));

router.get("/files", requireAuth, catchAsync(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const teamIds = await Team.find({ members: req.user._id }).distinct("_id");
  const files = await Message.find({
    team: { $in: teamIds },
    isDeleted: false,
    messageType: { $in: ["file", "image"] },
  })
    .select("team sender content fileName fileUrl fileType fileSize messageType createdAt")
    .populate("team", "name")
    .populate("sender", "firstName lastName username")
    .sort({ createdAt: -1 })
    .limit(30)
    .lean();

  res.json({ success: true, data: { files } });
}));

router.get("/events", requireAuth, catchAsync(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  await processDueTeamEvents(req.io).catch((err) => {
    console.error("Error processing due team events:", err);
  });
  const now = new Date();
  const events = await ScheduledEvent.find({
    participants: req.user._id,
    dismissedBy: { $ne: req.user._id },
    scheduledFor: { $gt: now },
  })
    .populate("team", "name")
    .populate("user", "firstName lastName username")
    .sort({ scheduledFor: 1 })
    .limit(15)
    .lean();

  res.json({ success: true, data: { events, serverTime: now.toISOString() } });
}));

router.post("/events", requireAuth, catchAsync(async (req, res) => {
  const title = String(req.body?.title || "").trim();
  const notes = String(req.body?.notes || "").trim().slice(0, 500);
  const mode = req.body?.mode === "timer" ? "timer" : "datetime";
  const teamId = req.body?.team || null;

  if (!title || title.length > 120) {
    return res.status(400).json({ success: false, message: "Enter an event title (1-120 characters)." });
  }

  let scheduledFor;
  if (mode === "timer") {
    const minutes = Number(req.body?.timerMinutes);
    const seconds = Number(req.body?.timerSeconds);
    const totalMs = (Number.isFinite(minutes) ? minutes * 60000 : 0) + (Number.isFinite(seconds) ? seconds * 1000 : 0);
    if (!Number.isFinite(totalMs) || totalMs < 5000 || totalMs > 30 * 24 * 60 * 60 * 1000) {
      return res.status(400).json({ success: false, message: "Timer duration must be between 5 seconds and 30 days." });
    }
    scheduledFor = new Date(Date.now() + totalMs);
  } else {
    const parsed = Date.parse(req.body?.scheduledFor);
    if (!Number.isFinite(parsed)) {
      return res.status(400).json({ success: false, message: "Choose a valid date and time." });
    }
    if (parsed <= Date.now()) {
      return res.status(400).json({ success: false, message: "Choose a future date and time." });
    }
    scheduledFor = new Date(parsed);
  }

  let participants = [req.user._id];
  let validTeamId = null;
  if (teamId) {
    if (!isObjectIdOrHexString(teamId)) {
      return res.status(400).json({ success: false, message: "Choose a valid team." });
    }
    const teamDoc = await Team.findOne({ _id: teamId, members: req.user._id }).select("members");
    if (!teamDoc) {
      return res.status(403).json({ success: false, message: "You do not belong to the selected team." });
    }
    validTeamId = teamDoc._id;
    participants = teamDoc.members;
  }

  const event = await ScheduledEvent.create({
    title,
    notes,
    user: req.user._id,
    team: validTeamId,
    participants,
    scheduledFor,
    mode,
  });

  let teamMessage = null;
  if (validTeamId) {
    const announce = `📅 Scheduled "${title}" for ${formatScheduledTime(scheduledFor)}${notes ? ` — ${notes}` : ""}`;
    teamMessage = await postTeamEventMessage({
      teamId: validTeamId,
      senderId: req.user._id,
      content: announce,
      io: req.io,
    }).catch((err) => {
      console.error("Error posting schedule announcement to team chat:", err);
      return null;
    });
    scheduleServerTimerForEvent(event, req.io);
  }

  const populated = await ScheduledEvent.findById(event._id)
    .populate("team", "name")
    .populate("user", "firstName lastName username")
    .lean();

  res.status(201).json({ success: true, data: { event: populated, teamMessage } });
}));

router.delete("/events/:id", requireAuth, catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isObjectIdOrHexString(id)) {
    return res.status(400).json({ success: false, message: "Invalid event ID." });
  }
  const event = await ScheduledEvent.findOne({ _id: id, participants: req.user._id });
  if (!event) {
    return res.status(404).json({ success: false, message: "Event not found." });
  }
  const isCreator = String(event.user) === String(req.user._id);
  const isFuture = event.scheduledFor.getTime() > Date.now();
  if (isCreator && isFuture) {
    await ScheduledEvent.deleteOne({ _id: event._id });
  } else {
    await ScheduledEvent.updateOne({ _id: event._id }, { $addToSet: { dismissedBy: req.user._id } });
  }
  res.json({ success: true });
}));

router.get("/inbox", requireAuth, catchAsync(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  await processDueTeamEvents(req.io).catch((err) => {
    console.error("Error processing due team events:", err);
  });
  const asOf = new Date();
  const user = req.user;
  const teamIds = await Team.find({ members: user._id }).distinct("_id");
  const mentions = { ...mentionFilter(user, teamIds), createdAt: { $lte: asOf } };
  const pending = { status: "pending", createdAt: { $lte: asOf } };
  const incoming = { ...pending, invitedUser: user._id };
  const sent = { ...pending, invitedBy: user._id, type: "request" };
  const unseen = { $gt: user.inboxSeenAt || new Date(0), $lte: asOf };
  const dueRemindersFilter = {
    participants: user._id,
    dismissedBy: { $ne: user._id },
    scheduledFor: { $lte: asOf },
  };
  const loadRequests = (query) => TeamInvitation.find(query)
    .select("team invitedBy message type createdAt")
    .populate("team", "name")
    .populate("invitedBy", "firstName lastName username")
    .sort({ createdAt: -1 })
    .lean();

  const notifications = user.settings?.notifications || {};
  const privacy = user.settings?.privacy || {};
  const wantDeadlines = notifications.taskDeadlineReminders !== false;
  const wantInviteAlerts = notifications.teamInvitationAlerts !== false;
  const allowDms = privacy.allowDirectMessages !== false;

  const [recent, rawReceived, requested, rawReminders, rawDirectMessages, unreadMentions, rawUnreadRequests, rawUnreadReminders, rawUnreadDms] = await Promise.all([
    recentMentions(mentions, 30),
    wantInviteAlerts ? loadRequests(incoming) : Promise.resolve([]),
    loadRequests(sent),
    wantDeadlines
      ? ScheduledEvent.find(dueRemindersFilter)
          .select("title notes team user scheduledFor mode createdAt")
          .populate("team", "name")
          .populate("user", "firstName lastName username")
          .sort({ scheduledFor: -1 })
          .limit(20)
          .lean()
      : Promise.resolve([]),
    allowDms
      ? DirectMessage.find({
          recipient: user._id,
          isDeleted: false,
          createdAt: { $lte: asOf },
        })
          .select("sender content fileName messageType readAt createdAt")
          .populate("sender", "firstName lastName username avatar")
          .sort({ createdAt: -1 })
          .limit(20)
          .lean()
      : Promise.resolve([]),
    Message.countDocuments({ ...mentions, createdAt: unseen }),
    wantInviteAlerts ? TeamInvitation.countDocuments({ ...incoming, createdAt: unseen }) : Promise.resolve(0),
    wantDeadlines ? ScheduledEvent.countDocuments({ ...dueRemindersFilter, scheduledFor: unseen }) : Promise.resolve(0),
    allowDms
      ? DirectMessage.countDocuments({ recipient: user._id, isDeleted: false, readAt: null, createdAt: unseen })
      : Promise.resolve(0),
  ]);

  res.json({ success: true, data: {
    asOf,
    seenAt: user.inboxSeenAt || null,
    unread: unreadMentions + rawUnreadRequests + rawUnreadReminders + rawUnreadDms,
    mentions: recent,
    incoming: rawReceived,
    sent: requested,
    reminders: rawReminders,
    directMessages: rawDirectMessages,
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
