import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import httpStatus from "http-status";
import jwt from "jsonwebtoken";
import { UserStatus } from "../../../generated/prisma/enums.js";
import config from "../../config/index.js";
import { AppError } from "../../errors/AppError.js";
import { sendEmail } from "../../lib/mailer.js";
import { prisma } from "../../lib/prisma.js";
import { redisClient } from "../../lib/redis.js";
import { parseDurationToSeconds } from "../../utils/duration.js";
import type {
	ChangePasswordInput,
	LoginInput,
	ResetPasswordInput,
} from "./auth.validation.js";

const REFRESH_PREFIX = "refresh:";
const USER_REFRESH_PREFIX = "user:refresh:";
const RESET_PREFIX = "reset:";
const INVITE_PREFIX = "invite:";
const USER_INVITE_PREFIX = "user:invite:";

const REFRESH_TTL_SECONDS = parseDurationToSeconds(
	config.jwt_refresh_expires_in,
	7 * 24 * 60 * 60,
);
const ACCESS_TTL_SECONDS = parseDurationToSeconds(
	config.jwt_access_expires_in,
	15 * 60,
);
const RESET_CODE_TTL_SECONDS = 10 * 60;

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const hashResetCode = (code: string) =>
	crypto.createHash("sha256").update(code).digest("hex");

const userInclude = {
	warehouses: {
		include: {
			warehouse: {
				select: {
					id: true,
					name: true,
					code: true,
					city: true,
					isActive: true,
				},
			},
		},
	},
	supplier: true,
	customer: true,
} as const;

const getSafeUser = async (userId: string) => {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		omit: { passwordHash: true },
		include: userInclude,
	});

	if (!user) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	return user;
};

const createSession = async (userId: string, role: string) => {
	const accessToken = jwt.sign({ userId, role }, config.jwt_access_secret, {
		expiresIn: ACCESS_TTL_SECONDS,
	});

	const refreshToken = crypto.randomBytes(48).toString("hex");

	await redisClient.set(`${REFRESH_PREFIX}${refreshToken}`, userId, {
		EX: REFRESH_TTL_SECONDS,
	});
	await redisClient.sAdd(`${USER_REFRESH_PREFIX}${userId}`, refreshToken);
	await redisClient.expire(
		`${USER_REFRESH_PREFIX}${userId}`,
		REFRESH_TTL_SECONDS,
	);

	return { accessToken, refreshToken };
};

export const revokeUserSessions = async (userId: string) => {
	const tokens = await redisClient.sMembers(`${USER_REFRESH_PREFIX}${userId}`);

	if (tokens.length > 0) {
		await redisClient.del(tokens.map((token) => `${REFRESH_PREFIX}${token}`));
	}

	await redisClient.del(`${USER_REFRESH_PREFIX}${userId}`);
};

const login = async (payload: LoginInput) => {
	const email = normalizeEmail(payload.email);
	const user = await prisma.user.findUnique({ where: { email } });

	if (!user?.passwordHash) {
		throw new AppError(httpStatus.UNAUTHORIZED, "Invalid email or password");
	}

	const passwordMatches = await bcrypt.compare(
		payload.password,
		user.passwordHash,
	);

	if (!passwordMatches) {
		throw new AppError(httpStatus.UNAUTHORIZED, "Invalid email or password");
	}

	if (user.status === UserStatus.BLOCKED) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Your account is blocked. Please contact an administrator.",
		);
	}

	if (user.status !== UserStatus.ACTIVE) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Your account is not active. Please set your password using the invitation link.",
		);
	}

	const tokens = await createSession(user.id, user.role);
	const safeUser = await getSafeUser(user.id);

	return { ...tokens, user: safeUser };
};

const setPassword = async (token: string, password: string) => {
	const userId = await redisClient.get(`${INVITE_PREFIX}${token}`);

	if (!userId) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Invitation link is invalid or has expired",
		);
	}

	const user = await prisma.user.findUnique({ where: { id: userId } });

	if (!user) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Invitation link is invalid or has expired",
		);
	}

	if (user.status === UserStatus.BLOCKED) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Your account is blocked. Please contact an administrator.",
		);
	}

	const passwordHash = await bcrypt.hash(password, config.bcrypt_salt_rounds);

	await prisma.user.update({
		where: { id: user.id },
		data: {
			passwordHash,
			status: UserStatus.ACTIVE,
		},
	});

	await Promise.all([
		redisClient.del(`${INVITE_PREFIX}${token}`),
		redisClient.del(`${USER_INVITE_PREFIX}${user.id}`),
	]);

	return getSafeUser(user.id);
};

const refreshToken = async (token: string | undefined) => {
	if (!token) {
		throw new AppError(httpStatus.UNAUTHORIZED, "Refresh token is missing");
	}

	const userId = await redisClient.getDel(`${REFRESH_PREFIX}${token}`);

	if (!userId) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"Refresh token is invalid or has expired",
		);
	}

	await redisClient.sRem(`${USER_REFRESH_PREFIX}${userId}`, token);

	const user = await prisma.user.findUnique({ where: { id: userId } });

	if (!user) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"Refresh token is invalid or has expired",
		);
	}

	if (user.status !== UserStatus.ACTIVE) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Your account is not active. Please contact an administrator.",
		);
	}

	const tokens = await createSession(user.id, user.role);
	const safeUser = await getSafeUser(user.id);

	return { ...tokens, user: safeUser };
};

const logout = async (token: string | undefined) => {
	if (!token) return { loggedOut: true };

	const userId = await redisClient.get(`${REFRESH_PREFIX}${token}`);
	await redisClient.del(`${REFRESH_PREFIX}${token}`);

	if (userId) {
		await redisClient.sRem(`${USER_REFRESH_PREFIX}${userId}`, token);
	}

	return { loggedOut: true };
};

const forgotPassword = async (emailInput: string) => {
	const email = normalizeEmail(emailInput);
	const user = await prisma.user.findUnique({ where: { email } });

	let code: string | undefined;

	if (user && user.status === UserStatus.ACTIVE && user.passwordHash) {
		code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
		const codeHash = hashResetCode(code);

		await redisClient.set(
			`${RESET_PREFIX}${email}`,
			JSON.stringify({ userId: user.id, codeHash }),
			{ EX: RESET_CODE_TTL_SECONDS },
		);

		await sendEmail({
			to: email,
			subject: "StockFlow password reset code",
			text: `Your StockFlow password reset code is ${code}. It expires in 10 minutes. If you did not request this, you can ignore this email.`,
			html: `<p>Your StockFlow password reset code is <strong>${code}</strong>. It expires in 10 minutes.</p><p>If you did not request this, you can ignore this email.</p>`,
		});
	}

	return {
		emailSent: true,
		...(config.env !== "production" && code ? { resetCode: code } : {}),
	};
};

const safeCompareHash = (left: string, right: string) => {
	const leftBuffer = Buffer.from(left);
	const rightBuffer = Buffer.from(right);

	if (leftBuffer.length !== rightBuffer.length) return false;

	return crypto.timingSafeEqual(leftBuffer, rightBuffer);
};

const resetPassword = async (payload: ResetPasswordInput) => {
	const email = normalizeEmail(payload.email);
	const stored = await redisClient.get(`${RESET_PREFIX}${email}`);

	if (!stored) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Reset code is invalid or has expired",
		);
	}

	let parsed: { userId: string; codeHash: string };

	try {
		parsed = JSON.parse(stored) as { userId: string; codeHash: string };
	} catch {
		await redisClient.del(`${RESET_PREFIX}${email}`);
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Reset code is invalid or has expired",
		);
	}

	const providedHash = hashResetCode(payload.code.trim());

	if (!safeCompareHash(providedHash, parsed.codeHash)) {
		throw new AppError(httpStatus.BAD_REQUEST, "Invalid reset code");
	}

	const user = await prisma.user.findUnique({
		where: { id: parsed.userId },
	});

	if (!user) {
		await redisClient.del(`${RESET_PREFIX}${email}`);
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Reset code is invalid or has expired",
		);
	}

	if (user.status === UserStatus.BLOCKED) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Your account is blocked. Please contact an administrator.",
		);
	}

	const newPassword = payload.newPassword ?? payload.password;

	if (!newPassword) {
		throw new AppError(httpStatus.BAD_REQUEST, "New password is required");
	}

	const passwordHash = await bcrypt.hash(
		newPassword,
		config.bcrypt_salt_rounds,
	);

	await prisma.user.update({
		where: { id: user.id },
		data: {
			passwordHash,
			status: UserStatus.ACTIVE,
		},
	});

	await Promise.all([
		redisClient.del(`${RESET_PREFIX}${email}`),
		revokeUserSessions(user.id),
	]);

	return getSafeUser(user.id);
};

const changePassword = async (userId: string, payload: ChangePasswordInput) => {
	const user = await prisma.user.findUnique({ where: { id: userId } });

	if (!user) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	if (
		!user.passwordHash ||
		!(await bcrypt.compare(payload.currentPassword, user.passwordHash))
	) {
		throw new AppError(httpStatus.BAD_REQUEST, "Current password is incorrect");
	}

	const samePassword = await bcrypt.compare(
		payload.newPassword,
		user.passwordHash,
	);

	if (samePassword) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"New password must be different from the current password",
		);
	}

	const passwordHash = await bcrypt.hash(
		payload.newPassword,
		config.bcrypt_salt_rounds,
	);

	await prisma.user.update({
		where: { id: user.id },
		data: { passwordHash },
	});

	await revokeUserSessions(user.id);

	return { passwordChanged: true };
};

const me = async (userId: string) => getSafeUser(userId);

export const authService = {
	login,
	setPassword,
	refreshToken,
	logout,
	forgotPassword,
	resetPassword,
	changePassword,
	me,
};
