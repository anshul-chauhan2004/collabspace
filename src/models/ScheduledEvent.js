const mongoose = require("mongoose");

const scheduledEventSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    notes: {
      type: String,
      trim: true,
      default: "",
      maxlength: 500,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    team: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Team",
      default: null,
    },
    participants: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    scheduledFor: {
      type: Date,
      required: true,
    },
    mode: {
      type: String,
      enum: ["datetime", "timer"],
      default: "datetime",
    },
    dismissedBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    chatNotifiedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

scheduledEventSchema.index({ participants: 1, scheduledFor: 1 });
scheduledEventSchema.index({ user: 1, scheduledFor: 1 });
scheduledEventSchema.index({ team: 1, scheduledFor: 1, chatNotifiedAt: 1 });

module.exports = mongoose.model("ScheduledEvent", scheduledEventSchema);
