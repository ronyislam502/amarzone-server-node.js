import { z } from "zod";
import { DECISION_TYPE, DISPUTE_STATUS } from "./dispute.interface";

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

const createDisputeZodSchema = z.object({
  body: z.object({
    order: z.string().regex(objectIdRegex, "Invalid order ID format"),
    reason: z
      .string({ required_error: "Reason is required" })
      .min(5, "Reason must be at least 5 characters"),
    details: z
      .string({ required_error: "Details are required" })
      .min(10, "Details must be at least 10 characters"),
    evidenceUrls: z.array(z.string().url("Invalid evidence URL format")).optional(),
  }),
});

const updateDisputeZodSchema = z.object({
  body: z
    .object({
      status: z
        .enum([
          ...(Object.keys(DISPUTE_STATUS) as [string, ...string[]]),
          DECISION_TYPE.REFUNDED,
        ])
        .optional(),
      decision: z
        .enum(Object.keys(DECISION_TYPE) as [string, ...string[]])
        .optional(),
      notes: z.string().min(5, "Notes must be at least 5 characters").optional(),
    })
    .refine((data) => Boolean(data.status || data.decision), {
      message: "Status or decision is required",
    }),
});

const createDisputeDecisionZodSchema = z.object({
  body: z.object({
    dispute: z.string().regex(objectIdRegex, "Invalid dispute ID format"),
    decision: z.enum(Object.keys(DECISION_TYPE) as [string, ...string[]], {
      required_error: "Decision is required",
    }),
    notes: z
      .string({ required_error: "Notes are required" })
      .min(5, "Notes must be at least 5 characters"),
  }),
});

export const DisputeValidations = {
  createDisputeZodSchema,
  updateDisputeZodSchema,
  createDisputeDecisionZodSchema,
};
