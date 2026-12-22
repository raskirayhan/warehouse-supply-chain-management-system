import ExcelJS from "exceljs";

export type ExcelColumn = {
	header: string;
	key: string;
	width?: number;
};

export const generateExcelBuffer = async (
	sheetName: string,
	columns: ExcelColumn[],
	rows: Array<Record<string, unknown>>,
): Promise<Buffer> => {
	const workbook = new ExcelJS.Workbook();
	const sheet = workbook.addWorksheet(sheetName);

	sheet.columns = columns.map((column) => ({
		header: column.header,
		key: column.key,
		width: column.width ?? 20,
	}));

	for (const row of rows) {
		const normalized: Record<string, unknown> = {};
		for (const column of columns) {
			const value = row[column.key];
			normalized[column.key] =
				value === null || value === undefined
					? ""
					: value instanceof Date
						? value.toISOString().slice(0, 10)
						: typeof value === "object"
							? JSON.stringify(value)
							: value;
		}
		sheet.addRow(normalized);
	}

	const headerRow = sheet.getRow(1);
	headerRow.font = { bold: true };
	headerRow.alignment = { vertical: "middle" };

	const buffer = await workbook.xlsx.writeBuffer();
	return Buffer.from(buffer as ArrayBuffer);
};
