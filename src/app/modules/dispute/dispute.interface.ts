import { Types } from "mongoose";

export const DISPUTE_STATUS = {
  OPEN: "OPEN",
  UNDER_REVIEW: "UNDER_REVIEW",
  RESOLVED: "RESOLVED",
  REJECTED: "REJECTED",
} as const;

export type TDisputeStatus = keyof typeof DISPUTE_STATUS;

export const DECISION_TYPE = {
  REFUNDED: "REFUNDED",
  REJECTED: "REJECTED",
} as const;

export type TDecisionType = keyof typeof DECISION_TYPE;

export type TDispute = {
  order: Types.ObjectId;
  customer: Types.ObjectId;
  vendor: Types.ObjectId;
  reason: string;
  details: string;
  evidenceUrls: string[];
  status: TDisputeStatus;
  dispute?: Types.ObjectId;
  resolvedBy?: Types.ObjectId;
  decision?: TDecisionType;
  notes?: string;
};

export type TCreateDispute = Pick<TDispute, "order" | "reason" | "details"> & {
  evidenceUrls?: string[];
};

export type TUpdateDispute = {
  status?: TDisputeStatus | typeof DECISION_TYPE.REFUNDED;
  decision?: TDecisionType;
  notes?: string;
};
