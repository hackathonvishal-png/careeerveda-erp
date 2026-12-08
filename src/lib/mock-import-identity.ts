import {
  isMissingMockValue,
  normalizeInterviewDate,
  normalizeIntakeMonth,
  normalizeMockCallingStatus,
  normalizeMockTrackingStatus,
  padMockCells,
  MOCK_CALLING_STATUS_OPTIONS,
  MOCK_TRACKING_OPTIONS,
} from "./mock-sheet";
import { normalizePhone, normalizeSheetText } from "./sheet-quality";

export type ImportCandidate = { _id: string; serial: string; cells: string[] };
export type ImportOutcome = {
  sourceSerial: string;
  recordSerial?: string;
  status: "inserted" | "updated" | "existing" | "conflict";
  reason: string;
  warnings: string[];
};
export function importIdentity(cells: string[]) {
  const email = normalizeSheetText(cells[3] ?? "");
  const rawPhone = cells[2] ?? "";
  const phone = /^[+\d\s().-]+$/.test(rawPhone) ? normalizePhone(rawPhone) : "";
  return {
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "",
    phone: phone.length >= 10 && phone.length <= 15 ? phone : "",
    name: isMissingMockValue(cells[1] ?? "") ? "" : normalizeSheetText(cells[1] ?? ""),
  };
}
export function normalizeMockImportCells(input: string[]) {
  const cells = padMockCells(input.map((value) => (isMissingMockValue(value) ? "" : value.trim())));
  const warnings: string[] = [];
  if (!cells[0])
    warnings.push("Missing source serial; allocate a new serial if the contact is new.");
  const identity = importIdentity(cells);
  if (!identity.name) warnings.push("Missing name");
  if (!identity.email) warnings.push(cells[3] ? "Invalid email" : "Missing email");
  else cells[3] = identity.email;
  if (!identity.phone)
    warnings.push(cells[2] ? "Invalid phone; check spreadsheet formatting" : "Missing phone");
  else cells[2] = identity.phone;
  cells[5] = normalizeIntakeMonth(cells[5]!);
  if (
    cells[5] &&
    !/^(January|February|March|April|May|June|July|August|September|October|November|December)$/.test(
      cells[5],
    )
  )
    warnings.push("Unknown intake month");
  for (const [index, label] of [
    [6, "Calling date"],
    [7, "Message date"],
    [10, "Booked date"],
  ] as const) {
    const value = cells[index]!;
    if (!value) continue;
    if (
      index === 7 &&
      !/^(?:\d{5}|\d{1,4}[/-]\d{1,2}[/-]\d{1,4}|\d{1,2}[- ][a-z]{3,9}[- ]\d{4})$/i.test(value)
    )
      continue;
    // Excel's 1900 date system for modern dates. Reject out-of-range numbers.
    const parsed =
      /^\d{5}$/.test(value) && Number(value) >= 36526 && Number(value) <= 73415
        ? new Date(Date.UTC(1899, 11, 30) + Number(value) * 86400000).toISOString().slice(0, 10)
        : normalizeInterviewDate(value);
    if (
      /^(20\d{2}|2100)-\d{2}-\d{2}$/.test(parsed) &&
      normalizeInterviewDate(parsed) === parsed &&
      Number.isFinite(Date.parse(parsed)) &&
      new Date(parsed).toISOString().slice(0, 10) === parsed
    )
      cells[index] = parsed;
    else warnings.push(label + " needs review");
  }
  if (cells[8]) {
    cells[8] = normalizeMockCallingStatus(cells[8]!);
    if (!MOCK_CALLING_STATUS_OPTIONS.some((value) => value === cells[8]))
      warnings.push("Unknown calling status");
  }
  if (cells[11]) {
    const time = cells[11]!;
    const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(time);
    if (
      match &&
      Number(match[2]) < 60 &&
      Number(match[3] ?? "0") < 60 &&
      (match[4] ? Number(match[1]) >= 1 && Number(match[1]) <= 12 : Number(match[1]) <= 23)
    ) {
      const hour = match[4]
        ? (Number(match[1]) % 12) + (match[4].toLowerCase() === "pm" ? 12 : 0)
        : Number(match[1]);
      cells[11] = [String(hour).padStart(2, "0"), match[2], match[3] ?? "00"].join(":");
      if (!match[4] && hour >= 1 && hour <= 12) warnings.push("Time slot: confirm AM/PM");
    } else warnings.push("Invalid time slot");
  }
  if (cells[12]) {
    const outcome = normalizeSheetText(cells[12]!);
    const canonical = new Map([
      ["done", "Done"],
      ["pending", "Pending"],
      ["cancelled", "Cancelled"],
      ["canceled", "Cancelled"],
    ]).get(outcome);
    if (canonical) cells[12] = canonical;
    else warnings.push("Unknown interview status");
    if ((canonical === "Pending" || canonical === "Cancelled") && !cells[13])
      warnings.push("Pending/cancellation reason missing");
  }
  for (const [index, label] of [
    [15, "CV received"],
    [17, "Email sent"],
  ] as const) {
    const raw = normalizeSheetText(cells[index]!);
    cells[index] = ["received", "sent"].includes(raw)
      ? "Yes"
      : ["not received", "not sent"].includes(raw)
        ? "Not yet"
        : normalizeMockTrackingStatus(cells[index]!);
    if (cells[index] && !MOCK_TRACKING_OPTIONS.some((value) => value === cells[index]))
      warnings.push("Unknown " + label + " value");
  }
  return { cells, warnings };
}

/** Serial is source metadata; never overwrite an existing record by serial alone. */
export function planMockCandidateImport(
  input: string[],
  existing: ImportCandidate[],
  options?: { overwrite?: boolean },
) {
  const { cells, warnings } = normalizeMockImportCells(input);
  const sourceSerial = cells[0] || "NA";
  const identity = importIdentity(cells);
  const outcome = (
    status: ImportOutcome["status"],
    reason: string,
    recordSerial?: string,
  ): ImportOutcome => ({
    sourceSerial,
    status,
    reason,
    warnings,
    ...(recordSerial ? { recordSerial } : {}),
  });
  if (!identity.email && !identity.phone)
    return { outcome: outcome("conflict", "No valid email or phone; verify candidate identity.") };
  const matches = existing.filter((doc) => {
    const other = importIdentity(doc.cells);
    return Boolean(
      (identity.email && identity.email === other.email) ||
      (identity.phone && identity.phone === other.phone),
    );
  });
  if (matches.length > 1)
    return {
      outcome: outcome("conflict", "Contact matches multiple stored records; review manually."),
    };
  if (matches.length === 1) {
    const doc = matches[0]!,
      other = importIdentity(doc.cells);
    const emailMatch = identity.email && identity.email === other.email;
    const phoneMatch = identity.phone && identity.phone === other.phone;
    if (
      (identity.email && other.email && identity.email !== other.email) ||
      (identity.phone && other.phone && identity.phone !== other.phone) ||
      (!(emailMatch && phoneMatch) && identity.name && other.name && identity.name !== other.name)
    )
      return {
        outcome: outcome(
          "conflict",
          "Contact or name conflicts with an existing record; review manually.",
          doc.serial,
        ),
      };
    // A person may have more than one course or intake. Do not merge them.
    if (
      [4, 5].some(
        (index) =>
          !isMissingMockValue(cells[index]!) &&
          !isMissingMockValue(doc.cells[index] ?? "") &&
          normalizeSheetText(cells[index]!) !== normalizeSheetText(doc.cells[index]!),
      )
    )
      return {
        outcome: outcome(
          "conflict",
          "Contact matches but course or intake differs; review manually.",
          doc.serial,
        ),
      };
    const saved = padMockCells(doc.cells);
    const next = [...saved];
    const overwrite = options?.overwrite === true;
    const validatedFields = new Map([
      [3, "Invalid email"],
      [2, "Invalid phone"],
      [5, "Unknown intake month"],
      [6, "Calling date needs review"],
      [7, "Message date needs review"],
      [8, "Unknown calling status"],
      [10, "Booked date needs review"],
      [11, "Invalid time slot"],
      [12, "Unknown interview status"],
      [15, "Unknown CV received"],
      [17, "Unknown Email sent"],
    ]);
    const filled: number[] = [];
    const changed: number[] = [];
    let differing = 0;
    for (let index = 1; index < cells.length; index++) {
      if (isMissingMockValue(cells[index]!)) continue;
      const issue = validatedFields.get(index);
      if (issue && warnings.some((w) => w.startsWith(issue))) continue;
      if (isMissingMockValue(saved[index]!)) {
        next[index] = cells[index]!;
        filled.push(index);
      } else if (normalizeSheetText(cells[index]!) !== normalizeSheetText(saved[index]!)) {
        if (overwrite) {
          next[index] = cells[index]!;
          changed.push(index);
        } else differing++;
      }
    }
    if (differing) warnings.push("Existing non-empty values differ; saved values preserved.");
    if (changed.length)
      return {
        outcome: outcome(
          "updated",
          "Contact matched; " + changed.length + " fields refreshed from the sheet.",
          doc.serial,
        ),
        cells: next,
        existingId: doc._id,
      };
    if (filled.length)
      return {
        outcome: outcome(
          "updated",
          "Contact matched; " + filled.length + " previously empty fields filled.",
          doc.serial,
        ),
        cells: next,
        existingId: doc._id,
      };
    return {
      outcome: outcome(
        "existing",
        "Contact matched; saved candidate information and interview history kept.",
        doc.serial,
      ),
    };
  }
  const serialOwner = existing.find((doc) => doc.serial === sourceSerial);
  if (serialOwner) {
    const ownerIdentity = importIdentity(serialOwner.cells);
    if (
      !ownerIdentity.email &&
      !ownerIdentity.phone &&
      (!ownerIdentity.name || ownerIdentity.name === identity.name)
    )
      return {
        outcome: outcome(
          "conflict",
          "Source serial has an existing record without verified contact; review manually.",
          serialOwner.serial,
        ),
      };
  }
  const occupied = new Set(existing.map((doc) => doc.serial));
  let serial = sourceSerial;
  if (serial === "NA" || occupied.has(serial)) {
    serial = String(
      Math.max(0, ...existing.map((doc) => Number(doc.serial)).filter(Number.isSafeInteger)) + 1,
    );
    if (Number(serial) > 999999999)
      return {
        outcome: outcome("conflict", "No available serial; administrator review required."),
      };
  }
  cells[0] = serial;
  return {
    outcome: outcome(
      "inserted",
      serial === sourceSerial
        ? "New candidate"
        : sourceSerial === "NA"
          ? "Missing source serial; new record serial allocated."
          : "Source serial already used; new record serial allocated.",
      serial,
    ),
    cells,
  };
}
