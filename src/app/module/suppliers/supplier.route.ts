import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { supplierController } from "./supplier.controller.js";
import { supplierValidation } from "./supplier.validation.js";

const router = Router();

router.post(
	"/",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(supplierValidation.createSupplierSchema),
	supplierController.createSupplier,
);

router.get(
	"/",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(supplierValidation.listSuppliersSchema),
	supplierController.listSuppliers,
);

router.get(
	"/:id",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(supplierValidation.supplierIdSchema),
	supplierController.getSupplier,
);

router.patch(
	"/:id",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(supplierValidation.updateSupplierSchema),
	supplierController.updateSupplier,
);

router.put(
	"/:id/products",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(supplierValidation.setSupplierProductsSchema),
	supplierController.setSupplierProducts,
);

export const SupplierRoutes = router;
