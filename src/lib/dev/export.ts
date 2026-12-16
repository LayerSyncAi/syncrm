/** Excel export of a development's stands. xlsx loads on demand. */
import { downloadXlsx } from "@/lib/worth/export";

/** One sheet of stands. Columns follow the rows' keys, in the order first seen. */
export async function exportStandsXlsx(developmentName: string, rows: Array<Record<string, string | number>>): Promise<void> {
  const headers: string[] = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!headers.includes(k)) headers.push(k);
  if (!headers.length) headers.push("Stand");
  const body = rows.map((r) => headers.map((h) => r[h] ?? ""));
  const safe = developmentName.replace(/[\\/?*[\]:]/g, " ").trim() || "Development";
  await downloadXlsx(`${safe} stands`, [{ name: "Stands", headers, rows: body }]);
}
