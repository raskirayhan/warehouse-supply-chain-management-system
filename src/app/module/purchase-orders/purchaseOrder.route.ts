import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { purchaseOrderController } from "./purchaseOrder.controller.js";
import { purchaseOrderValidation } from "./purchaseOrder.validation.js";

const router = Router();

router.get(
	"/",
	auth(
		UserRole.ADMIN,
		UserRole.PURCHASE_MANAGER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
		UserRole.SUPPLIER,
	),
	validateRequest(purchaseOrderValidation.listPurchaseOrdersSchema),
	purchaseOrderController.listPurchaseOrders,
);

router.post(
	"/",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(purchaseOrderValidation.createPurchaseOrderSchema),
	purchaseOrderController.createPurchaseOrder,
);

router.get(
	"/:id",
	auth(
		UserRole.ADMIN,
		UserRole.PURCHASE_MANAGER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
		UserRole.SUPPLIER,
	),
	validateRequest(purchaseOrderValidation.purchaseOrderIdSchema),
	purchaseOrderController.getPurchaseOrder,
);

router.patch(
	"/:id",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(purchaseOrderValidation.updatePurchaseOrderSchema),
	purchaseOrderController.updatePurchaseOrder,
);

router.patch(
	"/:id/approve",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(purchaseOrderValidation.transitionWithVersionSchema),
	purchaseOrderController.approvePurchaseOrder,
);

router.patch(
	"/:id/reject",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(purchaseOrderValidation.rejectPurchaseOrderSchema),
	purchaseOrderController.rejectPurchaseOrder,
);

router.post(
	"/:id/send",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(purchaseOrderValidation.purchaseOrderIdSchema),
	purchaseOrderController.sendPurchaseOrder,
);

router.patch(
	"/:id/confirm-date",
	auth(UserRole.SUPPLIER),
	validateRequest(purchaseOrderValidation.confirmDateSchema),
	purchaseOrderController.confirmDeliveryDate,
);

router.patch(
	"/:id/cancel",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(purchaseOrderValidation.cancelPurchaseOrderSchema),
	purchaseOrderController.cancelPurchaseOrder,
);

router.patch(
	"/:id/close",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(purchaseOrderValidation.closePurchaseOrderSchema),
	purchaseOrderController.closePurchaseOrder,
);

router.post(
	"/:id/rating",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(purchaseOrderValidation.rateSupplierSchema),
	purchaseOrderController.rateSupplier,
);

export const PurchaseOrderRoutes = router;
