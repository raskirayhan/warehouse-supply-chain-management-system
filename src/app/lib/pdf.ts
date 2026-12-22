import PDFDocument from "pdfkit";

export type PdfColumn = {
	header: string;
	key: string;
	width: number;
	align?: "left" | "right" | "center";
};

export const formatPdfValue = (value: unknown) => {
	if (value === null || value === undefined) return "";
	if (value instanceof Date) return value.toISOString().slice(0, 10);
	if (typeof value === "object") return JSON.stringify(value);
	return String(value);
};

export const generatePdfBuffer = (
	draw: (doc: PDFKit.PDFDocument) => void,
): Promise<Buffer> =>
	new Promise((resolve, reject) => {
		const doc = new PDFDocument({
			size: "A4",
			margin: 40,
			bufferPages: true,
		});
		const chunks: Buffer[] = [];

		doc.on("data", (chunk: Buffer) => chunks.push(chunk));
		doc.on("end", () => resolve(Buffer.concat(chunks)));
		doc.on("error", reject);

		try {
			draw(doc);
			doc.end();
		} catch (error) {
			reject(error);
		}
	});

export const drawPdfTable = (
	doc: PDFKit.PDFDocument,
	columns: PdfColumn[],
	rows: Array<Record<string, unknown>>,
	options?: { fontSize?: number },
) => {
	const fontSize = options?.fontSize ?? 9;
	const rowHeight = fontSize + 8;
	const startX = doc.page.margins.left;
	const tableWidth = columns.reduce((sum, column) => sum + column.width, 0);
	let y = doc.y;

	const ensureSpace = () => {
		if (y + rowHeight > doc.page.height - doc.page.margins.bottom) {
			doc.addPage();
			y = doc.page.margins.top;
		}
	};

	const drawRow = (values: string[], bold = false) => {
		ensureSpace();
		doc
			.font(bold ? "Helvetica-Bold" : "Helvetica")
			.fontSize(fontSize)
			.fillColor("black");
		let x = startX;
		columns.forEach((column, index) => {
			doc.text(values[index] ?? "", x + 2, y, {
				width: column.width - 4,
				align: column.align ?? "left",
				lineBreak: false,
				ellipsis: true,
			});
			x += column.width;
		});
		y += rowHeight;
	};

	drawRow(
		columns.map((column) => column.header),
		true,
	);
	doc
		.moveTo(startX, y - 2)
		.lineTo(startX + tableWidth, y - 2)
		.strokeColor("#999999")
		.stroke();

	for (const row of rows) {
		drawRow(columns.map((column) => formatPdfValue(row[column.key])));
	}

	doc.y = y + 6;
};
