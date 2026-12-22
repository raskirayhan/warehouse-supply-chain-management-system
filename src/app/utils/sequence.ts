import crypto from "node:crypto";

/**
 * Generates a human readable document number like PO-20261221-A1B2C3.
 * Uniqueness is reinforced by database unique constraints.
 */
export const generateDocNumber = (prefix: string) => {
	const now = new Date();
	const year = now.getUTCFullYear();
	const month = String(now.getUTCMonth() + 1).padStart(2, "0");
	const day = String(now.getUTCDate()).padStart(2, "0");
	const random = crypto.randomBytes(3).toString("hex").toUpperCase();

	return `${prefix}-${year}${month}${day}-${random}`;
};
