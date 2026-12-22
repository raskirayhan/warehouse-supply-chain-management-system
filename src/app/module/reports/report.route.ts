import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { reportController } from "./report.controller.js";
import { reportValidation } from "./report.validation.js";

const router = Router();

router.get(
	"/stock",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(reportValidation.stockQuerySchema),
	reportController.stock,
);

router.get(
	"/movements",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(reportValidation.movementsQuerySchema),
	reportController.movements,
);

router.get(
	"/dead-stock",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(reportValidation.deadStockQuerySchema),
	reportController.deadStock,
);

router.get(
	"/expiry",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(reportValidation.expiryQuerySchema),
	reportController.expiry,
);

router.get(
	"/purchases",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(reportValidation.purchasesQuerySchema),
	reportController.purchases,
);

router.get(
	"/suppliers",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(reportValidation.suppliersQuerySchema),
	reportController.suppliers,
);

router.get(
	"/sales",
	auth(UserRole.ADMIN),
	validateRequest(reportValidation.salesQuerySchema),
	reportController.sales,
);

router.get(
	"/:type/export",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER, UserRole.PURCHASE_MANAGER),
	validateRequest(reportValidation.exportSchema),
	reportController.exportReport,
);

export const ReportRoutes = router;
