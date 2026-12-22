import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { upload } from "../../lib/multer.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { shipmentController } from "./shipment.controller.js";
import { shipmentValidation } from "./shipment.validation.js";

const router = Router();

router.get(
	"/",
	auth(
		UserRole.ADMIN,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.SALES_OFFICER,
		UserRole.DRIVER,
		UserRole.CUSTOMER,
	),
	validateRequest(shipmentValidation.listShipmentsSchema),
	shipmentController.listShipments,
);

router.get(
	"/:id",
	auth(
		UserRole.ADMIN,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.SALES_OFFICER,
		UserRole.DRIVER,
		UserRole.CUSTOMER,
	),
	validateRequest(shipmentValidation.shipmentIdSchema),
	shipmentController.getShipment,
);

router.patch(
	"/:id/status",
	auth(UserRole.DRIVER),
	validateRequest(shipmentValidation.updateStatusSchema),
	shipmentController.updateShipmentStatus,
);

router.post(
	"/:id/proof",
	auth(UserRole.DRIVER),
	upload.single("proof"),
	validateRequest(shipmentValidation.proofSchema),
	shipmentController.uploadProof,
);

router.patch(
	"/:id/reschedule",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(shipmentValidation.rescheduleSchema),
	shipmentController.rescheduleShipment,
);

router.post(
	"/:id/return",
	auth(UserRole.WAREHOUSE_MANAGER),
	validateRequest(shipmentValidation.returnSchema),
	shipmentController.returnShipment,
);

export const ShipmentRoutes = router;
