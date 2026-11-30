const mongoose = require("mongoose");

const directMessageSchema = new mongoose.Schema(
  {
    conversationKey: {
      type: String,
      required: true,
      index: true,
    },
    participants: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
      },
    ],
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    content: {
      type: String,
      trim: true,
      maxlength: [2000, "Message content cannot exceed 2000 characters"],
      default: "",
    },
    messageType: {
      type: String,
      enum: ["text", "file", "image"],
      default: "text",
    },
    fileName: String,
    fileType: String,
    fileSize: Number,
    fileUrl: String,
    readAt: {
      type: Date,
      default: null,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  },
);

directMessageSchema.index({ conversationKey: 1, createdAt: 1 });
directMessageSchema.index({ recipient: 1, readAt: 1, createdAt: -1 });

module.exports = mongoose.model("DirectMessage", directMessageSchema);
