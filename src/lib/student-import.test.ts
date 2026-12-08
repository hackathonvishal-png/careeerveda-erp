import { describe, it, expect } from "vitest";
import {
  prepareStudentImport,
  normalizeStudentEnrollment,
  STUDENT_CSV_HEADERS,
} from "./student-import";
import { createHash } from "node:crypto";
const header = STUDENT_CSV_HEADERS.join(",");
describe("student CSV import", () => {
  it("preserves missing names and emails, invalid source email values and repeated enrollments", () => {
    const p = prepareStudentImport(
      header +
        "\nSample Student,sample@example.test,9000000001,Product Management,January\nSample Student,sample@example.test,9000000001,Product Management,Feburary\n,,9000000002,Data Analytics,June\nSample Other,not an email,9000000003,Business Analytics,July\n",
    );
    expect(p.rows).toHaveLength(4);
    expect(p.flagged).toBe(2);
    expect(normalizeStudentEnrollment(p.rows[1]!).month).toBe("February");
    expect(normalizeStudentEnrollment(p.rows[2]!).dataQuality).toEqual([
      "missing_name",
      "missing_email",
    ]);
    expect(normalizeStudentEnrollment(p.rows[3]!)).toMatchObject({
      email: "",
      sourceValues: { email: "not an email" },
      dataQuality: ["invalid_email_format"],
    });
  });
  it("deduplicates normalized identical enrollments and keeps different months", () => {
    const p = prepareStudentImport(
      header +
        "\nSample,Test@Example.test,+91 9000000001,product management,Feburary\n sample ,test@example.test,9000000001,Product Management,February\nSample,test@example.test,9000000001,Product Management,March",
    );
    expect(p.rows).toHaveLength(2);
    expect(p.duplicates).toBe(1);
  });
  it("matches the existing Mongosh identity format and keeps invalid contact source values", () => {
    const n = normalizeStudentEnrollment({
      name: "Sample",
      email: "Invalid email",
      phone: "9000000001 / 9000000002",
      course: "Business analytics",
      month: "Feburary",
    });
    expect(n.identity).toBe(
      JSON.stringify([
        "sample",
        "invalid email",
        "9000000001 / 9000000002",
        "business analytics",
        "february",
      ]),
    );
    expect(n.phoneKey).toBe("");
    expect(n.dataQuality).toContain("phone_requires_review");
    expect(createHash("sha256").update(n.identity).digest("hex")).toHaveLength(64);
  });
  it("reads reordered quoted CSV, BOM and TSV", () => {
    const p = prepareStudentImport(
      '\uFEFFMonth,Course,Customer Phone,Customer Email,Customer Name\nJune,Data Analytics,9000000001,sample@example.test,"Sample, Student"',
    );
    expect(p.rows[0]?.name).toBe("Sample, Student");
    expect(
      prepareStudentImport(
        STUDENT_CSV_HEADERS.join("\t") + "\nSample\t\t9000000001\tData Analytics\tJuly",
      ).rows,
    ).toHaveLength(1);
  });
  it("rejects unrelated templates and populated extra columns", () => {
    expect(() =>
      prepareStudentImport("Company Name,Full Name,Interview Status\nExample,Sample,Reject"),
    ).toThrow(/five student columns/);
    expect(() =>
      prepareStudentImport(header + ",Unmapped\nSample,,9000000001,Data Analytics,June,unexpected"),
    ).toThrow(/unexpected populated column/);
  });
});

describe("full Sheet9 template on student import", () => {
  const sheet9Header =
    "S.No,Name,Phn no,Email id,Course,Month,Calling date,Message,Calling status,calling remark,Booked Date,Time slot,Interview status,pending/cancellation reason,Rating,Feedback,Email Sent,Cv received";
  const interview =
    '1,Synthetic Student,9000000001,sample@example.test,Product Management,June,01/12/2026,01/12/2026,booked,,08/12/2026,04:30:00,done,,8/10,"Detailed, feedback",Sent,';
  it("recognizes the supplied 18-column format and projects only five enrollment fields without losing interview values", () => {
    const p = prepareStudentImport(sheet9Header + "\n" + interview);
    expect(p.template).toBe("sheet9");
    expect(p.rows).toEqual([
      {
        name: "Synthetic Student",
        phone: "9000000001",
        email: "sample@example.test",
        course: "Product Management",
        month: "June",
      },
    ]);
    expect(p.interviewRows[0]?.slice(14)).toEqual(["Detailed, feedback", "", "8/10", "Sent"]);
  });
  it("keeps partial identities and flags an invalid intake month", () => {
    const p = prepareStudentImport(
      sheet9Header + "\n2,,9000000002,,Data Analytics,test,,,,,,,,,,,,",
    );
    expect(p.rows).toHaveLength(1);
    expect(p.flagged).toBe(1);
    expect(normalizeStudentEnrollment(p.rows[0]!).dataQuality).toEqual([
      "missing_name",
      "missing_email",
      "invalid_intake_month",
    ]);
  });
  it("does not allow extra columns outside the recognized Sheet9 schema", () => {
    expect(() =>
      prepareStudentImport(sheet9Header + ",Unmapped\n" + interview + ",unexpected"),
    ).toThrow(/unexpected populated column/);
  });
  it("does not infer interviews from a normal student template", () => {
    const p = prepareStudentImport(
      header + "\nSample,student@example.test,9000000001,Data Analytics,June",
    );
    expect(p.template).toBe("student");
    expect(p.interviewRows).toEqual([]);
  });
});
