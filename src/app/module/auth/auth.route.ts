import { Router } from "express";
import { auth } from "../../middleware/checkAuth.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { authController } from "./auth.controller.js";
import { authValidation } from "./auth.validation.js";

const router = Router();

const loginLimiter = rateLimit({
	windowSeconds: 15 * 60,
	max: 10,
	keyPrefix: "login",
});
const passwordLimiter = rateLimit({
	windowSeconds: 15 * 60,
	max: 10,
	keyPrefix: "password",
});

router.get("/ping", (_req, res) => {
	res.json({ success: true, module: "auth" });
});

router.post(
	"/login",
	loginLimiter,
	validateRequest(authValidation.loginSchema),
	authController.login,
);

router.post(
	"/set-password",
	passwordLimiter,
	validateRequest(authValidation.setPasswordSchema),
	authController.setPassword,
);

router.post("/refresh-token", authController.refreshToken);

router.post("/logout", authController.logout);

router.post(
	"/forgot-password",
	passwordLimiter,
	validateRequest(authValidation.forgotPasswordSchema),
	authController.forgotPassword,
);

router.post(
	"/reset-password",
	passwordLimiter,
	validateRequest(authValidation.resetPasswordSchema),
	authController.resetPassword,
);

router.patch(
	"/change-password",
	auth(),
	validateRequest(authValidation.changePasswordSchema),
	authController.changePassword,
);

router.get("/me", auth(), authController.me);

export const AuthRoutes = router;
