import { describe, expect, it } from "vitest";
import { prepareMockImport } from "./mock-import";
import { normalizeMockImportCells, planMockCandidateImport } from "./mock-import-identity";
const row = [
  "11",
  "Synthetic candidate",
  "+91 9000000000",
  "TEST@EXAMPLE.COM",
  "Product Management",
  "June",
  "01/12/2026",
  "",
  "3 attempt dnp",
  "",
  "08/12/2026",
  "4:30:00",
  "",
  "",
  "",
  "Not yet",
  "4",
  "Yes",
];
const stored = (serial: string, cells: string[]) => ({ _id: "Sheet9:" + serial, serial, cells });
describe("identity-aware CSV import", () => {
  it("maps the exact uploaded template order and blank trailing rows", () => {
    const headings = [
      "S.No",
      "Name",
      "Phn no",
      "Email id",
      "Course",
      "Month",
      "Calling date",
      "Message",
      "Calling status",
      "calling remark",
      "Booked Date",
      "Time slot",
      "Interview status",
      "pending/cancellation reason",
      "Rating",
      "Feedback",
      "Email Sent",
      "Cv received",
    ];
    const reordered = [...row.slice(0, 14), row[16], "Feedback text", row[17], row[15]];
    const result = prepareMockImport(
      [headings, reordered, Array(18).fill("")].map((r) => r.join("\t")).join("\n"),
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.slice(14)).toEqual(["Feedback text", "Not yet", "4", "Yes"]);
  });
  it("normalizes contact, DD/MM/YYYY, legacy status and time without guessing AM/PM", () => {
    const { cells, warnings } = normalizeMockImportCells(row);
    expect(cells[2]).toBe("9000000000");
    expect(cells[3]).toBe("test@example.com");
    expect(cells[6]).toBe("2026-12-01");
    expect(cells[8]).toBe("3rd attempt dnp");
    expect(cells[10]).toBe("2026-12-08");
    expect(cells[11]).toBe("04:30:00");
    expect(warnings).toContain("Time slot: confirm AM/PM");
  });
  it("flags test data with invalid date and month instead of inventing values", () => {
    const input = [...row];
    input[5] = "test";
    input[6] = "1/2/2345";
    input[10] = "1/23/1324";
    const { warnings, cells } = normalizeMockImportCells(input);
    expect(warnings).toEqual(
      expect.arrayContaining([
        "Unknown intake month",
        "Calling date needs review",
        "Booked date needs review",
      ]),
    );
    expect(cells[6]).toBe("1/2/2345");
  });
  it("allocates an unused serial for a different identity, does not mutate the original", () => {
    const original = [...row];
    original[2] = "9000000001";
    original[3] = "other@example.test";
    const plan = planMockCandidateImport(row, [stored("11", original)]);
    expect(plan.outcome).toMatchObject({
      sourceSerial: "11",
      recordSerial: "12",
      status: "inserted",
    });
    expect(plan.cells?.[0]).toBe("12");
    expect(original[0]).toBe("11");
  });
  it("does not duplicate the same person with different source serial", () => {
    const existing = normalizeMockImportCells(row).cells;
    existing[0] = "12";
    const plan = planMockCandidateImport(row, [stored("12", existing)]);
    expect(plan.outcome).toMatchObject({ recordSerial: "12", status: "existing" });
  });
  it("prevents a merge when email and phone resolve to separate records", () => {
    const a = [...row];
    a[2] = "9000000001";
    const b = [...row];
    b[3] = "other@example.test";
    expect(planMockCandidateImport(row, [stored("1", a), stored("2", b)]).outcome.status).toBe(
      "conflict",
    );
  });
  it("preserves nonempty feedback and fills new empty fields", () => {
    const existing = normalizeMockImportCells(row).cells;
    existing[14] = "Saved HR feedback";
    existing[17] = "";
    const incoming = [...row];
    incoming[14] = "Overwritten";
    const plan = planMockCandidateImport(incoming, [stored("11", existing)]);
    expect(plan.outcome.status).toBe("updated");
    expect(plan.cells?.[14]).toBe("Saved HR feedback");
    expect(plan.cells?.[17]).toBe("Yes");
  });
  it("flags missing contact instead of creating a name-only duplicate", () => {
    const input = [...row];
    input[2] = "";
    input[3] = "";
    expect(planMockCandidateImport(input, []).outcome.status).toBe("conflict");
  });
});

it("accepts partial CSV templates and pads missing optional fields", () => {
  const parsed = prepareMockImport(
    "S.No,Name,Email id,Calling status\n11,Synthetic candidate,test@example.com,booked",
  );
  expect(parsed.rows).toHaveLength(1);
  expect(parsed.rows[0]?.[3]).toBe("test@example.com");
  expect(parsed.rows[0]?.[8]).toBe("booked");
  expect(parsed.rows[0]?.[15]).toBe("");
});

it("normalizes lowercase interview outcomes without altering fractional rating or multiline feedback", () => {
  const input = [...row];
  input[12] = "done";
  input[14] = "Well structured\nNeeds practice";
  input[16] = "8/10";
  input[17] = "Sent";
  const { cells } = normalizeMockImportCells(input);
  expect(cells.slice(12, 18)).toEqual([
    "Done",
    "",
    "Well structured\nNeeds practice",
    "Not yet",
    "8/10",
    "Yes",
  ]);
});

it("allocates a new serial if source serial is NA and matches existing contacts first", () => {
  const input = [...row];
  input[0] = "NA";
  const inserted = planMockCandidateImport(input, [
    stored("11", ["11", "Other", "9000000001", "other@example.test"]),
  ]);
  expect(inserted.outcome).toMatchObject({
    sourceSerial: "NA",
    recordSerial: "12",
    status: "inserted",
  });
  expect(inserted.cells?.[0]).toBe("12");
  const existing = normalizeMockImportCells(row).cells;
  expect(planMockCandidateImport(input, [stored("11", existing)]).outcome).toMatchObject({
    sourceSerial: "NA",
    recordSerial: "11",
    status: "existing",
  });
});
