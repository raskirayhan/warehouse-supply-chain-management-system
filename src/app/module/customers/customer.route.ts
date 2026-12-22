import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { customerController } from "./customer.controller.js";
import { customerValidation } from "./customer.validation.js";

const router = Router();

router.post(
	"/",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER),
	validateRequest(customerValidation.createCustomerSchema),
	customerController.createCustomer,
);

router.get(
	"/",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER),
	validateRequest(customerValidation.listCustomersSchema),
	customerController.listCustomers,
);

router.get(
	"/:id",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER),
	validateRequest(customerValidation.customerIdSchema),
	customerController.getCustomer,
);

router.patch(
	"/:id",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER),
	validateRequest(customerValidation.updateCustomerSchema),
	customerController.updateCustomer,
);

export const CustomerRoutes = router;
