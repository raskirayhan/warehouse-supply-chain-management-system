import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { salesOrderController } from "./salesOrder.controller.js";
import { salesOrderValidation } from "./salesOrder.validation.js";

const router = Router();

router.post(
	"/",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(salesOrderValidation.createSalesOrderSchema),
	salesOrderController.createSalesOrder,
);

router.get(
	"/",
	auth(
		UserRole.ADMIN,
		UserRole.SALES_OFFICER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
		UserRole.CUSTOMER,
	),
	validateRequest(salesOrderValidation.listSalesOrdersSchema),
	salesOrderController.listSalesOrders,
);

router.get(
	"/:id",
	auth(
		UserRole.ADMIN,
		UserRole.SALES_OFFICER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
		UserRole.CUSTOMER,
	),
	validateRequest(salesOrderValidation.salesOrderIdSchema),
	salesOrderController.getSalesOrder,
);

router.patch(
	"/:id",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER),
	validateRequest(salesOrderValidation.updateSalesOrderSchema),
	salesOrderController.updateSalesOrder,
);

router.patch(
	"/:id/confirm",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER),
	validateRequest(salesOrderValidation.orderTransitionSchema),
	salesOrderController.confirmSalesOrder,
);

router.patch(
	"/:id/cancel",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(salesOrderValidation.cancelSalesOrderSchema),
	salesOrderController.cancelSalesOrder,
);

router.get(
	"/:id/picking-list",
	auth(UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(salesOrderValidation.salesOrderIdSchema),
	salesOrderController.getPickingList,
);

router.post(
	"/:id/pick-scan",
	auth(UserRole.WAREHOUSE_STAFF),
	validateRequest(salesOrderValidation.pickScanSchema),
	salesOrderController.pickScan,
);

router.patch(
	"/:id/pack",
	auth(UserRole.WAREHOUSE_STAFF),
	validateRequest(salesOrderValidation.orderTransitionSchema),
	salesOrderController.packSalesOrder,
);

router.post(
	"/:id/dispatch",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(salesOrderValidation.dispatchSalesOrderSchema),
	salesOrderController.dispatchSalesOrder,
);

export const SalesOrderRoutes = router;
