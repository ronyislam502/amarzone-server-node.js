import { Schema, model } from "mongoose";
import {
  DECISION_TYPE,
  DISPUTE_STATUS,
  TDispute,
} from "./dispute.interface";

const disputeSchema = new Schema<TDispute>(
  {
    order: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: true,
    },
    customer: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    vendor: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    reason: {
      type: String,
      required: [true, "Reason is required"],
      trim: true,
    },
    details: {
      type: String,
      required: [true, "Details are required"],
      trim: true,
    },
    evidenceUrls: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: Object.keys(DISPUTE_STATUS),
      default: DISPUTE_STATUS.OPEN,
      required: true,
    },
    dispute: {
      type: Schema.Types.ObjectId,
      ref: "Dispute",
    },
    resolvedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    decision: {
      type: String,
      enum: Object.keys(DECISION_TYPE),
    },
    notes: {
      type: String,
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

disputeSchema.pre("find", function (next) {
  this.find({ isDeleted: { $ne: true } });
  next();
});

disputeSchema.pre("findOne", function (next) {
  this.find({ isDeleted: { $ne: true } });
  next();
});

disputeSchema.pre("aggregate", function (next) {
  this.pipeline().unshift({ $match: { isDeleted: { $ne: true } } });
  next();
});


export const Dispute = model<TDispute>("Dispute", disputeSchema);
