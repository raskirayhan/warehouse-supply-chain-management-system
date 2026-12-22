import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { paymentController } from "./payment.controller.js";
import { paymentValidation } from "./payment.validation.js";

const router = Router();

router.post("/stripe/webhook", paymentController.stripeWebhook);

router.get("/stripe/config", auth(), paymentController.getStripeSettings);

router.get(
	"/",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER),
	validateRequest(paymentValidation.listPaymentsSchema),
	paymentController.listPayments,
);

router.get(
	"/:id",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(paymentValidation.paymentIdSchema),
	paymentController.getPayment,
);

router.post(
	"/:id/refund",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER),
	validateRequest(paymentValidation.refundPaymentSchema),
	paymentController.refundPayment,
);

export const PaymentRoutes = router;
