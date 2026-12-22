import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { paymentController } from "../payments/payment.controller.js";
import { paymentValidation } from "../payments/payment.validation.js";
import { invoiceController } from "./invoice.controller.js";
import { invoiceValidation } from "./invoice.validation.js";

const router = Router();

router.get(
	"/",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(invoiceValidation.listInvoicesSchema),
	invoiceController.listInvoices,
);

router.get(
	"/:id",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(invoiceValidation.invoiceIdSchema),
	invoiceController.getInvoice,
);

router.get(
	"/:id/pdf",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(invoiceValidation.invoiceIdSchema),
	invoiceController.downloadInvoicePdf,
);

router.get(
	"/:id/payments",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(paymentValidation.invoicePaymentsSchema),
	paymentController.listInvoicePayments,
);

router.post(
	"/:id/payments",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(paymentValidation.createPaymentSchema),
	paymentController.createInvoicePayment,
);

router.post(
	"/:id/payments/:paymentId/refund",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER),
	validateRequest(paymentValidation.refundInvoicePaymentSchema),
	paymentController.refundInvoicePayment,
);

export const InvoiceRoutes = router;
