import type { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import { AppError } from "../errors/AppError.js";
import { redisClient } from "../lib/redis.js";
import { catchAsync } from "../utils/catchAsync.js";

type RateLimitOptions = {
	windowSeconds: number;
	max: number;
	keyPrefix: string;
};

/**
 * Redis-backed fixed window rate limiter for sensitive endpoints such as
 * login and password reset.
 */
export const rateLimit = (options: RateLimitOptions) => {
	return catchAsync(
		async (req: Request, _res: Response, next: NextFunction) => {
			const ip = req.ip || req.socket.remoteAddress || "unknown";
			const key = `ratelimit:${options.keyPrefix}:${ip}`;

			const count = await redisClient.incr(key);
			if (count === 1) {
				await redisClient.expire(key, options.windowSeconds);
			}

			if (count > options.max) {
				throw new AppError(
					httpStatus.TOO_MANY_REQUESTS,
					"Too many requests. Please try again later.",
				);
			}

			next();
		},
	);
};
