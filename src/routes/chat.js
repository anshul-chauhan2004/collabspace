const express = require("express");
const { isObjectIdOrHexString } = require("mongoose");
const { body, validationResult } = require("express-validator");
const Message = require("../models/Message");
const DirectMessage = require("../models/DirectMessage");
const Team = require("../models/Team");
const User = require("../models/User");
const { catchAsync, AppError } = require("../middleware/errorHandler");
const { authenticateSession } = require("../middleware/auth");
const { logger } = require("../middleware/logger");
const { processDueTeamEvents } = require("../utils/scheduledEventNotifier");

const router = express.Router();

// Validation middleware
const validateMessage = [
  body("content")
    .trim()
    .custom((value, { req }) => {
      // Allow empty content for file/image/voice messages
      if (["file", "image", "voice"].includes(req.body.messageType)) {
        if (req.body.messageType === "file") {
          // Require file metadata for file messages
          if (!req.body.fileName || !req.body.fileUrl) {
            throw new Error(
              "fileName and fileUrl are required for file messages",
            );
          }
        }
        return true;
      }
      if (!value || value.length < 1) {
        throw new Error("Message content is required for text messages");
      }
      if (value.length > 2000) {
        throw new Error(
          "Message content must be between 1 and 2000 characters",
        );
      }
      return true;
    }),
  body("teamId").isMongoId().withMessage("Valid team ID is required"),
  body("messageType")
    .optional()
    .isIn(["text", "file", "image", "voice", "system"])
    .withMessage(
      "Message type must be one of: text, file, image, voice, system",
    ),
];

// @route   GET /api/chat/conversations
// @desc    Get user's chat conversations (teams and direct messages)
// @access  Private
router.get(
  "/conversations",
  authenticateSession,
  catchAsync(async (req, res) => {
    try {
      // Get teams where user is a member
      const teams = await Team.find({
        members: req.user._id,
      })
        .populate("members", "firstName lastName username email avatar lastSeen settings")
        .sort({ updatedAt: -1 });

      const onlineThreshold = Date.now() - 5 * 60 * 1000;
      const selfAllowDirectMessages = req.user.settings?.privacy?.allowDirectMessages !== false;
      const conversations = teams.map((team) => {
        const memberList = (team.members || []).filter(Boolean).map((member) => {
          const isSelf = String(member._id) === String(req.user._id);
          const privacy = member.settings?.privacy || {};
          const showsOnline = isSelf || privacy.showOnlineStatus !== false;
          const profileVisible = isSelf || privacy.profileVisibility !== false;
          const roomSize = req.io?.sockets?.adapter?.rooms?.get(`user_${member._id}`)?.size || 0;
          const isOnline = Boolean(
            showsOnline && (req.io ? roomSize > 0 : (member.lastSeen && new Date(member.lastSeen).getTime() >= onlineThreshold)),
          );
          return {
            id: member._id,
            name:
              [member.firstName, member.lastName].filter(Boolean).join(" ") ||
              member.username ||
              "Member",
            username: profileVisible ? (member.username || "") : "Private",
            avatar: profileVisible ? (member.avatar || null) : null,
            online: isOnline,
            showOnlineStatus: showsOnline,
            lastSeen: showsOnline ? (member.lastSeen || null) : null,
            allowDirectMessages: selfAllowDirectMessages && privacy.allowDirectMessages !== false,
            profileHidden: !profileVisible,
          };
        });
        const onlineMembers = memberList.filter((m) => m.online).length;

        return {
          id: team._id,
          name: team.name,
          description: team.description,
          canManage: req.user.role === "Organiser" && String(team.admin) === String(req.user._id),
          type: "group",
          avatar: team.avatar || null,
          lastMessage: null, // We'll fetch this separately if needed
          members: team.members.length,
          memberList,
          onlineMembers,
          unreadCount: 0, // TODO: Implement unread count logic
          lastActivity: team.updatedAt,
        };
      });

      res.json({
        success: true,
        conversations,
      });
    } catch (error) {
      logger.error("Error fetching conversations:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching conversations",
      });
    }
  }),
);

// @route   GET /api/chat/messages/:conversationId
// @desc    Get messages for a conversation
// @access  Private
router.get(
  "/messages/:conversationId",
  authenticateSession,
  catchAsync(async (req, res) => {
    const { conversationId } = req.params;
    const { page = 1, limit = 50, message } = req.query;

    // Check if user has access to this conversation
    const team = await Team.findOne({
      _id: conversationId,
      members: req.user._id,
    });

    if (!team) {
      return res.status(403).json({
        success: false,
        message: "Access denied to this conversation",
      });
    }

    await processDueTeamEvents(req.io).catch((err) => {
      logger.error("Error processing due team events in chat:", err);
    });

    const scope = {
      team: conversationId,
      isDeleted: false,
    };
    const withSenders = (query) => query
      .populate("sender", "username firstName lastName avatar email lastSeen")
      .populate("replyTo.sender", "username firstName lastName avatar lastSeen");
    let messages;
    if (message !== undefined) {
      if (!isObjectIdOrHexString(message)) {
        return res.status(400).json({ success: false, message: "Invalid message link" });
      }
      const target = await withSenders(Message.findOne({ ...scope, _id: message }));
      if (!target) {
        return res.status(404).json({ success: false, message: "The original message is unavailable" });
      }
      const [earlier, later] = await Promise.all([
        withSenders(Message.find({
          ...scope, $or: [
            { createdAt: { $lt: target.createdAt } },
            { createdAt: target.createdAt, _id: { $lt: target._id } },
          ]
        }).sort({ createdAt: -1, _id: -1 }).limit(24)),
        withSenders(Message.find({
          ...scope, $or: [
            { createdAt: { $gt: target.createdAt } },
            { createdAt: target.createdAt, _id: { $gt: target._id } },
          ]
        }).sort({ createdAt: 1, _id: 1 }).limit(25)),
      ]);
      messages = [...earlier.reverse(), target, ...later];
    } else {
      const recent = await withSenders(Message.find(scope))
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit * 1)
        .skip((page - 1) * limit);
      messages = recent.reverse();
    }

    const formattedMessages = messages.map((message) => {
      const sender = message.sender;
      return {
        _id: message._id,
        content: message.content,
        messageType: message.messageType,
        sender: {
          _id: sender?._id,
          username: sender?.username || "Former member",
          firstName: sender?.firstName || "Former",
          lastName: sender?.lastName || "member",
          avatar: sender?.avatar || (sender &&
            `https://ui-avatars.com/api/?name=${sender.username}&background=7B61FF&color=fff`),
        },
        createdAt: message.createdAt,
        updatedAt: message.updatedAt,
        timestamp: message.createdAt.toLocaleTimeString("en-US", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }),
        status: "delivered", // TODO: Implement read status
        attachments: message.attachments || [],
        reactions: message.reactions || [],
        replyTo: message.replyTo || null,
        isEdited: message.isEdited,
        editedAt: message.editedAt,
        // Include file data
        fileName: message.fileName,
        fileType: message.fileType,
        fileSize: message.fileSize,
        fileUrl: message.fileUrl,
      };
    });

    res.json({
      success: true,
      messages: formattedMessages,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: await Message.countDocuments(scope),
      },
    });
  }),
);

// @route   POST /api/chat/messages
// @desc    Send a new message
// @access  Private
router.post(
  "/messages",
  authenticateSession,
  validateMessage,
  catchAsync(async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: "Validation failed",
          errors: errors.array(),
        });
      }

      const {
        content,
        teamId,
        messageType = "text",
        replyTo,
        fileName,
        fileType,
        fileSize,
        fileUrl,
      } = req.body;

      // Check if user has access to this team
      const team = await Team.findOne({
        _id: teamId,
        members: req.user._id,
      });

      if (!team) {
        return res.status(403).json({
          success: false,
          message: "Access denied to this team",
        });
      }

      // Create the message
      const messageData = {
        team: teamId,
        sender: req.user._id,
        content,
        messageType,
        replyTo: replyTo ? { message: replyTo } : undefined,
      };

      // Add file data if this is a file message
      if (messageType === "file" && fileName) {
        messageData.fileName = fileName;
        messageData.fileType = fileType;
        messageData.fileSize = fileSize;
        messageData.fileUrl = fileUrl;
      }

      const message = new Message(messageData);

      await message.save();

      // Update team's last activity and last message
      team.lastActivity = new Date();
      team.lastMessage = message._id;
      await team.save();

      // Populate the message for response
      await message.populate(
        "sender",
        "username firstName lastName avatar email",
      );
      if (replyTo) {
        await message.populate(
          "replyTo.sender",
          "username firstName lastName avatar",
        );
      }

      const formattedMessage = {
        _id: message._id,
        content: message.content,
        messageType: message.messageType,
        sender: {
          _id: message.sender._id,
          username: message.sender.username,
          firstName: message.sender.firstName,
          lastName: message.sender.lastName,
          avatar:
            message.sender.avatar ||
            `https://ui-avatars.com/api/?name=${message.sender.username}&background=7B61FF&color=fff`,
        },
        team: teamId,
        teamId: teamId,
        createdAt: message.createdAt,
        timestamp: message.createdAt.toISOString(),
        status: "delivered",
        attachments: message.attachments || [],
        reactions: message.reactions || [],
        replyTo: message.replyTo || null,
        isEdited: false,
        // Include file data if it's a file message
        fileName: message.fileName,
        fileType: message.fileType,
        fileSize: message.fileSize,
        fileUrl: message.fileUrl,
      };

      // Emit to Socket.IO for real-time updates
      if (req.io) {
        req.io.to(`team-${teamId}`).emit("new message", formattedMessage);
      }

      res.status(201).json({
        success: true,
        message: formattedMessage,
      });
    } catch (error) {
      logger.error("Error sending message:", error);
      res.status(500).json({
        success: false,
        message: "Error sending message",
      });
    }
  }),
);

// @route   PUT /api/chat/messages/:messageId
// @desc    Edit a message
// @access  Private
router.put(
  "/messages/:messageId",
  authenticateSession,
  catchAsync(async (req, res) => {
    try {
      const { messageId } = req.params;
      const { content } = req.body;

      if (!content || content.trim().length === 0) {
        return res.status(400).json({
          success: false,
          message: "Message content is required",
        });
      }

      const message = await Message.findOne({
        _id: messageId,
        sender: req.user._id,
        isDeleted: false,
      });

      if (!message) {
        return res.status(404).json({
          success: false,
          message: "Message not found or access denied",
        });
      }

      message.content = content.trim();
      message.isEdited = true;
      message.editedAt = new Date();
      await message.save();

      await message.populate("sender", "username avatar email");

      const formattedMessage = {
        id: message._id,
        content: message.content,
        type: message.messageType,
        sender: {
          id: message.sender._id,
          name: message.sender.username,
          avatar:
            message.sender.avatar ||
            `https://ui-avatars.com/api/?name=${message.sender.username}&background=7B61FF&color=fff`,
        },
        timestamp: message.createdAt.toLocaleTimeString("en-US", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }),
        status: "delivered",
        isEdited: true,
        editedAt: message.editedAt,
      };

      res.json({
        success: true,
        message: formattedMessage,
      });
    } catch (error) {
      logger.error("Error editing message:", error);
      res.status(500).json({
        success: false,
        message: "Error editing message",
      });
    }
  }),
);

// @route   DELETE /api/chat/messages/:messageId
// @desc    Delete a message
// @access  Private
router.delete(
  "/messages/:messageId",
  authenticateSession,
  catchAsync(async (req, res) => {
    try {
      const { messageId } = req.params;

      const message = await Message.findOne({
        _id: messageId,
        sender: req.user._id,
        isDeleted: false,
      });

      if (!message) {
        return res.status(404).json({
          success: false,
          message: "Message not found or access denied",
        });
      }

      message.isDeleted = true;
      message.deletedAt = new Date();
      message.deletedBy = req.user._id;
      await message.save();

      res.json({
        success: true,
        message: "Message deleted successfully",
      });
    } catch (error) {
      logger.error("Error deleting message:", error);
      res.status(500).json({
        success: false,
        message: "Error deleting message",
      });
    }
  }),
);

// @route   POST /api/chat/messages/:messageId/reaction
// @desc    Add or remove reaction to a message
// @access  Private
router.post(
  "/messages/:messageId/reaction",
  authenticateSession,
  catchAsync(async (req, res) => {
    try {
      const { messageId } = req.params;
      const { emoji } = req.body;

      if (!emoji) {
        return res.status(400).json({
          success: false,
          message: "Emoji is required",
        });
      }

      const message = await Message.findById(messageId);
      if (!message) {
        return res.status(404).json({
          success: false,
          message: "Message not found",
        });
      }

      // Check if user already reacted with this emoji
      const existingReactionIndex = message.reactions.findIndex(
        (reaction) =>
          reaction.user.toString() === req.user._id.toString() &&
          reaction.emoji === emoji,
      );

      if (existingReactionIndex > -1) {
        // Remove existing reaction
        message.reactions.splice(existingReactionIndex, 1);
      } else {
        // Add new reaction
        message.reactions.push({
          user: req.user._id,
          emoji,
          createdAt: new Date(),
        });
      }

      await message.save();

      res.json({
        success: true,
        reactions: message.reactions,
      });
    } catch (error) {
      logger.error("Error managing reaction:", error);
      res.status(500).json({
        success: false,
        message: "Error managing reaction",
      });
    }
  }),
);

// @route   GET /api/chat/team/:teamId/members
// @desc    Get team members for chat
// @access  Private
router.get(
  "/team/:teamId/members",
  authenticateSession,
  catchAsync(async (req, res) => {
    try {
      const { teamId } = req.params;

      const team = await Team.findOne({
        _id: teamId,
        members: req.user._id,
      })
        .populate("members", "username email avatar isOnline lastSeen")
        .populate("owner", "username email avatar");

      if (!team) {
        return res.status(403).json({
          success: false,
          message: "Access denied to this team",
        });
      }

      const members = team.members.map((member) => ({
        id: member._id,
        name: member.username,
        email: member.email,
        avatar:
          member.avatar ||
          `https://ui-avatars.com/api/?name=${member.username}&background=7B61FF&color=fff`,
        online: member.isOnline || false,
        lastSeen: member.lastSeen,
        role:
          member._id.toString() === team.owner._id.toString()
            ? "admin"
            : "member",
      }));

      res.json({
        success: true,
        members,
      });
    } catch (error) {
      logger.error("Error fetching team members:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching team members",
      });
    }
  }),
);

function buildDmKey(userA, userB) {
  return [String(userA), String(userB)].sort().join("_");
}

function formatDmUser(u) {
  if (!u) return { _id: null, username: "Former member", firstName: "Former", lastName: "member", avatar: null };
  return {
    _id: u._id,
    username: u.username,
    firstName: u.firstName || u.username || "",
    lastName: u.lastName || "",
    avatar: u.avatar || null,
    lastSeen: u.lastSeen || null,
  };
}

function formatDmMessage(msg) {
  return {
    _id: msg._id,
    isDirectMessage: true,
    conversationKey: msg.conversationKey,
    content: msg.content,
    messageType: msg.messageType,
    sender: formatDmUser(msg.sender),
    recipient: formatDmUser(msg.recipient),
    createdAt: msg.createdAt,
    timestamp: new Date(msg.createdAt).toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }),
    fileName: msg.fileName,
    fileType: msg.fileType,
    fileSize: msg.fileSize,
    fileUrl: msg.fileUrl,
  };
}

async function verifyDmParticipant(currentUserId, peerId) {
  if (!isObjectIdOrHexString(peerId)) {
    return { errorStatus: 400, errorMessage: "Choose a valid teammate" };
  }
  if (String(currentUserId) === String(peerId)) {
    return { errorStatus: 400, errorMessage: "Cannot open a direct message with yourself" };
  }
  const peer = await User.findById(peerId).select("firstName lastName username avatar lastSeen role settings");
  if (!peer) {
    return { errorStatus: 404, errorMessage: "User not found" };
  }
  const sharedTeam = await Team.exists({ members: { $all: [currentUserId, peer._id] } });
  const key = buildDmKey(currentUserId, peer._id);
  const existingThread = sharedTeam ? true : await DirectMessage.exists({ conversationKey: key });
  if (!sharedTeam && !existingThread) {
    return { errorStatus: 403, errorMessage: "You can only direct message people in your teams" };
  }
  return { peer, key };
}

// @route   GET /api/chat/dm/:userId
// @desc    Get 1-on-1 direct message history with a teammate
// @access  Private
router.get(
  "/dm/:userId",
  authenticateSession,
  catchAsync(async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const check = await verifyDmParticipant(req.user._id, req.params.userId);
    if (check.errorStatus) {
      return res.status(check.errorStatus).json({ success: false, message: check.errorMessage });
    }
    const { peer, key } = check;
    const raw = await DirectMessage.find({ conversationKey: key, isDeleted: false })
      .populate("sender", "username firstName lastName avatar lastSeen")
      .populate("recipient", "username firstName lastName avatar lastSeen")
      .sort({ createdAt: -1, _id: -1 })
      .limit(80)
      .lean();

    await DirectMessage.updateMany(
      { conversationKey: key, recipient: req.user._id, readAt: null },
      { $set: { readAt: new Date() } },
    );

    const peerPrivacy = peer.settings?.privacy || {};
    const selfAllowDm = req.user.settings?.privacy?.allowDirectMessages !== false;
    const peerAllowDm = peerPrivacy.allowDirectMessages !== false;
    const canMessage = selfAllowDm && peerAllowDm;
    const blockedReason = !peerAllowDm
      ? "This teammate has disabled direct messages."
      : !selfAllowDm
        ? "Turn on 'Allow direct messages' in Settings to send or receive direct messages."
        : "";
    const showsOnline = peerPrivacy.showOnlineStatus !== false;
    const profileVisible = peerPrivacy.profileVisibility !== false;

    const onlineThreshold = Date.now() - 5 * 60 * 1000;
    const peerRoomSize = req.io?.sockets?.adapter?.rooms?.get(`user_${peer._id}`)?.size || 0;
    const isOnline = Boolean(
      showsOnline && (req.io ? peerRoomSize > 0 : (peer.lastSeen && new Date(peer.lastSeen).getTime() >= onlineThreshold)),
    );
    const displayName = [peer.firstName, peer.lastName].filter(Boolean).join(" ") || peer.username || "Member";

    res.json({
      success: true,
      recipient: {
        id: peer._id,
        name: displayName,
        username: profileVisible ? peer.username : "Private",
        avatar: profileVisible ? (peer.avatar || null) : null,
        role: peer.role,
        online: isOnline,
        showOnlineStatus: showsOnline,
        lastSeen: showsOnline ? (peer.lastSeen || null) : null,
        canMessage,
        blockedReason,
      },
      messages: raw.reverse().map(formatDmMessage),
    });
  }),
);

// @route   POST /api/chat/dm
// @desc    Send a 1-on-1 direct message to a teammate
// @access  Private
router.post(
  "/dm",
  authenticateSession,
  catchAsync(async (req, res) => {
    const { recipientId, content = "", messageType = "text", fileName, fileType, fileSize, fileUrl } = req.body || {};
    if (req.user.settings?.privacy?.allowDirectMessages === false) {
      return res.status(403).json({
        success: false,
        message: "Enable 'Allow direct messages' in Settings to send direct messages.",
      });
    }
    const check = await verifyDmParticipant(req.user._id, recipientId);
    if (check.errorStatus) {
      return res.status(check.errorStatus).json({ success: false, message: check.errorMessage });
    }
    const { peer, key } = check;
    if (peer.settings?.privacy?.allowDirectMessages === false) {
      return res.status(403).json({
        success: false,
        message: "This teammate has disabled direct messages.",
      });
    }
    const trimmed = String(content).trim();
    if (!["file", "image"].includes(messageType) && (!trimmed || trimmed.length > 2000)) {
      return res.status(400).json({ success: false, message: "Message must be between 1 and 2000 characters" });
    }
    if (messageType === "file" && (!fileName || !fileUrl)) {
      return res.status(400).json({ success: false, message: "File name and URL are required" });
    }

    const dm = await DirectMessage.create({
      conversationKey: key,
      participants: [req.user._id, peer._id].sort((a, b) => String(a).localeCompare(String(b))),
      sender: req.user._id,
      recipient: peer._id,
      content: trimmed,
      messageType: ["text", "file", "image"].includes(messageType) ? messageType : "text",
      fileName,
      fileType,
      fileSize,
      fileUrl,
    });

    await dm.populate("sender", "username firstName lastName avatar lastSeen");
    await dm.populate("recipient", "username firstName lastName avatar lastSeen");

    const formatted = formatDmMessage(dm);
    if (req.io) {
      req.io.to(`user_${peer._id}`).emit("new dm", formatted);
      req.io.to(`user_${req.user._id}`).emit("new dm", formatted);
    }

    res.status(201).json({
      success: true,
      message: formatted,
    });
  }),
);

module.exports = router;
