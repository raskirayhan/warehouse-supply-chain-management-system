import "dotenv/config";
import bcrypt from "bcryptjs";
import config from "../app/config/index.js";
import { prisma } from "../app/lib/prisma.js";
import { UserRole, UserStatus } from "../generated/prisma/enums.js";

const seedAdmin = async () => {
	const name = process.env.ADMIN_NAME?.trim() || "System Admin";
	const email = (
		process.env.ADMIN_EMAIL?.trim() || "admin@stockflow.local"
	).toLowerCase();
	const password = process.env.ADMIN_PASSWORD;

	const existingAdmin = await prisma.user.findFirst({
		where: { role: UserRole.ADMIN },
	});

	if (existingAdmin) {
		console.log(
			`Admin already exists (${existingAdmin.email}); skipping seed.`,
		);
		return;
	}

	const existingEmail = await prisma.user.findUnique({ where: { email } });

	if (existingEmail) {
		console.log(`A user with email ${email} already exists; skipping seed.`);
		return;
	}

	if (!password) {
		throw new Error(
			process.env.NODE_ENV === "production"
				? "ADMIN_PASSWORD must be set when NODE_ENV=production"
				: "ADMIN_PASSWORD must be set to seed the first admin",
		);
	}

	const passwordHash = await bcrypt.hash(password, config.bcrypt_salt_rounds);

	const admin = await prisma.user.create({
		data: {
			name,
			email,
			passwordHash,
			role: UserRole.ADMIN,
			status: UserStatus.ACTIVE,
		},
		select: { id: true, name: true, email: true, role: true },
	});

	console.log(
		`Seeded first admin: ${admin.name} <${admin.email}> (${admin.role})`,
	);
};

seedAdmin()
	.catch((error) => {
		console.error("Failed to seed admin:", error);
		process.exitCode = 1;
	})
	.finally(async () => {
		await prisma.$disconnect();
	});
