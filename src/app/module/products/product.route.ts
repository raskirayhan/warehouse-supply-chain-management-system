import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { productController } from "./product.controller.js";
import { productValidation } from "./product.validation.js";

const router = Router();

router.get(
	"/",
	auth(
		UserRole.ADMIN,
		UserRole.PURCHASE_MANAGER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
		UserRole.SALES_OFFICER,
		UserRole.CUSTOMER,
	),
	validateRequest(productValidation.listProductsSchema),
	productController.listProducts,
);

router.post(
	"/",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(productValidation.createProductSchema),
	productController.createProduct,
);

router.get(
	"/barcode/:code",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(productValidation.barcodeParamSchema),
	productController.barcodeLookup,
);

router.get(
	"/:id",
	auth(
		UserRole.ADMIN,
		UserRole.PURCHASE_MANAGER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
		UserRole.SALES_OFFICER,
		UserRole.CUSTOMER,
	),
	validateRequest(productValidation.productIdSchema),
	productController.getProduct,
);

router.patch(
	"/:id",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(productValidation.updateProductSchema),
	productController.updateProduct,
);

router.put(
	"/:id/reorder-levels",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(productValidation.setReorderLevelsSchema),
	productController.setReorderLevels,
);

export const ProductRoutes = router;
