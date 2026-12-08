import { JwtPayload } from "jsonwebtoken";
import { Types } from "mongoose";
import {
  DECISION_TYPE,
  DISPUTE_STATUS,
  TDispute,
  TDisputeStatus,
} from "./dispute.interface";
import { User } from "../user/user.model";
import AppError from "../../errors/AppError";
import httpStatus from "http-status";
import { Order } from "../order/order.model";
import { Dispute } from "./dispute.model";
import QueryBuilder from "../../builder/queryBuilder";
import { ORDER_STATUS, PAYMENT_STATUS, USER_ROLE } from "../../interface/common";
import { OrderServices } from "../order/order.service";
import { NotificationServices } from "../notification/notification.service";

const DISPUTE_POPULATE_FIELDS = [
  { path: "customer", select: "name email" },
  { path: "vendor", select: "name email" },
  { path: "order" },
  { path: "resolvedBy", select: "name email" },
];

const normalizeDisputeQuery = (query: Record<string, unknown>) => {
  if (query.sort === "oldest") {
    return { ...query, sort: "createdAt" };
  }
  return query;
};

const executeOrderRefundForDispute = async (
  user: JwtPayload,
  disputeDoc: { _id: Types.ObjectId; order: Types.ObjectId; notes?: string },
  notes?: string
) => {
  const order = await Order.findById(disputeDoc.order);
  if (!order) {
    throw new AppError(httpStatus.NOT_FOUND, "Associated order not found");
  }

  if (
    order.status === ORDER_STATUS.REFUNDED ||
    order.paymentStatus === PAYMENT_STATUS.REFUNDED
  ) {
    return {
      alreadyRefunded: true,
      order,
      refund: order.refund ?? null,
    };
  }

  const reasonNote = notes || disputeDoc.notes || "";
  const refundReason = reasonNote
    ? `Dispute #${disputeDoc._id.toString()} refund approved: ${reasonNote}`
    : `Dispute #${disputeDoc._id.toString()} refund approved`;

  const refundResult = await OrderServices.orderRefundFromDB(
    user,
    order._id.toString(),
    { refundReason }
  );

  return {
    alreadyRefunded: false,
    order: refundResult.order,
    refund: refundResult.refund,
  };
};

const createDisputeIntoDB = async (
  user: JwtPayload,
  payload: {
    order: TDispute["order"] | string;
    reason: TDispute["reason"];
    details: TDispute["details"];
    evidenceUrls?: TDispute["evidenceUrls"];
  }
) => {
  const isUser = await User.isUserExistsByEmail(user.email);
  if (!isUser) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }

  const isOrder = await Order.findById(payload.order);
  if (!isOrder) {
    throw new AppError(httpStatus.NOT_FOUND, "Order not found");
  }

  if (isOrder.customer.toString() !== isUser._id.toString()) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not authorized to dispute this order"
    );
  }

  if (isOrder.status !== ORDER_STATUS.DELIVERED) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Disputes can only be created for delivered orders"
    );
  }

  const existingOrderDispute = await Dispute.findOne({ order: isOrder._id });
  if (existingOrderDispute) {
    throw new AppError(
      httpStatus.CONFLICT,
      "A dispute already exists for this order"
    );
  }

  const existingVendorDispute = await Dispute.findOne({
    customer: isUser._id,
    vendor: isOrder.vendor,
  });
  if (existingVendorDispute) {
    throw new AppError(
      httpStatus.CONFLICT,
      "A dispute for this vendor already exists for this customer"
    );
  }

  const created = await Dispute.create({
    order: isOrder._id,
    customer: isUser._id,
    vendor: isOrder.vendor,
    reason: payload.reason,
    details: payload.details,
    evidenceUrls: payload.evidenceUrls ?? [],
    status: DISPUTE_STATUS.OPEN,
  });

  try {
    await NotificationServices.createNotificationIntoDB({
      recipientRole: USER_ROLE.VENDOR,
      recipientId: isOrder.vendor,
      type: "ORDER_DELIVERED",
      message: `A new dispute has been filed for order #${isOrder.orderNo}.`,
      relatedId: created._id,
    });
  } catch (notifErr) {
    console.error("[Dispute Create] Vendor notification error:", notifErr);
  }

  return await Dispute.findById(created._id).populate(DISPUTE_POPULATE_FIELDS);
};

const allDisputesFromDB = async (query: Record<string, unknown>) => {
  const disputeQuery = new QueryBuilder(
    Dispute.find(),
    normalizeDisputeQuery(query)
  )
    .search(["reason", "details", "status", "decision", "notes"])
    .filter()
    .sort()
    .paginate()
    .fields();

  const meta = await disputeQuery.countTotal();
  const rawData = await disputeQuery.modelQuery;
  const data = await Dispute.populate(rawData, DISPUTE_POPULATE_FIELDS);

  return { meta, data };
};

const allDisputesByUserFromDB = async (
  user: JwtPayload,
  query: Record<string, unknown>
) => {
  const isUser = await User.isUserExistsByEmail(user.email);
  if (!isUser) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }

  let userFilter: Record<string, unknown>;
  if (isUser.role === USER_ROLE.CUSTOMER) {
    userFilter = { customer: isUser._id };
  } else if (isUser.role === USER_ROLE.VENDOR) {
    userFilter = { vendor: isUser._id };
  } else {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }

  const disputeQuery = new QueryBuilder(
    Dispute.find(userFilter),
    normalizeDisputeQuery(query)
  )
    .search(["reason", "details", "status", "decision", "notes"])
    .filter()
    .sort()
    .paginate()
    .fields();

  const meta = await disputeQuery.countTotal();
  const rawData = await disputeQuery.modelQuery;
  const data = await Dispute.populate(rawData, DISPUTE_POPULATE_FIELDS);

  return { meta, data };
};

const updateDisputeIntoDB = async (
  user: JwtPayload,
  id: string,
  payload: Partial<Pick<TDispute, "decision" | "notes">> & {
    status?: TDisputeStatus | typeof DECISION_TYPE.REFUNDED;
  }
) => {
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid dispute ID");
  }

  const isUser = await User.isUserExistsByEmail(user.email);
  if (!isUser) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }

  const isAdmin =
    isUser.role === USER_ROLE.ADMIN ||
    isUser.role === USER_ROLE.SUPER_ADMIN;

  if (!isAdmin) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not authorized to update disputes"
    );
  }

  const disputeDoc = await Dispute.findById(id);
  if (!disputeDoc) {
    throw new AppError(httpStatus.NOT_FOUND, "Dispute not found");
  }

  const targetDecision =
    payload.decision ??
    (payload.status === DECISION_TYPE.REFUNDED
      ? DECISION_TYPE.REFUNDED
      : payload.status === DISPUTE_STATUS.REJECTED
      ? DECISION_TYPE.REJECTED
      : disputeDoc.decision);

  const nextStatus =
    payload.status === DECISION_TYPE.REFUNDED
      ? DISPUTE_STATUS.RESOLVED
      : payload.status ??
        (targetDecision === DECISION_TYPE.REFUNDED
          ? DISPUTE_STATUS.RESOLVED
          : targetDecision === DECISION_TYPE.REJECTED
          ? DISPUTE_STATUS.REJECTED
          : disputeDoc.status);

  if (
    nextStatus === DISPUTE_STATUS.RESOLVED &&
    targetDecision === DECISION_TYPE.REFUNDED
  ) {
    await executeOrderRefundForDispute(
      user,
      disputeDoc,
      payload.notes ?? disputeDoc.notes
    );
  }

  const setFields: Record<string, unknown> = { status: nextStatus };
  const unsetFields: Record<string, 1> = {};

  if (targetDecision !== undefined) {
    setFields.decision = targetDecision;
    setFields.dispute = disputeDoc._id;
  }
  if (payload.notes !== undefined) {
    setFields.notes = payload.notes;
  }

  if (
    nextStatus === DISPUTE_STATUS.RESOLVED ||
    nextStatus === DISPUTE_STATUS.REJECTED
  ) {
    setFields.resolvedBy = isUser._id;
    setFields.dispute = disputeDoc._id;
  } else {
    unsetFields.resolvedBy = 1;
  }

  const updateOp: Record<string, unknown> = { $set: setFields };
  if (Object.keys(unsetFields).length > 0) {
    updateOp.$unset = unsetFields;
  }

  const updatedDispute = await Dispute.findByIdAndUpdate(id, updateOp, {
    new: true,
    runValidators: true,
  }).populate(DISPUTE_POPULATE_FIELDS);

  if (!updatedDispute) {
    throw new AppError(httpStatus.NOT_FOUND, "Dispute not found");
  }

  if (
    targetDecision &&
    targetDecision !== disputeDoc.decision &&
    (nextStatus === DISPUTE_STATUS.RESOLVED ||
      nextStatus === DISPUTE_STATUS.REJECTED)
  ) {
    try {
      await NotificationServices.createNotificationIntoDB({
        recipientRole: USER_ROLE.CUSTOMER,
        recipientId: disputeDoc.customer,
        type:
          targetDecision === DECISION_TYPE.REFUNDED
            ? "ORDER_CANCELLED"
            : "ORDER_DELIVERED",
        message:
          targetDecision === DECISION_TYPE.REFUNDED
            ? `Your dispute #${disputeDoc._id.toString().slice(-6).toUpperCase()} has been approved for a full refund.`
            : `Your dispute #${disputeDoc._id.toString().slice(-6).toUpperCase()} ruling has been issued: REJECTED.`,
        relatedId: disputeDoc._id,
      });
    } catch (notifErr) {
      console.error("[Dispute Update] Notification error:", notifErr);
    }
  }

  return updatedDispute;
};

export const DisputeServices = {
  createDisputeIntoDB,
  allDisputesFromDB,
  allDisputesByUserFromDB,
  updateDisputeIntoDB,
};