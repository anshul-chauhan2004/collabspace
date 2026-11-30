const express = require("express");
const { body, validationResult } = require("express-validator");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const Task = require("../models/Task");
const Team = require("../models/Team");
const User = require("../models/User");
const Message = require("../models/Message");
const { catchAsync, AppError } = require("../middleware/errorHandler");
const {
  requireTeamMembership,
  requireTeamOrganiser,
  requireAuth,
} = require("../middleware/auth");
const { logger } = require("../middleware/logger");
const {
  cacheMiddleware,
  invalidateCacheMiddleware,
} = require("../middleware/cache");

const router = express.Router();

const TASK_STATUS_LABELS = {
  todo: "To Do",
  in_progress: "In Progress",
  review: "Review",
  completed: "Completed",
  cancelled: "Cancelled",
};

const TASK_PRIORITY_LABELS = {
  low: "Low",
  medium: "Medium",
  high: "High",
  urgent: "Urgent",
};

function formatTaskStatusLabel(status) {
  return TASK_STATUS_LABELS[status] || status || "Unknown";
}

function formatTaskPriorityLabel(priority) {
  return TASK_PRIORITY_LABELS[priority] || priority || "Normal";
}

function formatTaskDueLabel(dueDate) {
  if (!dueDate) return "";
  const parsed = new Date(dueDate);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function normalizeDateKey(dueDate) {
  if (!dueDate) return "";
  const parsed = new Date(dueDate);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

async function resolvePersonName(userId) {
  if (!userId) return "";
  const person = await User.findById(userId).select("firstName lastName username").lean();
  if (!person) return "";
  return [person.firstName, person.lastName].filter(Boolean).join(" ").trim() || person.username || "";
}

async function postTaskUpdateMessage({ teamId, userId, taskId, action, taskTitle, customContent }) {
  if (!teamId || !userId || !taskId) return null;
  const message = await Message.createTaskUpdateMessage(
    teamId,
    userId,
    taskId,
    action,
    taskTitle,
    customContent,
  );
  await message.populate("sender", "username firstName lastName avatar");
  const { io } = require("../app");
  if (io) {
    io.to(`team-${teamId}`).emit("new message", {
      _id: message._id,
      content: message.content,
      messageType: message.messageType,
      metadata: message.metadata,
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
    });
  }
  return message;
}

// Helper function to check if user has access to a task
const checkTaskAccess = (task, userId) => {
  // If task has no team (orphaned), allow access for cleanup
  if (!task.team) {
    return { hasAccess: true, isOrphaned: true };
  }

  const hasAccess = task.team.members.includes(userId);
  return { hasAccess, isOrphaned: false };
};

// Helper function to handle orphaned task response
const handleOrphanedTask = (task, action = "view") => {
  if (action === "delete") {
    return {
      success: true,
      message: "Orphaned task deleted successfully (team was deleted)",
      data: { task: { ...task.toObject(), isOrphaned: true } },
    };
  }

  return {
    success: true,
    data: {
      task: {
        ...task.toObject(),
        isOrphaned: true,
        team: { name: "Deleted Team", members: [] },
      },
    },
  };
};

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadPath = process.env.UPLOAD_PATH || "./uploads";
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }
    cb(null, uploadPath);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, "task-" + uniqueSuffix + path.extname(file.originalname));
  },
});

const fileFilter = (req, file, cb) => {
  // Allow common file types
  const allowedTypes = [
    "image/jpeg",
    "image/png",
    "image/gif",
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/plain",
    "application/zip",
  ];

  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("File type not allowed"), false);
  }
};

const upload = multer({
  storage: storage,
  limits: {
    fileSize: parseInt(process.env.MAX_FILE_SIZE) || 5 * 1024 * 1024, // 5MB default
  },
  fileFilter: fileFilter,
});

// Validation middleware
const validateTaskCreation = [
  body("title")
    .trim()
    .isLength({ min: 3, max: 200 })
    .withMessage("Task title must be between 3 and 200 characters"),
  body("description")
    .optional()
    .trim()
    .isLength({ max: 2000 })
    .withMessage("Task description cannot exceed 2000 characters"),
  body("team").isMongoId().withMessage("Valid team ID is required"),
  body("assignedTo")
    .optional()
    .isMongoId()
    .withMessage("Valid user ID is required for assignment"),
  body("sourceMessage")
    .optional()
    .isMongoId()
    .withMessage("Valid source message ID is required"),
  body("priority")
    .optional()
    .isIn(["low", "medium", "high", "urgent"])
    .withMessage("Priority must be one of: low, medium, high, urgent"),
  body("dueDate")
    .optional()
    .isISO8601()
    .withMessage("Due date must be a valid date")
    .custom((value) => {
      if (value) {
        const dueDate = new Date(value);
        const today = new Date();
        today.setHours(0, 0, 0, 0); // Reset time to start of day
        dueDate.setHours(0, 0, 0, 0);

        if (dueDate < today) {
          throw new Error("Due date cannot be in the past");
        }
      }
      return true;
    }),
  body("estimatedHours")
    .optional()
    .isFloat({ min: 0, max: 1000 })
    .withMessage("Estimated hours must be between 0 and 1000"),
  body("tags").optional().isArray().withMessage("Tags must be an array"),
  body("tags.*")
    .optional()
    .trim()
    .isLength({ min: 1, max: 20 })
    .withMessage("Each tag must be between 1 and 20 characters"),
];

const validateTaskUpdate = [
  body("title")
    .optional()
    .trim()
    .isLength({ min: 3, max: 200 })
    .withMessage("Task title must be between 3 and 200 characters"),
  body("description")
    .optional()
    .trim()
    .isLength({ max: 2000 })
    .withMessage("Task description cannot exceed 2000 characters"),
  body("assignedTo")
    .optional()
    .isMongoId()
    .withMessage("Valid user ID is required for assignment"),
  body("status")
    .optional()
    .isIn(["todo", "in_progress", "review", "completed", "cancelled"])
    .withMessage(
      "Status must be one of: todo, in_progress, review, completed, cancelled"
    ),
  body("priority")
    .optional()
    .isIn(["low", "medium", "high", "urgent"])
    .withMessage("Priority must be one of: low, medium, high, urgent"),
  body("dueDate")
    .optional()
    .isISO8601()
    .withMessage("Due date must be a valid date")
    .custom((value) => {
      if (value) {
        const dueDate = new Date(value);
        const today = new Date();
        today.setHours(0, 0, 0, 0); // Reset time to start of day
        dueDate.setHours(0, 0, 0, 0);

        if (dueDate < today) {
          throw new Error("Due date cannot be in the past");
        }
      }
      return true;
    }),
  body("estimatedHours")
    .optional()
    .isFloat({ min: 0, max: 1000 })
    .withMessage("Estimated hours must be between 0 and 1000"),
  body("progress")
    .optional()
    .isInt({ min: 0, max: 100 })
    .withMessage("Progress must be between 0 and 100"),
  body("tags").optional().isArray().withMessage("Tags must be an array"),
  body("tags.*")
    .optional()
    .trim()
    .isLength({ min: 1, max: 20 })
    .withMessage("Each tag must be between 1 and 20 characters"),
];

const validateComment = [
  body("content")
    .trim()
    .isLength({ min: 1, max: 1000 })
    .withMessage("Comment content must be between 1 and 1000 characters"),
];

const validateTimeLog = [
  body("hours")
    .isFloat({ min: 0.1, max: 24 })
    .withMessage("Hours must be between 0.1 and 24"),
  body("description")
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage("Description cannot exceed 500 characters"),
];

// @route   GET /api/tasks
// @desc    Get tasks for user
// @access  Private
router.get(
  "/",
  requireAuth,
  catchAsync(async (req, res) => {
    try {
      const {
        page = 1,
        limit = 20,
        team,
        status,
        priority,
        assignedTo,
        search,
        sortBy = "createdAt",
        sortOrder = "desc",
        organiser = false,
      } = req.query;

      const options = { status, team, assignedTo };

      // Remove undefined options
      Object.keys(options).forEach(
        (key) => options[key] === undefined && delete options[key]
      );

      const skip = (page - 1) * limit;
      const sort = { [sortBy]: sortOrder === "desc" ? -1 : 1 };

      let tasks;
      let total;

      if (organiser === "true") {
        // Get tasks for teams where user is admin/organiser
        const userTeams = await Team.find({ admin: req.user._id }).select(
          "_id"
        );
        const teamIds = userTeams.map((team) => team._id);

        const query = {
          $or: [
            { createdBy: req.user._id }, // Tasks created by the organiser
            { team: { $in: teamIds } }, // Tasks in teams they admin
          ],
          isArchived: false,
        };

        if (status) query.status = status;
        if (team) query.team = team;
        if (assignedTo) query.assignedTo = assignedTo;

        tasks = await Task.find(query)
          .populate("team", "name")
          .populate("createdBy", "username firstName lastName")
          .sort(sort)
          .skip(skip)
          .limit(parseInt(limit));

        console.log("Tasks found:", tasks.length);
        tasks.forEach((task) => {
          console.log(
            `- Task: ${task.title}, Team: ${task.team?.name}, Status: ${task.status}`
          );
        });

        total = await Task.countDocuments(query);
      } else {
        // Get tasks for user
        const teamIds = await Team.find({ members: req.user._id }).distinct("_id");
        options.memberTeams = teamIds;
        tasks = await Task.findByUser(req.user._id, options)
          .sort(sort)
          .skip(skip)
          .limit(parseInt(limit));

        // Get total count
        total = await Task.countDocuments(Task.forUser(req.user._id, options));
      }

      res.json({
        success: true,
        data: {
          tasks,
          pagination: {
            page: parseInt(page),
            limit: parseInt(limit),
            total,
            pages: Math.ceil(total / limit),
          },
        },
      });
    } catch (error) {
      logger.error("Get tasks error:", error);
      throw new AppError("Failed to get tasks", 500);
    }
  })
);

// @route   GET /api/tasks/team/:teamId
// @desc    Get tasks for a specific team
// @access  Private (Team Member)
router.get(
  "/team/:teamId",
  requireTeamMembership,
  catchAsync(async (req, res) => {
    try {
      const {
        page = 1,
        limit = 20,
        status,
        priority,
        assignedTo,
        search,
        sortBy = "createdAt",
        sortOrder = "desc",
      } = req.query;

      const options = { status, priority, assignedTo };

      // Remove undefined options
      Object.keys(options).forEach(
        (key) => options[key] === undefined && delete options[key]
      );

      const skip = (page - 1) * limit;
      const sort = { [sortBy]: sortOrder === "desc" ? -1 : 1 };

      const tasks = await Task.findByTeam(req.params.teamId, options)
        .sort(sort)
        .skip(skip)
        .limit(parseInt(limit));

      const total = await Task.countDocuments({
        team: req.params.teamId,
        isArchived: false,
        ...options,
      });

      res.json({
        success: true,
        data: {
          tasks,
          pagination: {
            page: parseInt(page),
            limit: parseInt(limit),
            total,
            pages: Math.ceil(total / limit),
          },
        },
      });
    } catch (error) {
      logger.error("Get team tasks error:", error);
      throw new AppError("Failed to get team tasks", 500);
    }
  })
);

// @route   GET /api/tasks/overdue
// @desc    Get overdue tasks
// @access  Private
router.get(
  "/overdue",
  catchAsync(async (req, res) => {
    try {
      const { team } = req.query;
      const teamId = team || null;

      const overdueTasks = await Task.findOverdue(teamId);

      res.json({
        success: true,
        data: { tasks: overdueTasks },
      });
    } catch (error) {
      logger.error("Get overdue tasks error:", error);
      throw new AppError("Failed to get overdue tasks", 500);
    }
  })
);

// @route   POST /api/tasks
// @desc    Create a new task
// @access  Private
router.post(
  "/",
  requireAuth,
  validateTaskCreation,
  invalidateCacheMiddleware(["realtime:notifications:*"], true), // Only real-time notifications
  invalidateCacheMiddleware([`team-*`, `user-*`, `stats-*`]),
  catchAsync(async (req, res) => {
    // Set client cache invalidation headers
    res.setHeader("X-Invalidate-Client-Cache", "tasks,dashboard");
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
        title,
        description,
        team,
        assignedTo,
        sourceMessage,
        priority,
        status,
        dueDate,
        estimatedHours,
        tags,
      } = req.body;

      // Verify user is member of the team
      const teamDoc = await Team.findById(team);
      if (!teamDoc || !teamDoc.members.includes(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: "You are not a member of this team",
        });
      }

      if (assignedTo && !teamDoc.members.includes(assignedTo)) {
        return res.status(400).json({
          success: false,
          message: "Choose an assignee who belongs to this team",
        });
      }

      if (sourceMessage && !(await Message.exists({
        _id: sourceMessage,
        team: teamDoc._id,
        isDeleted: false,
        messageType: { $in: ["text", "file", "image"] },
      }))) {
        return res.status(404).json({
          success: false,
          message: "The original message is no longer available in this team",
        });
      }

      // Create new task
      const validStatuses = ["todo", "in_progress", "review", "completed"];
      const task = new Task({
        title,
        description,
        team: teamDoc._id,
        createdBy: req.user._id,
        assignedTo,
        sourceMessage,
        priority,
        ...(validStatuses.includes(status) ? { status } : {}),
        dueDate,
        estimatedHours,
        tags,
      });

      await task.save();

      // A stats refresh can be retried independently of the saved task.
      try {
        await teamDoc.updateTaskStats();
      } catch (error) {
        logger.warn("Failed to refresh task stats:", error.message);
      }

      // Keep the successful create response if related display data is unavailable.
      try {
        await task.populate([
          { path: "team", select: "name" },
          { path: "createdBy", select: "username firstName lastName avatar" },
          ...(assignedTo ? [{ path: "assignedTo", select: "username firstName lastName avatar" }] : []),
        ]);
      } catch (error) {
        logger.warn("Failed to load related task data:", error.message);
      }

      // Create system message for task creation
      try {
        const assigneeName = task.assignedTo
          ? [task.assignedTo.firstName, task.assignedTo.lastName].filter(Boolean).join(" ").trim() || task.assignedTo.username
          : "";
        const createDetails = [
          priority ? `${formatTaskPriorityLabel(priority)} priority` : "",
          assigneeName ? `assigned to ${assigneeName}` : "",
        ].filter(Boolean);
        const createdContent = createDetails.length
          ? `created a new task "${title}" (${createDetails.join(", ")})`
          : `created a new task "${title}"`;
        await postTaskUpdateMessage({
          teamId: team,
          userId: req.user._id,
          taskId: task._id,
          action: "created",
          taskTitle: title,
          customContent: createdContent,
        });
      } catch (error) {
        logger.warn("Failed to create task update message:", error.message);
      }

      logger.info(
        `User ${req.user.username} created task: ${title} in team: ${teamDoc.name}`
      );

      // Send successful response first
      res.status(201).json({
        success: true,
        message: "Task created successfully",
        data: { task },
      });

      // Emit organiser summary (team admin) - temporarily disabled for debugging
      // try {
      //   const { emitOrganiserSummary } = require('../app');
      //   if (emitOrganiserSummary) {
      //     emitOrganiserSummary(teamDoc.admin.toString());
      //   }
      // } catch (e) {
      //   logger.warn('Failed to emit organiser summary after task create:', e.message);
      // }
    } catch (error) {
      logger.error("Create task error:", error);
      throw new AppError("Failed to create task", 500);
    }
  })
);

// @route   GET /api/tasks/:id
// @desc    Get task details
// @access  Private
router.get(
  "/:id",
  requireAuth,
  catchAsync(async (req, res) => {
    try {
      const task = await Task.findById(req.params.id)
        .populate("team", "name members")
        .populate("createdBy", "username firstName lastName avatar")
        .populate("assignedTo", "username firstName lastName avatar")
        .populate("comments.author", "username firstName lastName avatar")
        .populate("timeLogs.user", "username firstName lastName avatar");

      if (!task) {
        return res.status(404).json({
          success: false,
          message: "Task not found",
        });
      }

      // Check if task has a valid team
      if (!task.team) {
        // Orphaned task - return task details but mark as orphaned
        return res.json({
          success: true,
          data: {
            task: {
              ...task.toObject(),
              isOrphaned: true,
              team: { name: "Deleted Team", members: [] },
            },
          },
        });
      }

      // Check if user has access to this task
      if (!task.team.members.includes(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: "You do not have access to this task",
        });
      }

      res.json({
        success: true,
        data: { task },
      });
    } catch (error) {
      logger.error("Get task details error:", error);
      throw new AppError("Failed to get task details", 500);
    }
  })
);

// @route   PUT /api/tasks/:id
// @desc    Update task
// @access  Private
router.put(
  "/:id",
  requireAuth,
  validateTaskUpdate,
  invalidateCacheMiddleware(["realtime:notifications:*"], true), // Only real-time data
  invalidateCacheMiddleware([`team-*`, `user-*`, `stats-*`]),
  catchAsync(async (req, res) => {
    // Set client cache invalidation headers
    res.setHeader("X-Invalidate-Client-Cache", "tasks,dashboard");
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: "Validation failed",
          errors: errors.array(),
        });
      }

      const task = await Task.findById(req.params.id)
        .populate("team", "name members admin")
        .populate("createdBy", "_id");

      console.log("Task found for update:", {
        id: task?._id,
        title: task?.title,
        teamMembers: task?.team?.members?.length,
        teamAdmin: task?.team?.admin,
        createdBy: task?.createdBy,
      });

      if (!task) {
        return res.status(404).json({
          success: false,
          message: "Task not found",
        });
      }

      // Check if user has access to this task
      const userId = req.user._id.toString();
      const teamMemberIds = task.team.members.map((member) =>
        member.toString()
      );
      const teamAdminId = task.team.admin ? task.team.admin.toString() : null;

      const hasAccess =
        teamMemberIds.includes(userId) ||
        (teamAdminId && teamAdminId === userId) ||
        (task.createdBy && task.createdBy.toString() === userId);

      if (!hasAccess) {
        console.log("Access denied for task update. User:", userId);
        console.log("Team members:", teamMemberIds);
        console.log("Team admin:", teamAdminId);
        console.log(
          "Task creator:",
          task.createdBy ? task.createdBy.toString() : "none"
        );
        return res.status(403).json({
          success: false,
          message: "You do not have access to this task",
        });
      }

      const updateData = req.body;

      const movingTeam = updateData.team && String(task.team._id) !== updateData.team;
      if (task.sourceMessage && movingTeam) {
        return res.status(400).json({
          success: false,
          message: "Tasks created from chat stay in the team that owns the conversation",
        });
      }
      const assignedTo = updateData.assignedTo || task.assignedTo;
      if (updateData.assignedTo || (movingTeam && assignedTo)) {
        const targetTeam = movingTeam ? await Team.findById(updateData.team) : task.team;
        if (!targetTeam?.members.includes(assignedTo)) {
          return res.status(400).json({
            success: false,
            message: "Choose an assignee who belongs to the task's team",
          });
        }
      }

      // Remove undefined fields
      Object.keys(updateData).forEach(
        (key) => updateData[key] === undefined && delete updateData[key]
      );

      const previousSnapshot = {
        title: task.title,
        description: task.description || "",
        status: task.status,
        priority: task.priority,
        dueKey: normalizeDateKey(task.dueDate),
        assignedTo: task.assignedTo ? String(task.assignedTo._id || task.assignedTo) : "",
        category: task.category || "",
        estimatedHours: task.estimatedHours ?? null,
      };

      // Update task
      console.log("Attempting to update task with data:", updateData);
      Object.assign(task, updateData);
      await task.save();
      console.log("Task updated successfully");

      // Re-populate the team if it was changed
      if (updateData.team) {
        await task.populate("team", "name members admin");
        console.log("Team re-populated after update");
      }

      // Update team stats
      try {
        if (task.team && typeof task.team.updateTaskStats === "function") {
          await task.team.updateTaskStats();
          console.log("Team stats updated");
        } else {
          console.log("Team stats update skipped - method not available");
        }
      } catch (statsError) {
        console.error("Error updating team stats:", statsError);
        logger.warn("Failed to update team stats:", statsError.message);
      }

      // Populate updated task data
      await task.populate("team", "name");
      await task.populate("createdBy", "username firstName lastName avatar");

      // Create system message for specific task changes
      try {
        const changeDetails = [];
        if (updateData.title !== undefined && task.title !== previousSnapshot.title) {
          changeDetails.push(`title changed from "${previousSnapshot.title}" to "${task.title}"`);
        }
        if (updateData.description !== undefined && (task.description || "") !== previousSnapshot.description) {
          changeDetails.push("updated description");
        }
        if (updateData.status !== undefined && task.status !== previousSnapshot.status) {
          changeDetails.push(`status: ${formatTaskStatusLabel(previousSnapshot.status)} -> ${formatTaskStatusLabel(task.status)}`);
        }
        if (updateData.priority !== undefined && task.priority !== previousSnapshot.priority) {
          changeDetails.push(`priority: ${formatTaskPriorityLabel(previousSnapshot.priority)} -> ${formatTaskPriorityLabel(task.priority)}`);
        }
        if (updateData.dueDate !== undefined) {
          const nextDueKey = normalizeDateKey(task.dueDate);
          if (nextDueKey !== previousSnapshot.dueKey) {
            changeDetails.push(nextDueKey ? `due date set to ${formatTaskDueLabel(task.dueDate)}` : "removed due date");
          }
        }
        if (updateData.assignedTo !== undefined) {
          const nextAssignee = task.assignedTo ? String(task.assignedTo._id || task.assignedTo) : "";
          if (nextAssignee !== previousSnapshot.assignedTo) {
            const assigneeName = nextAssignee ? await resolvePersonName(nextAssignee) : "";
            changeDetails.push(assigneeName ? `assigned to ${assigneeName}` : "unassigned");
          }
        }
        if (updateData.category !== undefined && (task.category || "") !== previousSnapshot.category) {
          changeDetails.push(task.category ? `category set to ${task.category}` : "cleared category");
        }
        if (updateData.estimatedHours !== undefined && (task.estimatedHours ?? null) !== previousSnapshot.estimatedHours) {
          changeDetails.push(`estimated hours set to ${task.estimatedHours ?? 0}`);
        }

        if (changeDetails.length > 0) {
          let customContent;
          let messageAction = "updated";
          if (changeDetails.length === 1 && updateData.status !== undefined && task.status !== previousSnapshot.status) {
            if (task.status === "completed") {
              messageAction = "completed";
              customContent = `marked the task "${task.title}" as Completed (was ${formatTaskStatusLabel(previousSnapshot.status)})`;
            } else if (task.status === "cancelled") {
              messageAction = "cancelled";
              customContent = `cancelled the task "${task.title}" (was ${formatTaskStatusLabel(previousSnapshot.status)})`;
            } else {
              customContent = `moved the task "${task.title}" from ${formatTaskStatusLabel(previousSnapshot.status)} to ${formatTaskStatusLabel(task.status)}`;
            }
          } else {
            customContent = `updated the task "${task.title}" (${changeDetails.join(", ")})`;
          }

          await postTaskUpdateMessage({
            teamId: task.team._id,
            userId: req.user._id,
            taskId: task._id,
            action: messageAction,
            taskTitle: task.title,
            customContent,
          });
        }
      } catch (error) {
        logger.warn("Failed to create task update message:", error.message);
      }

      logger.info(`User ${req.user.username} updated task: ${task.title}`);

      // Emit real-time updates
      try {
        const { emitOrganiserSummary, io } = require("../app");

        // Emit to organiser dashboard (team admin)
        if (task.team && task.team.admin) {
          emitOrganiserSummary &&
            emitOrganiserSummary(task.team.admin.toString());
        }

        // Emit task update to team members
        if (io && task.team) {
          io.to(`team-${task.team._id}`).emit("task updated", {
            taskId: task._id,
            task: task,
            updatedBy: req.user._id,
            timestamp: new Date(),
          });
          console.log("Emitted task updated event to team");
        }

        // Emit dashboard refresh to all connected organiser sockets
        if (io && task.team && task.team.admin) {
          io.emit("dashboard refresh", {
            type: "task_updated",
            taskId: task._id,
            teamId: task.team._id,
            organiserId: task.team.admin,
          });
          console.log("Emitted dashboard refresh event");
        }
      } catch (e) {
        console.error("Failed to emit real-time updates:", e);
        logger.warn("Failed to emit real-time updates after task update");
      }

      res.json({
        success: true,
        message: "Task updated successfully",
        data: { task },
      });
    } catch (error) {
      logger.error("Update task error:", error);
      throw new AppError("Failed to update task", 500);
    }
  })
);

// @route   DELETE /api/tasks/:id
// @desc    Delete task
// @access  Private
router.delete(
  "/:id",
  requireAuth,
  invalidateCacheMiddleware(["realtime:notifications:*"], true), // Only real-time data
  invalidateCacheMiddleware([`team-*`, `user-*`, `stats-*`]),
  catchAsync(async (req, res) => {
    // Set client cache invalidation headers
    res.setHeader("X-Invalidate-Client-Cache", "tasks,dashboard");
    try {
      const task = await Task.findById(req.params.id).populate(
        "team",
        "name members admin"
      );

      if (!task) {
        return res.status(404).json({
          success: false,
          message: "Task not found",
        });
      }

      // Check if task has a valid team
      if (!task.team) {
        // Orphaned task - team was deleted, allow deletion for cleanup
        logger.info(`Deleting orphaned task: ${task.title} (team was deleted)`);

        await Task.findByIdAndDelete(req.params.id);

        logger.info(`Orphaned task deleted successfully`);

        return res.json({
          success: true,
          message: "Orphaned task deleted successfully",
        });
      }

      // Check if user has access to this task (either team member or team admin)
      const isTeamMember = task.team.members.some(
        (member) => member.toString() === req.user._id.toString()
      );
      const isTeamAdmin =
        task.team.admin &&
        task.team.admin.toString() === req.user._id.toString();

      if (!isTeamMember && !isTeamAdmin) {
        return res.status(403).json({
          success: false,
          message: "You do not have access to this task",
        });
      }

      // Only task creator or team admin can delete
      if (
        task.createdBy.toString() !== req.user._id.toString() &&
        !isTeamAdmin
      ) {
        return res.status(403).json({
          success: false,
          message: "Only task creator or team admin can delete this task",
        });
      }

      const taskTitle = task.title;
      const teamId = task.team._id || task.team;

      logger.info(
        `Attempting to delete task: ${taskTitle}, Team ID: ${teamId}`
      );

      const teamDoc = await Team.findById(teamId);

      logger.info(`Team document found: ${teamDoc ? "Yes" : "No"}`);

      await Task.findByIdAndDelete(req.params.id);

      logger.info(`Task deleted from database successfully`);

      // Update team stats
      if (teamDoc) {
        logger.info(`Updating team stats...`);
        await teamDoc.updateTaskStats();
        logger.info(`Team stats updated successfully`);
      }

      logger.info(`User ${req.user.username} deleted task: ${taskTitle}`);

      // Emit organiser summary (team admin)
      try {
        const { emitOrganiserSummary } = require("../app");
        if (task.team && task.team.admin) {
          emitOrganiserSummary &&
            emitOrganiserSummary(task.team.admin.toString());
        }
      } catch (e) {
        logger.warn("Failed to emit organiser summary after task delete");
      }

      res.json({
        success: true,
        message: "Task deleted successfully",
      });
    } catch (error) {
      logger.error("Delete task error:", {
        error: error.message,
        stack: error.stack,
        taskId: req.params.id,
        userId: req.user._id,
      });
      throw new AppError("Failed to delete task", 500);
    }
  })
);

// @route   POST /api/tasks/:id/assign
// @desc    Assign task to user
// @access  Private
router.post(
  "/:id/assign",
  requireAuth,
  [body("userId").isMongoId().withMessage("Valid user ID is required")],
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

      const { userId } = req.body;

      const task = await Task.findById(req.params.id).populate(
        "team",
        "name members"
      );

      if (!task) {
        return res.status(404).json({
          success: false,
          message: "Task not found",
        });
      }

      // Check if user has access to this task
      if (!task.team?.members.includes(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: "You do not have access to this task",
        });
      }

      // Verify assigned user is member of the team
      if (!task.team.members.includes(userId)) {
        return res.status(400).json({
          success: false,
          message: "Assigned user must be a member of the team",
        });
      }

      // Assign task
      task.assignedTo = userId;
      await task.save();

      // Create system message for task assignment
      try {
        const assigneeName = await resolvePersonName(userId);
        const assignContent = assigneeName
          ? `assigned the task "${task.title}" to ${assigneeName}`
          : `assigned the task "${task.title}"`;
        await postTaskUpdateMessage({
          teamId: task.team._id,
          userId: req.user._id,
          taskId: task._id,
          action: "assigned",
          taskTitle: task.title,
          customContent: assignContent,
        });
      } catch (error) {
        logger.warn("Failed to create task update message:", error.message);
      }

      logger.info(
        `User ${req.user.username} assigned task: ${task.title} to user: ${userId}`
      );

      res.json({
        success: true,
        message: "Task assigned successfully",
        data: { task },
      });
    } catch (error) {
      logger.error("Assign task error:", error);
      throw new AppError("Failed to assign task", 500);
    }
  })
);

// @route   POST /api/tasks/:id/status
// @desc    Update task status
// @access  Private
router.post(
  "/:id/status",
  requireAuth, // Add authentication middleware
  [
    body("status")
      .isIn(["todo", "in_progress", "review", "completed", "cancelled"])
      .withMessage(
        "Status must be one of: todo, in_progress, review, completed, cancelled"
      ),
  ],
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

      const { status } = req.body;
      logger.info(
        `Attempting to update task ${req.params.id} to status: ${status}`
      );

      const task = await Task.findById(req.params.id).populate("team", "name");

      if (!task) {
        logger.error(`Task not found: ${req.params.id}`);
        return res.status(404).json({
          success: false,
          message: "Task not found",
        });
      }

      logger.info(`Found task: ${task.title}, current status: ${task.status}`);

      // Check if user has access to this task
      const team = await Team.findById(task.team);
      if (!team) {
        logger.error(`Team not found for task: ${task.team}`);
        return res.status(404).json({
          success: false,
          message: "Team not found",
        });
      }

      logger.info(
        `Team found: ${team.name}, admin: ${team.admin}, members: ${team.members}, user: ${req.user._id}`
      );

      if (
        !team.members.includes(req.user._id) &&
        !team.admin.equals(req.user._id)
      ) {
        logger.error(
          `User ${req.user._id} does not have access to task ${req.params.id} in team ${team._id}`
        );
        return res.status(403).json({
          success: false,
          message: "You do not have access to this task",
        });
      }

      logger.info(`User has access, updating status...`);

      const previousStatus = task.status;

      // Update status
      await task.updateStatus(status, req.user._id);

      logger.info(`Status updated successfully`);

      // Create system message for specific status change
      try {
        if (previousStatus !== status) {
          const action = status === "completed" ? "completed" : status === "cancelled" ? "cancelled" : "updated";
          const prevLabel = formatTaskStatusLabel(previousStatus);
          const nextLabel = formatTaskStatusLabel(status);
          const statusContent = status === "completed"
            ? `marked the task "${task.title}" as Completed (was ${prevLabel})`
            : status === "cancelled"
              ? `cancelled the task "${task.title}" (was ${prevLabel})`
              : `moved the task "${task.title}" from ${prevLabel} to ${nextLabel}`;
          await postTaskUpdateMessage({
            teamId: task.team._id,
            userId: req.user._id,
            taskId: task._id,
            action,
            taskTitle: task.title,
            customContent: statusContent,
          });
        }
      } catch (error) {
        logger.warn("Failed to create task update message:", error.message);
      }

      logger.info(
        `User ${req.user.username} updated task status: ${task.title} to ${status}`
      );

      res.json({
        success: true,
        message: "Task status updated successfully",
        data: { task },
      });
    } catch (error) {
      logger.error("Update task status error:", error);
      logger.error("Error details:", {
        message: error.message,
        stack: error.stack,
        taskId: req.params.id,
        status: req.body.status,
        userId: req.user._id,
      });
      throw new AppError("Failed to update task status", 500);
    }
  })
);

// @route   POST /api/tasks/:id/comments
// @desc    Add comment to task
// @access  Private
router.post(
  "/:id/comments",
  validateComment,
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

      const { content } = req.body;

      const task = await Task.findById(req.params.id).populate(
        "team",
        "name members"
      );

      if (!task) {
        return res.status(404).json({
          success: false,
          message: "Task not found",
        });
      }

      // Check if user has access to this task
      if (!task.team.members.includes(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: "You do not have access to this task",
        });
      }

      // Add comment
      const comment = await task.addComment(content, req.user._id);

      // Populate comment author
      await comment.populate("author", "username firstName lastName avatar");

      logger.info(
        `User ${req.user.username} added comment to task: ${task.title}`
      );

      res.json({
        success: true,
        message: "Comment added successfully",
        data: { comment },
      });
    } catch (error) {
      logger.error("Add comment error:", error);
      throw new AppError("Failed to add comment", 500);
    }
  })
);

// @route   POST /api/tasks/:id/time-log
// @desc    Log time to task
// @access  Private
router.post(
  "/:id/time-log",
  validateTimeLog,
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

      const { hours, description } = req.body;

      const task = await Task.findById(req.params.id).populate(
        "team",
        "name members"
      );

      if (!task) {
        return res.status(404).json({
          success: false,
          message: "Task not found",
        });
      }

      // Check if user has access to this task
      if (!task.team.members.includes(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: "You do not have access to this task",
        });
      }

      // Log time
      const timeLog = await task.logTime(req.user._id, hours, description);

      // Populate time log user
      await timeLog.populate("user", "username firstName lastName avatar");

      logger.info(
        `User ${req.user.username} logged ${hours} hours to task: ${task.title}`
      );

      res.json({
        success: true,
        message: "Time logged successfully",
        data: { timeLog },
      });
    } catch (error) {
      logger.error("Log time error:", error);
      throw new AppError("Failed to log time", 500);
    }
  })
);

// @route   POST /api/tasks/:id/archive
// @desc    Archive task
// @access  Private
router.post(
  "/:id/archive",
  catchAsync(async (req, res) => {
    try {
      const task = await Task.findById(req.params.id).populate(
        "team",
        "name members"
      );

      if (!task) {
        return res.status(404).json({
          success: false,
          message: "Task not found",
        });
      }

      // Check if user has access to this task
      if (!task.team.members.includes(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: "You do not have access to this task",
        });
      }

      // Archive task
      task.isArchived = true;
      await task.save();

      logger.info(`User ${req.user.username} archived task: ${task.title}`);

      res.json({
        success: true,
        message: "Task archived successfully",
      });
    } catch (error) {
      logger.error("Archive task error:", error);
      throw new AppError("Failed to archive task", 500);
    }
  })
);

// @route   POST /api/tasks/:id/restore
// @desc    Restore archived task
// @access  Private
router.post(
  "/:id/restore",
  catchAsync(async (req, res) => {
    try {
      const task = await Task.findById(req.params.id).populate(
        "team",
        "name members"
      );

      if (!task) {
        return res.status(404).json({
          success: false,
          message: "Task not found",
        });
      }

      // Check if user has access to this task
      if (!task.team.members.includes(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: "You do not have access to this task",
        });
      }

      // Restore task
      task.isArchived = false;
      await task.save();

      logger.info(`User ${req.user.username} restored task: ${task.title}`);

      res.json({
        success: true,
        message: "Task restored successfully",
      });
    } catch (error) {
      logger.error("Restore task error:", error);
      throw new AppError("Failed to restore task", 500);
    }
  })
);

module.exports = router;
