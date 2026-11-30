const Message = require("../models/Message");
const Team = require("../models/Team");
const ScheduledEvent = require("../models/ScheduledEvent");

async function postTeamEventMessage({ teamId, senderId, content, io }) {
  if (!teamId || !senderId || !content) return null;

  const message = await Message.create({
    team: teamId,
    sender: senderId,
    content,
    messageType: "text",
  });

  await Team.updateOne(
    { _id: teamId },
    { $set: { lastActivity: new Date(), lastMessage: message._id } },
  );

  await message.populate("sender", "username firstName lastName avatar email");

  const formattedMessage = {
    _id: message._id,
    content: message.content,
    messageType: message.messageType,
    sender: {
      _id: message.sender?._id,
      username: message.sender?.username || "Team member",
      firstName: message.sender?.firstName || "",
      lastName: message.sender?.lastName || "",
      avatar: message.sender?.avatar || null,
    },
    team: String(teamId),
    teamId: String(teamId),
    createdAt: message.createdAt,
    timestamp: message.createdAt.toISOString(),
    status: "delivered",
    attachments: [],
    reactions: [],
    replyTo: null,
    isEdited: false,
  };

  if (io) {
    io.to(`team-${teamId}`).emit("new message", formattedMessage);
  }

  return formattedMessage;
}

function formatScheduledTime(date) {
  return new Date(date).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

async function deliverEventReminderToTeam(eventId, io) {
  const claimed = await ScheduledEvent.findOneAndUpdate(
    {
      _id: eventId,
      team: { $ne: null },
      scheduledFor: { $lte: new Date() },
      chatNotifiedAt: null,
    },
    { $set: { chatNotifiedAt: new Date() } },
    { new: true },
  );

  if (!claimed) return null;

  const diffMs = Date.now() - new Date(claimed.scheduledFor).getTime();
  const timingText = diffMs > 2 * 60 * 1000
    ? `(scheduled for ${formatScheduledTime(claimed.scheduledFor)})`
    : "is starting now!";
  const content = `⏰ Reminder: "${claimed.title}" ${timingText}${claimed.notes ? ` — ${claimed.notes}` : ""}`;
  return postTeamEventMessage({
    teamId: claimed.team,
    senderId: claimed.user,
    content,
    io,
  });
}

async function processDueTeamEvents(io) {
  const now = new Date();
  const recentCutoff = new Date(now.getTime() - 15 * 60 * 1000);

  // Mark very old missed events (>15m overdue) as notified so they don't burst into chat later
  await ScheduledEvent.updateMany(
    {
      team: { $ne: null },
      scheduledFor: { $lt: recentCutoff },
      chatNotifiedAt: null,
    },
    { $set: { chatNotifiedAt: now } },
  );

  const due = await ScheduledEvent.find({
    team: { $ne: null },
    scheduledFor: { $lte: now, $gte: recentCutoff },
    chatNotifiedAt: null,
  })
    .select("_id")
    .limit(25)
    .lean();

  for (const ev of due) {
    await deliverEventReminderToTeam(ev._id, io);
  }
}

function scheduleServerTimerForEvent(event, io) {
  if (!event?.team || !event?.scheduledFor) return;
  const delayMs = new Date(event.scheduledFor).getTime() - Date.now();
  if (delayMs > 2147483647) return;
  const timer = setTimeout(() => {
    deliverEventReminderToTeam(event._id, io).catch(() => {});
  }, Math.max(0, delayMs) + 200);
  if (typeof timer.unref === "function") timer.unref();
}

module.exports = {
  postTeamEventMessage,
  formatScheduledTime,
  deliverEventReminderToTeam,
  processDueTeamEvents,
  scheduleServerTimerForEvent,
};
