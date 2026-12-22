import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { transferController } from "./transfer.controller.js";
import { transferValidation } from "./transfer.validation.js";

const router = Router();

router.post(
	"/",
	auth(UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(transferValidation.createTransferSchema),
	transferController.createTransfer,
);

router.get(
	"/",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(transferValidation.listTransfersSchema),
	transferController.listTransfers,
);

router.get(
	"/:id",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(transferValidation.transferIdSchema),
	transferController.getTransfer,
);

router.patch(
	"/:id/approve",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(transferValidation.transferTransitionSchema),
	transferController.approveTransfer,
);

router.patch(
	"/:id/reject",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(transferValidation.transferReasonSchema),
	transferController.rejectTransfer,
);

router.patch(
	"/:id/cancel",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(transferValidation.transferReasonSchema),
	transferController.cancelTransfer,
);

router.patch(
	"/:id/dispatch",
	auth(UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(transferValidation.transferTransitionSchema),
	transferController.dispatchTransfer,
);

router.patch(
	"/:id/receive",
	auth(UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(transferValidation.receiveTransferSchema),
	transferController.receiveTransfer,
);

export const TransferRoutes = router;
