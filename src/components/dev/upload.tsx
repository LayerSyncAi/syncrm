"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import { FileText, Sparkles, Trash2, Undo2, Upload } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { checkStandRows, standRowsFromSheet, type Phase, type StandRow, type StandType } from "../../../convex/dev/lib";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/modal";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { FormError } from "@/components/stay/page-header";
import { downloadXlsx, readFirstSheet } from "@/lib/worth/export";
import { money, parseAmount, type FinCurrency } from "@/lib/finance/format";
import { cn } from "@/lib/utils";

type EditRow = { number: string; size: string; price: string; typeKey: string; phaseKey: string; notes: string; typeName?: string; phaseName?: string; unsure?: boolean };

const SHEET = /\.(xlsx|xls|csv)$/i;
const PLAN = /\.(pdf|png|jpe?g|webp)$/i;

function toEdit(r: StandRow & { unsure?: boolean }): EditRow {
  return {
    number: r.number,
    size: r.sizeSqm !== undefined ? String(r.sizeSqm) : "",
    price: r.price !== undefined ? String(r.price) : "",
    typeKey: r.typeKey ?? "",
    phaseKey: r.phaseKey ?? "",
    notes: r.notes ?? "",
    typeName: r.typeName,
    phaseName: r.phaseName,
    unsure: r.unsure,
  };
}

function fromEdit(r: EditRow): StandRow {
  return {
    number: r.number.trim(),
    sizeSqm: r.size.trim() ? parseAmount(r.size) : undefined,
    price: r.price.trim() ? parseAmount(r.price) : undefined,
    typeKey: r.typeKey || undefined,
    phaseKey: r.phaseKey || undefined,
    notes: r.notes.trim() || undefined,
    typeName: r.typeKey ? undefined : r.typeName,
    phaseName: r.phaseKey ? undefined : r.phaseName,
  };
}

/**
 * Upload a stand list (4.2): an Excel or CSV file from the template, or a
 * PDF or picture of the layout plan or price list read by AI (4.3). Either
 * way the stands land in a review table that highlights problems; nothing is
 * imported until a person has checked it.
 */
export function UploadStandsModal({
  developmentId,
  currency,
  existing,
  phases,
  standTypes,
  onClose,
}: {
  developmentId: Id<"finDevelopments">;
  currency: FinCurrency;
  existing: string[];
  phases: Phase[];
  standTypes: StandType[];
  onClose: () => void;
}) {
  const importStands = useMutation(api.dev.imports.importStands);
  const uploadUrl = useMutation(api.dev.imports.generatePlanUploadUrl);
  const attachPlan = useMutation(api.dev.imports.attachPlanFile);
  const [rows, setRows] = React.useState<EditRow[] | null>(null);
  const [fileName, setFileName] = React.useState("");
  const [source, setSource] = React.useState<"upload" | "ai">("upload");
  const [reading, setReading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [onlyProblems, setOnlyProblems] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const checked = rows ? checkStandRows(rows.map(fromEdit), { existing, standTypes, phases }) : [];
  const blocking = checked.filter((c) => c.errors.length).length;
  const warned = checked.filter((c) => !c.errors.length && (c.warnings.length || rows?.[c.index]?.unsure)).length;

  const template = () =>
    downloadXlsx("Stand list template", [
      {
        name: "Stands",
        headers: ["Stand", "Size m²", "Price", "Type", "Phase", "Notes"],
        rows: [
          ["1", "400", "32000", standTypes[0]?.name ?? "Residential", phases[0]?.name ?? "Phase 1", "Corner"],
          ["2", "800", "", standTypes[0]?.name ?? "", phases[0]?.name ?? "", ""],
        ],
      },
    ]);

  const readFile = async (file: File) => {
    setError(null);
    setFileName(file.name);
    setReading(true);
    try {
      if (SHEET.test(file.name)) {
        const cells = await readFirstSheet(file);
        const [head, ...body] = cells;
        const headers = (head ?? []).map((h) => String(h ?? "").trim());
        const objects = body.map((r) => Object.fromEntries(headers.map((h, i) => [h, (r as unknown[])[i]])));
        const parsed = standRowsFromSheet(objects, standTypes, phases);
        if (!parsed.length) throw new Error("No stands found. Use the template: a Stand column, and Size, Price, Type and Phase if you have them.");
        setSource("upload");
        setRows(parsed.map(toEdit));
      } else if (PLAN.test(file.name)) {
        const form = new FormData();
        form.append("file", file);
        form.append("developmentId", developmentId);
        const res = await fetch("/api/dev/read-plan", { method: "POST", body: form });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          currency?: string | null;
          stands?: Array<{ number: string; sizeSqm: number | null; price: number | null; type: string | null; phase: string | null; sure: boolean }>;
        };
        if (!res.ok || !data.stands) throw new Error(data.error ?? "The plan could not be read");
        if (!data.stands.length) throw new Error("No stands were found on the plan. Try a clearer file, or use the spreadsheet template.");
        const found = data.stands.map((s) => {
          const type = s.type ? standTypes.find((t) => t.name.toLowerCase() === s.type!.toLowerCase()) : undefined;
          const phase = s.phase ? phases.find((p) => p.name.toLowerCase() === s.phase!.toLowerCase()) : undefined;
          return toEdit({
            number: s.number,
            sizeSqm: s.sizeSqm ?? undefined,
            price: s.price ?? undefined,
            typeKey: type?.key,
            phaseKey: phase?.key,
            notes: undefined,
            unsure: !s.sure,
          });
        });
        if (data.currency && data.currency.toUpperCase() !== currency) setError(`The plan's prices look like ${data.currency}, but this development is in ${currency}. Check them before importing.`);
        setSource("ai");
        setRows(found);
        // Keep the plan with the development as a document.
        try {
          const url = await uploadUrl();
          const up = await fetch(url, { method: "POST", headers: { "Content-Type": file.type }, body: file });
          const { storageId } = (await up.json()) as { storageId: Id<"_storage"> };
          await attachPlan({ developmentId, storageId, fileName: file.name });
        } catch {
          animatedToast.error("The stands were read, but the plan could not be saved with the development.");
        }
      } else {
        throw new Error("Use an Excel or CSV file, or a PDF or picture of the plan.");
      }
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setReading(false);
    }
  };

  const submit = async () => {
    if (!rows) return;
    setError(null);
    if (blocking) return setError(`Fix the ${blocking} ${blocking === 1 ? "row" : "rows"} marked in red first, or remove them.`);
    setBusy(true);
    try {
      const res = await importStands({
        developmentId,
        fileName,
        source,
        rows: rows.map(fromEdit).map((r) => ({ number: r.number, sizeSqm: r.sizeSqm, price: r.price, typeKey: r.typeKey, phaseKey: r.phaseKey, notes: r.notes })),
      });
      animatedToast.success(`${res.added} stands imported`, { description: "You can undo the whole import from Uploads." });
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const set = (i: number, patch: Partial<EditRow>) => setRows((rows ?? []).map((r, j) => (j === i ? { ...r, ...patch, ...(patch.typeKey !== undefined ? { typeName: undefined } : {}), ...(patch.phaseKey !== undefined ? { phaseName: undefined } : {}) } : r)));
  const shown = checked.filter((c) => !onlyProblems || c.errors.length || c.warnings.length || rows?.[c.index]?.unsure);

  return (
    <Modal
      open
      title="Upload a stand list"
      description={rows ? `${rows.length} stands from ${fileName}. Check them, then import.` : "An Excel or CSV list from the developer, or a PDF or picture of the layout plan or price list."}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {rows && (
            <Button onClick={submit} disabled={busy || !rows.length}>
              {busy ? "Importing..." : `Import ${rows.length} stands`}
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          accept=".xlsx,.xls,.csv,.pdf,.png,.jpg,.jpeg,.webp"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) readFile(f);
            e.target.value = "";
          }}
        />
        {!rows && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button className="gap-2" onClick={() => fileRef.current?.click()} disabled={reading}>
                <Upload className="h-4 w-4" />
                {reading ? "Reading..." : "Choose a file"}
              </Button>
              <Button variant="secondary" onClick={template}>
                Download the template
              </Button>
            </div>
            <p className="flex items-start gap-2 text-xs text-text-muted">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />A PDF or picture is read by AI. It can misread numbers, so every row is shown for you to check, and the ones it was unsure of are marked.
            </p>
          </div>
        )}
        {rows && (
          <>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className={cn(blocking ? "text-danger" : "text-text-muted")}>{blocking ? `${blocking} to fix` : "No blocking problems"}</span>
              {warned > 0 && <span className="text-[var(--status-warning-fg)]">{warned} to check</span>}
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
                Only rows to fix or check
              </label>
              <button type="button" className="ml-auto text-sm font-medium text-primary-ink hover:underline" onClick={() => fileRef.current?.click()}>
                Use another file
              </button>
            </div>
            <div className="max-h-[50vh] overflow-auto rounded-[10px] border border-border">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="sticky top-0 bg-card-bg text-left text-xs text-text-muted">
                  <tr>
                    <th className="px-2 py-1.5">Stand</th>
                    <th className="px-2 py-1.5">Size m²</th>
                    <th className="px-2 py-1.5">Price {currency}</th>
                    {standTypes.length > 0 && <th className="px-2 py-1.5">Type</th>}
                    {phases.length > 0 && <th className="px-2 py-1.5">Phase</th>}
                    <th className="px-2 py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c) => {
                    const r = rows[c.index];
                    const bad = c.errors.length > 0;
                    const warn = !bad && (c.warnings.length > 0 || r.unsure);
                    return (
                      <React.Fragment key={c.index}>
                        <tr className={cn("border-t border-border", bad && "bg-danger/5", warn && "bg-[var(--status-warning-bg)]")}>
                          <td className="px-2 py-1">
                            <Input className="h-8" value={r.number} onChange={(e) => set(c.index, { number: e.target.value })} aria-label="Stand number" />
                          </td>
                          <td className="px-2 py-1">
                            <Input className="h-8" inputMode="decimal" value={r.size} onChange={(e) => set(c.index, { size: e.target.value })} aria-label="Size" />
                          </td>
                          <td className="px-2 py-1">
                            <Input className="h-8" inputMode="decimal" value={r.price} placeholder={c.price !== undefined && !r.price ? String(c.price) : ""} onChange={(e) => set(c.index, { price: e.target.value })} aria-label="Price" />
                          </td>
                          {standTypes.length > 0 && (
                            <td className="px-2 py-1">
                              <Select className="h-8" value={r.typeKey} onChange={(e) => set(c.index, { typeKey: e.target.value })} aria-label="Type">
                                <option value="">{r.typeName ? `${r.typeName}?` : "No type"}</option>
                                {standTypes.map((t) => (
                                  <option key={t.key} value={t.key}>
                                    {t.name}
                                  </option>
                                ))}
                              </Select>
                            </td>
                          )}
                          {phases.length > 0 && (
                            <td className="px-2 py-1">
                              <Select className="h-8" value={r.phaseKey} onChange={(e) => set(c.index, { phaseKey: e.target.value })} aria-label="Phase">
                                <option value="">{r.phaseName ? `${r.phaseName}?` : "No phase"}</option>
                                {phases.map((p) => (
                                  <option key={p.key} value={p.key}>
                                    {p.name}
                                  </option>
                                ))}
                              </Select>
                            </td>
                          )}
                          <td className="px-2 py-1">
                            <button type="button" className="rounded p-1 text-text-muted hover:text-danger" onClick={() => setRows(rows.filter((_, j) => j !== c.index))} aria-label="Remove row">
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                        {(bad || warn) && (
                          <tr className={cn(bad ? "bg-danger/5 text-danger" : "bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]")}>
                            <td colSpan={6} className="px-2 pb-1.5 text-xs">
                              {[...c.errors, ...c.warnings, ...(r.unsure ? ["AI was unsure of this row"] : [])].join(". ")}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-text-muted">
              {checked.length} stands, {money(checked.reduce((a, c) => a + (c.price ?? 0), 0), currency)} in all. A blank price uses the stand type&apos;s rate.
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Past uploads with Undo, and the layout plans kept with the development. */
export function UploadsList({ developmentId, canManage }: { developmentId: Id<"finDevelopments">; canManage: boolean }) {
  const imports = useQuery(api.dev.imports.listImports, { developmentId });
  const plans = useQuery(api.dev.imports.planFiles, { developmentId });
  const undo = useMutation(api.dev.imports.undoImport);
  const removePlan = useMutation(api.dev.imports.removePlanFile);
  const [busy, setBusy] = React.useState<string | null>(null);
  if (!imports?.length && !plans?.length) return null;
  const run = async (id: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(id);
    try {
      await fn();
      animatedToast.success(done);
    } catch (e) {
      animatedToast.error(getErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-2 text-sm">
      {(plans ?? []).map((p) => (
        <div key={p.storageId} className="flex flex-wrap items-center gap-2">
          <FileText className="h-4 w-4 text-text-muted" />
          {p.url ? (
            <a href={p.url} target="_blank" rel="noopener noreferrer" className="font-medium text-primary-ink hover:underline">
              {p.fileName}
            </a>
          ) : (
            <span>{p.fileName}</span>
          )}
          <span className="text-text-muted">{new Date(p.uploadedAt).toLocaleDateString()}</span>
          {canManage && (
            <Button variant="ghost" size="sm" disabled={busy === p.storageId} onClick={() => run(p.storageId, () => removePlan({ developmentId, storageId: p.storageId }), "Plan removed")}>
              Remove
            </Button>
          )}
        </div>
      ))}
      {(imports ?? []).map((i) => (
        <div key={i._id} className="flex flex-wrap items-center gap-2">
          <Upload className="h-4 w-4 text-text-muted" />
          <span className="font-medium">{i.fileName}</span>
          <span className="text-text-muted">
            {i.added} stands{i.source === "ai" ? ", read by AI" : ""} · {new Date(i.createdAt).toLocaleDateString()}
            {i.undone ? " · undone" : ""}
          </span>
          {canManage && !i.undone && (
            <Button variant="ghost" size="sm" className="gap-1" disabled={busy === i._id} onClick={() => run(i._id, () => undo({ importId: i._id }), "Import undone")}>
              <Undo2 className="h-3.5 w-3.5" />
              Undo
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
