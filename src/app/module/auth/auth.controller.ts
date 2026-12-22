import type { Request, Response } from "express";
import httpStatus from "http-status";
import { AppError } from "../../errors/AppError.js";
import { requireUser } from "../../middleware/checkAuth.js";
import { clearAuthCookies, setAuthCookies } from "../../utils/authCookies.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { authService } from "./auth.service.js";

const getCookieToken = (req: Request, name: string) =>
	(req.cookies as Record<string, string> | undefined)?.[name];

const login = catchAsync(async (req: Request, res: Response) => {
	const result = await authService.login(req.body);

	setAuthCookies(res, result.accessToken, result.refreshToken);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Logged in successfully",
		data: {
			user: result.user,
			accessToken: result.accessToken,
		},
	});
});

const setPassword = catchAsync(async (req: Request, res: Response) => {
	const queryToken = (req.query as { token?: string } | undefined)?.token;
	const token = (req.body.token as string | undefined) ?? queryToken;

	if (!token) {
		throw new AppError(httpStatus.BAD_REQUEST, "Invitation token is required");
	}

	const result = await authService.setPassword(token, req.body.password);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Password set successfully. You can now log in.",
		data: result,
	});
});

const refreshToken = catchAsync(async (req: Request, res: Response) => {
	const cookieToken = getCookieToken(req, "refreshToken");
	const bodyToken = (req.body as { refreshToken?: string } | undefined)
		?.refreshToken;
	const token = cookieToken ?? bodyToken;

	const result = await authService.refreshToken(token);

	setAuthCookies(res, result.accessToken, result.refreshToken);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Token refreshed successfully",
		data: {
			user: result.user,
			accessToken: result.accessToken,
		},
	});
});

const logout = catchAsync(async (req: Request, res: Response) => {
	const cookieToken = getCookieToken(req, "refreshToken");
	const bodyToken = (req.body as { refreshToken?: string } | undefined)
		?.refreshToken;
	const token = cookieToken ?? bodyToken;

	await authService.logout(token);
	clearAuthCookies(res);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Logged out successfully",
		data: { loggedOut: true },
	});
});

const forgotPassword = catchAsync(async (req: Request, res: Response) => {
	const result = await authService.forgotPassword(req.body.email);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message:
			"If an account exists with that email, a password reset code has been sent",
		data: result,
	});
});

const resetPassword = catchAsync(async (req: Request, res: Response) => {
	const result = await authService.resetPassword(req.body);

	clearAuthCookies(res);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Password reset successfully. Please log in again.",
		data: result,
	});
});

const changePassword = catchAsync(async (req: Request, res: Response) => {
	const user = requireUser(req);
	const result = await authService.changePassword(user.userId, req.body);

	clearAuthCookies(res);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Password changed successfully. Please log in again.",
		data: result,
	});
});

const me = catchAsync(async (req: Request, res: Response) => {
	const user = requireUser(req);
	const result = await authService.me(user.userId);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Current user retrieved successfully",
		data: result,
	});
});

export const authController = {
	login,
	setPassword,
	refreshToken,
	logout,
	forgotPassword,
	resetPassword,
	changePassword,
	me,
};
