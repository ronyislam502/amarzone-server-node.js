/**
 * Artificial Intelligence Specific Middlewares
 *
 * Handles secure Cloudinary image upload validation (MIME, extension, size caps),
 * multipart JSON parsing, payload sanitization, and request telemetry.
 */

import path from "path";
import { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import multer from "multer";
import { CloudinaryStorage } from "multer-storage-cloudinary";
import AppError from "../../errors/AppError";
import { cloudinaryUpload } from "../../config/cloudinary.config";
import { AI_ERROR_MESSAGES, IMAGE_SEARCH_CONFIG } from "./ai.constant";

const ALLOWED_IMAGE_MIMETYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".avif",
]);

const sanitizeFileBaseName = (originalName: string): string => {
  const withoutExt = originalName.split(".").slice(0, -1).join(".") || "product";
  return withoutExt.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "product";
};

const aiImageStorage = new CloudinaryStorage({
  cloudinary: cloudinaryUpload,
  params: {
    public_id: (_req, file) =>
      `${Math.random().toString(36).substring(2)}-${Date.now()}-${
        file.fieldname
      }-${sanitizeFileBaseName(file.originalname || "image")}`,
  },
});

const aiImageUpload = multer({
  storage: aiImageStorage,
  limits: {
    fileSize: IMAGE_SEARCH_CONFIG.MAX_IMAGE_BYTES, // 10MB max per image
  },
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || "").toLowerCase();
    const ext = path.extname(file.originalname || "").toLowerCase();
    const isMimeValid = ALLOWED_IMAGE_MIMETYPES.has(mime);
    const isExtValid = !ext || ALLOWED_IMAGE_EXTENSIONS.has(ext);

    if (isMimeValid && isExtValid) {
      cb(null, true);
      return;
    }

    cb(
      new AppError(
        httpStatus.BAD_REQUEST,
        "Unsupported or invalid image file. Allowed formats: JPEG, PNG, WEBP, GIF, AVIF."
      )
    );
  },
});

/**
 * Middleware to sanitize incoming string payloads and remove control characters.
 */
export const sanitizeAiInput = (
  req: Request,
  _res: Response,
  next: NextFunction
): void => {
  if (req.body && typeof req.body === "object") {
    const sanitizeValue = (value: any): any => {
      if (typeof value === "string") {
        return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "").trim();
      }
      if (Array.isArray(value)) {
        return value.map(sanitizeValue);
      }
      if (value !== null && typeof value === "object") {
        const sanitizedObj: Record<string, any> = {};
        for (const [k, v] of Object.entries(value)) {
          sanitizedObj[k] = sanitizeValue(v);
        }
        return sanitizedObj;
      }
      return value;
    };

    req.body = sanitizeValue(req.body);
  }
  next();
};

/**
 * Middleware for AI request telemetry and latency tracking without leaking credentials.
 */
export const trackAiTelemetry = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const start = Date.now();
  (req as any).aiStartTime = start;

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (process.env.NODE_ENV !== "production") {
      console.log(
        `[AI Telemetry] ${req.method} ${req.originalUrl || req.baseUrl} - ${duration}ms (Status: ${res.statusCode})`
      );
    }
  });

  next();
};

/**
 * Extract uploaded Cloudinary image URLs/paths from Multer (supports req.file or req.files).
 */
export const extractUploadedImagePaths = (req: Request): string[] => {
  const paths: string[] = [];
  if (req.file?.path) {
    paths.push(req.file.path);
  }
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  if (files && typeof files === "object") {
    for (const field of ["images", "image", "file"]) {
      const list = files[field];
      if (Array.isArray(list)) {
        for (const f of list) {
          if (f?.path && !paths.includes(f.path)) {
            paths.push(f.path);
          }
        }
      }
    }
  }
  return paths;
};

/**
 * Middleware to handle multipart form data, parse stringified JSON in req.body.data,
 * normalize empty optional fields, and attach uploaded Cloudinary URLs.
 */
export const parseAiMultipart = (
  req: Request,
  _res: Response,
  next: NextFunction
): void => {
  if (req.body?.data && typeof req.body.data === "string") {
    const rawData = req.body.data.trim();
    if (rawData) {
      try {
        const parsed = JSON.parse(rawData);
        if (parsed && typeof parsed === "object") {
          req.body = { ...parsed, ...req.body };
        }
        delete req.body.data;
      } catch {
        next(
          new AppError(
            httpStatus.BAD_REQUEST,
            "Invalid JSON payload provided in multipart 'data' field."
          )
        );
        return;
      }
    } else {
      delete req.body.data;
    }
  }

  for (const optionalKey of [
    "title",
    "brand",
    "category",
    "tone",
    "targetAudience",
    "imageUrl",
    "image",
  ]) {
    if (typeof req.body?.[optionalKey] === "string") {
      const val = req.body[optionalKey].trim();
      if (!val || val === "undefined" || val === "null") {
        delete req.body[optionalKey];
      }
    }
  }

  if (typeof req.body?.bypassCache === "string") {
    req.body.bypassCache = req.body.bypassCache.trim().toLowerCase() === "true";
  }

  if (typeof req.body?.features === "string") {
    const trimmed = req.body.features.trim();
    if (!trimmed) {
      delete req.body.features;
    } else if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        req.body.features = JSON.parse(trimmed);
      } catch {
        // retain plain string description
      }
    }
  }

  if (typeof req.body?.keywords === "string") {
    const trimmed = req.body.keywords.trim();
    if (!trimmed) {
      delete req.body.keywords;
    } else if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        req.body.keywords = JSON.parse(trimmed);
      } catch {
        // fallback
      }
    } else if (trimmed.includes(",")) {
      req.body.keywords = trimmed
        .split(",")
        .map((k: string) => k.trim())
        .filter(Boolean);
    } else {
      req.body.keywords = [trimmed];
    }
  }

  if (typeof req.body?.specifications === "string") {
    const trimmed = req.body.specifications.trim();
    if (!trimmed) {
      delete req.body.specifications;
    } else if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        req.body.specifications = JSON.parse(trimmed);
      } catch {
        // ignore invalid JSON object string
      }
    }
  }

  const uploadedPaths = extractUploadedImagePaths(req);
  if (uploadedPaths.length > 0) {
    if (!req.body.imageUrl) {
      req.body.imageUrl = uploadedPaths[0];
    }
    const existingUrls = Array.isArray(req.body.imageUrls)
      ? req.body.imageUrls
      : [];
    req.body.imageUrls = Array.from(
      new Set([...uploadedPaths, ...existingUrls])
    ).slice(0, 4);
  }

  if (
    !req.body.imageUrl &&
    typeof req.body.image === "string" &&
    req.body.image.trim() !== ""
  ) {
    req.body.imageUrl = req.body.image.trim();
  }

  next();
};

export const handleAiImageUpload = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const uploader = aiImageUpload.fields([
    { name: "images", maxCount: 4 },
    { name: "image", maxCount: 4 },
    { name: "file", maxCount: 4 },
  ]);

  uploader(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof AppError) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      const message =
        err.code === "LIMIT_FILE_SIZE"
          ? AI_ERROR_MESSAGES.IMAGE_TOO_LARGE
          : err.code === "LIMIT_UNEXPECTED_FILE"
          ? "Unexpected upload field or too many images (max 4 per field: images, image, or file)."
          : `Image upload failed: ${err.message}`;
      next(new AppError(httpStatus.BAD_REQUEST, message));
      return;
    }
    const errMessage = err instanceof Error ? err.message : undefined;
    next(
      new AppError(
        httpStatus.BAD_REQUEST,
        errMessage || "Failed to process uploaded image."
      )
    );
  });
};

export const AiMiddlewares = {
  sanitizeAiInput,
  trackAiTelemetry,
  parseAiMultipart,
  extractUploadedImagePaths,
  handleAiImageUpload,
};
