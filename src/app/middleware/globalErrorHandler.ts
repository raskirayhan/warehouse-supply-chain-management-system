import type { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import { ZodError } from "zod";
import config from "../config/index.js";
import { AppError } from "../errors/AppError.js";

interface ErrorSource {
	path: string;
	message: string;
}

const getPrismaCode = (err: unknown): string | undefined => {
	if (typeof err === "object" && err !== null && "code" in err) {
		const code = (err as { code?: unknown }).code;
		return typeof code === "string" ? code : undefined;
	}
	return undefined;
};

export const globalErrorHandler = (
	err: unknown,
	_req: Request,
	res: Response,
	_next: NextFunction,
) => {
	let statusCode: number = httpStatus.INTERNAL_SERVER_ERROR;
	let message = "Internal Server Error";
	let errorSources: ErrorSource[] = [];

	if (err instanceof AppError) {
		statusCode = err.statusCode;
		message = err.message;
		errorSources = [{ path: "", message: err.message }];
	} else if (err instanceof ZodError) {
		statusCode = httpStatus.BAD_REQUEST;
		message = "Validation failed";
		errorSources = err.issues.map((issue) => ({
			path: issue.path.join("."),
			message: issue.message,
		}));
	} else if (err instanceof Error) {
		if (err.name === "MulterError") {
			statusCode = httpStatus.BAD_REQUEST;
			message = err.message || "Invalid file upload";
			errorSources = [{ path: "file", message }];
		} else if (err.name === "JsonWebTokenError") {
			statusCode = httpStatus.UNAUTHORIZED;
			message = "Invalid authentication token";
			errorSources = [{ path: "authorization", message }];
		} else if (err.name === "TokenExpiredError") {
			statusCode = httpStatus.UNAUTHORIZED;
			message = "Authentication token has expired";
			errorSources = [{ path: "authorization", message }];
		} else {
			const prismaCode = getPrismaCode(err);
			if (prismaCode === "P2002") {
				statusCode = httpStatus.CONFLICT;
				message = "A record with this unique value already exists";
				errorSources = [{ path: "database", message }];
			} else if (prismaCode === "P2025") {
				statusCode = httpStatus.NOT_FOUND;
				message = "Requested record was not found";
				errorSources = [{ path: "database", message }];
			} else if (prismaCode === "P2003") {
				statusCode = httpStatus.BAD_REQUEST;
				message = "Invalid relation reference";
				errorSources = [{ path: "database", message }];
			} else {
				if (config.env === "production") {
					message = "Internal Server Error";
					errorSources = [{ path: "", message }];
				} else {
					message = err.message || message;
					errorSources = [{ path: "", message }];
				}
			}
		}
	} else {
		errorSources = [{ path: "", message }];
	}

	res.status(statusCode).json({
		success: false,
		message,
		errorSources,
		...(config.env === "development" && err instanceof Error
			? { stack: err.stack }
			: {}),
	});
};
