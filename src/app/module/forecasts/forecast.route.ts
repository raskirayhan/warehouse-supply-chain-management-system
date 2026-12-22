import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { forecastController } from "./forecast.controller.js";
import { forecastValidation } from "./forecast.validation.js";

const router = Router();

router.get(
	"/",
	auth(UserRole.ADMIN, UserRole.PURCHASE_MANAGER),
	validateRequest(forecastValidation.listForecastsSchema),
	forecastController.listForecasts,
);

export const ForecastRoutes = router;
