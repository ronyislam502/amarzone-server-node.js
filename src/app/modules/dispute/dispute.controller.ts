import httpStatus from "http-status";
import catchAsync from "../../utilities/catchAsync";
import sendResponse from "../../utilities/sendResponse";
import { DisputeServices } from "./dispute.service";

const createDispute = catchAsync(async (req, res) => {
  const result = await DisputeServices.createDisputeIntoDB(req.user, req.body);

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Dispute created successfully",
    data: result,
  });
});

const allDisputes = catchAsync(async (req, res) => {
  const result = await DisputeServices.allDisputesFromDB(req.query);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Disputes retrieved successfully",
    meta: result.meta,
    data: result.data,
  });
});

const allDisputesByUser = catchAsync(async (req, res) => {
  const result = await DisputeServices.allDisputesByUserFromDB(
    req.user,
    req.query
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Your disputes retrieved successfully",
    meta: result.meta,
    data: result.data,
  });
});

const updateDispute = catchAsync(async (req, res) => {
  const result = await DisputeServices.updateDisputeIntoDB(
    req.user,
    req.params.id,
    req.body
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Dispute updated successfully",
    data: result,
  });
});

export const DisputeControllers = {
  createDispute,
  allDisputes,
  allDisputesByUser,
  updateDispute,
};