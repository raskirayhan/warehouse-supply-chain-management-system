import { Router } from "express";
import { auth } from "../../middleware/checkAuth.js";
import { dashboardController } from "./dashboard.controller.js";

const router = Router();

router.get("/", auth(), dashboardController.getDashboard);

export const DashboardRoutes = router;
