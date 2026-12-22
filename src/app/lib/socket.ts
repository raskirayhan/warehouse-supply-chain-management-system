import type { Server as HttpServer } from "node:http";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { Server, type Socket } from "socket.io";
import { UserRole, UserStatus } from "../../generated/prisma/enums.js";
import config from "../config/index.js";
import { AppError } from "../errors/AppError.js";
import { prisma } from "./prisma.js";

type SocketUser = {
	userId: string;
	role: UserRole;
};

let io: Server | null = null;

const parseCookieToken = (cookieHeader?: string) => {
	if (!cookieHeader) return undefined;
	for (const part of cookieHeader.split(";")) {
		const index = part.indexOf("=");
		if (index === -1) continue;
		const key = part.slice(0, index).trim();
		if (key === "accessToken") {
			return decodeURIComponent(part.slice(index + 1).trim());
		}
	}
	return undefined;
};

const getUserFromSocket = async (socket: Socket): Promise<SocketUser> => {
	const authToken = socket.handshake.auth?.token as string | undefined;
	const token = authToken || parseCookieToken(socket.handshake.headers.cookie);

	if (!token) {
		throw new AppError(401, "Authentication required");
	}

	let decoded: JwtPayload;
	try {
		const verified = jwt.verify(token, config.jwt_access_secret);
		if (typeof verified === "string") throw new Error("invalid token");
		decoded = verified;
	} catch {
		throw new AppError(401, "Invalid or expired authentication token");
	}

	const userId = decoded.userId;
	if (typeof userId !== "string" || !userId) {
		throw new AppError(401, "Invalid authentication token payload");
	}

	const user = await prisma.user.findUnique({
		where: { id: userId },
		include: { customer: { select: { id: true } } },
	});

	if (!user || user.status !== UserStatus.ACTIVE) {
		throw new AppError(401, "User is not active");
	}

	return { userId: user.id, role: user.role };
};

const canJoinWarehouseRoom = async (user: SocketUser, warehouseId: string) => {
	if (
		user.role === UserRole.SUPPLIER ||
		user.role === UserRole.CUSTOMER ||
		user.role === UserRole.DRIVER
	) {
		return false;
	}

	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		const assignment = await prisma.userWarehouse.findUnique({
			where: {
				userId_warehouseId: {
					userId: user.userId,
					warehouseId,
				},
			},
		});
		return Boolean(assignment);
	}

	return true;
};

const canJoinOrderRoom = async (user: SocketUser, orderId: string) => {
	const order = await prisma.salesOrder.findUnique({
		where: { id: orderId },
		include: {
			customer: { select: { userId: true } },
			shipment: { select: { driverId: true } },
		},
	});

	if (!order) return false;

	if (user.role === UserRole.ADMIN || user.role === UserRole.SALES_OFFICER) {
		return true;
	}

	if (user.role === UserRole.CUSTOMER) {
		return order.customer.userId === user.userId;
	}

	if (user.role === UserRole.DRIVER) {
		return order.shipment?.driverId === user.userId;
	}

	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		const assignment = await prisma.userWarehouse.findUnique({
			where: {
				userId_warehouseId: {
					userId: user.userId,
					warehouseId: order.warehouseId,
				},
			},
		});
		return Boolean(assignment);
	}

	return false;
};

export const initSocket = (server: HttpServer) => {
	io = new Server(server, {
		cors: {
			origin: config.frontend_url || true,
			credentials: true,
		},
	});

	io.use(async (socket, next) => {
		try {
			const user = await getUserFromSocket(socket);
			socket.data.user = user;
			next();
		} catch (error) {
			next(new Error(error instanceof Error ? error.message : "Unauthorized"));
		}
	});

	io.on("connection", (socket) => {
		const user = socket.data.user as SocketUser;
		socket.join(`user:${user.userId}`);

		socket.on(
			"join",
			async (
				payload: { room?: string; id?: string } | undefined,
				ack?: (response: { ok: boolean; error?: string }) => void,
			) => {
				try {
					const type = payload?.room;
					const id = payload?.id;
					if (!type || !id) {
						ack?.({ ok: false, error: "room and id are required" });
						return;
					}

					let allowed = false;
					if (type === "warehouse") {
						allowed = await canJoinWarehouseRoom(user, id);
					} else if (type === "order") {
						allowed = await canJoinOrderRoom(user, id);
					} else if (type === "user") {
						allowed = user.userId === id;
					}

					if (!allowed) {
						ack?.({ ok: false, error: "Forbidden" });
						return;
					}

					await socket.join(`${type}:${id}`);
					ack?.({ ok: true });
				} catch {
					ack?.({ ok: false, error: "Failed to join room" });
				}
			},
		);

		socket.on("leave", async (payload: { room?: string; id?: string }) => {
			if (payload?.room && payload?.id) {
				await socket.leave(`${payload.room}:${payload.id}`);
			}
		});
	});

	return io;
};

export const getIO = () => io;

export const emitToUser = (userId: string, event: string, payload: unknown) => {
	io?.to(`user:${userId}`).emit(event, payload);
};

export const emitToWarehouse = (
	warehouseId: string,
	event: string,
	payload: unknown,
) => {
	io?.to(`warehouse:${warehouseId}`).emit(event, payload);
};

export const emitToOrder = (
	orderId: string,
	event: string,
	payload: unknown,
) => {
	io?.to(`order:${orderId}`).emit(event, payload);
};
