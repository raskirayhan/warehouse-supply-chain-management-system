import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { grnController } from "./grn.controller.js";
import { grnValidation } from "./grn.validation.js";

const router = Router();

router.post(
	"/",
	auth(UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(grnValidation.createGrnSchema),
	grnController.createGrn,
);

router.get(
	"/",
	auth(
		UserRole.ADMIN,
		UserRole.PURCHASE_MANAGER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
	),
	validateRequest(grnValidation.listGrnsSchema),
	grnController.listGrns,
);

router.get(
	"/:id",
	auth(
		UserRole.ADMIN,
		UserRole.PURCHASE_MANAGER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
	),
	validateRequest(grnValidation.grnIdSchema),
	grnController.getGrn,
);

router.patch(
	"/:id/review",
	auth(UserRole.WAREHOUSE_MANAGER),
	validateRequest(grnValidation.reviewGrnSchema),
	grnController.reviewGrn,
);

router.post(
	"/:id/putaway",
	auth(UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(grnValidation.putawaySchema),
	grnController.putawayGrn,
);

export const GrnRoutes = router;
