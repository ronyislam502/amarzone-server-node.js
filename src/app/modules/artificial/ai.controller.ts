
import httpStatus from "http-status";
import catchAsync from "../../utilities/catchAsync";
import sendResponse from "../../utilities/sendResponse";
import { AiServices } from "./ai.service";
import { TProductContentInput } from "./ai.interface";
import { extractUploadedImagePaths } from "./ai.middleware";

const generateProductContent = catchAsync(async (req, res) => {
  const uploadedPaths = extractUploadedImagePaths(req);
  const existingUrls = Array.isArray(req.body?.imageUrls) ? req.body.imageUrls : [];
  const combinedUrls = Array.from(new Set([...uploadedPaths, ...existingUrls])).slice(0, 4);

  const payload: TProductContentInput = {
    ...req.body,
    ...(uploadedPaths[0] && !req.body.imageUrl ? { imageUrl: uploadedPaths[0] } : {}),
    ...(combinedUrls.length > 0 ? { imageUrls: combinedUrls } : {}),
  };

  const result = await AiServices.generateProductContent(payload);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Product content generated successfully",
    data: result,
  });
});

const shoppingAssistant = catchAsync(async (req, res) => {
  const result = await AiServices.chatShoppingAssistant(req.body);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Shopping assistant response generated successfully",
    meta: result.pagination
      ? {
          page: result.pagination.page,
          limit: result.pagination.limit,
          total: result.pagination.total,
          totalPage: result.pagination.totalPages,
        }
      : undefined,
    data: result,
  });
});

const getDashboardInsights = catchAsync(async (req, res) => {
  const result = await AiServices.generateDashboardInsights(req.body);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Dashboard insights generated successfully",
    data: result,
  });
});

const moderateReview = catchAsync(async (req, res) => {
  const result = await AiServices.moderateReview(req.body);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Review moderation analysis completed",
    data: result,
  });
});

const analyzeFraudRisk = catchAsync(async (req, res) => {
  const result = await AiServices.analyzeFraudRisk(req.body);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Fraud risk analysis completed",
    data: result,
  });
});

export const AiControllers = {
  generateProductContent,
  shoppingAssistant,
  getDashboardInsights,
  moderateReview,
  analyzeFraudRisk,
};

export const aiControllers = AiControllers;
