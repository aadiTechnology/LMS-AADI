export type ExportOrder = {
  id: number;
  status: string;
  packageName: string;
  amount: number;
  paymentMethod: string | null;
  razorpayPaymentId: string | null;
  failureReason: string | null;
  accessExpiresAt: string | null;
  paidAt: string | null;
  createdAt: string;
  firstName: string;
  lastName: string;
  email: string;
  mobileNumber: string;
};

export type ExportFormat = "csv" | "xlsx";

const STATUS_LABEL: Record<string, string> = {
  paid: "Paid",
  created: "Not completed",
  failed: "Failed",
  refunded: "Refunded",
  registered: "Registered, not paid",
};

const HEADERS = [
  "Order ID",
  "Date",
  "Buyer name",
  "Email",
  "Mobile",
  "Package",
  "Amount (INR)",
  "Status",
  "Payment method",
  "Razorpay payment ID",
  "Failure reason",
  "Access until",
];

const pad = (n: number) => String(n).padStart(2, "0");
/** "2026-12-21 10:30" in the admin's local time, or "" when empty. */
function fmt(d: string | null): string {
  if (!d) return "";
  const t = new Date(d);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

function toRows(orders: ExportOrder[]): (string | number)[][] {
  return orders.map((o) => [
    o.status === "registered" ? "" : o.id,
    fmt(o.paidAt ?? o.createdAt),
    `${o.firstName} ${o.lastName}`.trim(),
    o.email,
    o.mobileNumber,
    o.packageName,
    o.status === "registered" ? "" : o.amount,
    STATUS_LABEL[o.status] ?? o.status,
    o.paymentMethod ?? "",
    o.razorpayPaymentId ?? "",
    o.failureReason ?? "",
    o.status === "paid" ? (o.accessExpiresAt ? fmt(o.accessExpiresAt) : "Lifetime") : "",
  ]);
}

function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Quote a CSV cell; a leading = + - @ is neutralised so Excel never runs it as a formula. */
function csvCell(v: string | number): string {
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Downloads the given transactions as a CSV or Excel (.xlsx) file. `fileBase` has no extension. */
export async function exportTransactions(orders: ExportOrder[], format: ExportFormat, fileBase: string) {
  const rows = toRows(orders);

  if (format === "csv") {
    // The BOM makes Excel read the file as UTF-8, so names and symbols are not garbled.
    const text = "\uFEFF" + [HEADERS, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
    download(new Blob([text], { type: "text/csv;charset=utf-8" }), `${fileBase}.csv`);
    return;
  }

  // Loaded only when Excel is chosen, so the page itself stays light.
  const { default: writeXlsxFile } = await import("write-excel-file/universal-single-thread");
  const data = [
    HEADERS.map((h) => ({ value: h, fontWeight: "bold" as const })),
    ...rows.map((r) => r.map((v) => (v === "" ? null : { value: v }))),
  ];
  const blob = await writeXlsxFile(data as any, {
    columns: [8, 18, 22, 28, 14, 30, 13, 14, 16, 26, 28, 18].map((width) => ({ width })),
  }).toBlob();
  download(blob, `${fileBase}.xlsx`);
}
