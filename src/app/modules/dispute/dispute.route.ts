import { Router } from "express";
import auth from "../../middlewares/auth";
import { validateRequest } from "../../middlewares/validateRequest";
import { USER_ROLE } from "../../interface/common";
import { DisputeControllers } from "./dispute.controller";
import { DisputeValidations } from "./dispute.validation";

const router = Router();

router.get(
  "/",
  auth(USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  DisputeControllers.allDisputes
);

router.get(
  "/my-disputes",
  auth(USER_ROLE.CUSTOMER, USER_ROLE.VENDOR),
  DisputeControllers.allDisputesByUser
);

router.post(
  "/create-dispute",
  auth(USER_ROLE.CUSTOMER),
  validateRequest(DisputeValidations.createDisputeZodSchema),
  DisputeControllers.createDispute
);

router.patch(
  "/update/:id",
  auth(USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  validateRequest(DisputeValidations.updateDisputeZodSchema),
  DisputeControllers.updateDispute
);

export const DisputeRoutes = router;