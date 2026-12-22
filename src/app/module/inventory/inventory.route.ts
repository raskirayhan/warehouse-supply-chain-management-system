import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { inventoryController } from "./inventory.controller.js";
import { inventoryValidation } from "./inventory.validation.js";

const router = Router();

router.get(
	"/",
	auth(
		UserRole.ADMIN,
		UserRole.PURCHASE_MANAGER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
		UserRole.SALES_OFFICER,
	),
	validateRequest(inventoryValidation.listInventorySchema),
	inventoryController.listInventory,
);

router.get(
	"/movements",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(inventoryValidation.listMovementsSchema),
	inventoryController.listMovements,
);

router.post(
	"/adjustments",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(inventoryValidation.adjustmentSchema),
	inventoryController.adjustStock,
);

export const InventoryRoutes = router;
