import { JwtPayload } from "jsonwebtoken";
import { Types } from "mongoose";
import {
  DISPUTE_STATUS,
  TCreateDispute,
  TUpdateDispute,
} from "./dispute.interface";
import { User } from "../user/user.model";
import AppError from "../../errors/AppError";
import httpStatus from "http-status";
import { Order } from "../order/order.model";
import { Dispute } from "./dispute.model";
import QueryBuilder from "../../builder/queryBuilder";
import { USER_ROLE } from "../../interface/common";

const createDisputeIntoDB = async (
    user: JwtPayload,
    payload: TCreateDispute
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

    return Dispute.create({
      order: isOrder._id,
      customer: isUser._id,
      vendor: isOrder.vendor,
      reason: payload.reason,
      details: payload.details,
      evidenceUrls: payload.evidenceUrls ?? [],
      status: DISPUTE_STATUS.OPEN,
    });
};

const allDisputesFromDB = async (query: Record<string, unknown>) => {
  const disputeQuery = new QueryBuilder(
    Dispute.find()
      .populate("customer", "name email")
      .populate("vendor", "name email")
      .populate("order")
      .populate("resolvedBy", "name email"),
    query
  )
    .search(["reason", "details", "status", "decision", "notes"])
    .filter()
    .sort()
    .paginate()
    .fields();

  const meta = await disputeQuery.countTotal();
  const data = await disputeQuery.modelQuery;

  return { meta, data };
};

const allDisputesByUserFromDB = async (user: JwtPayload, query: Record<string, unknown>) => {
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
    Dispute.find(userFilter)
      .populate("customer", "name email")
      .populate("vendor", "name email")
      .populate("order")
      .populate("resolvedBy", "name email"),
    query
  )
    .search(["reason", "details", "status", "decision", "notes"])
    .filter()
    .sort()
    .paginate()
    .fields();

  const meta = await disputeQuery.countTotal();
  const data = await disputeQuery.modelQuery;

  return { meta, data };
};

const updateDisputeIntoDB = async (
  user: JwtPayload,
  id: string,
  payload: TUpdateDispute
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

  const update: {
    $set: { status: TUpdateDispute["status"]; resolvedBy?: Types.ObjectId };
    $unset?: { resolvedBy: 1 };
  } = {
    $set: { status: payload.status },
  };

  if (
    payload.status === DISPUTE_STATUS.RESOLVED ||
    payload.status === DISPUTE_STATUS.REJECTED
  ) {
    update.$set.resolvedBy = isUser._id;
  } else {
    update.$unset = { resolvedBy: 1 };
  }

  const updatedDispute = await Dispute.findByIdAndUpdate(id, update, {
    new: true,
    runValidators: true,
  })
    .populate("customer", "name email")
    .populate("vendor", "name email")
    .populate("order")
    .populate("resolvedBy", "name email");

  if (!updatedDispute) {
    throw new AppError(httpStatus.NOT_FOUND, "Dispute not found");
  }

  return updatedDispute;
};

export const DisputeServices = {
  createDisputeIntoDB,
  allDisputesFromDB,
  allDisputesByUserFromDB,
  updateDisputeIntoDB,
};