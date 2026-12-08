// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "./auth";
import type { MockAssignment } from "../mock-workflow";

const db = vi.hoisted(() => ({
  findOne: vi.fn(),
  updateOne: vi.fn(),
  bulkWrite: vi.fn(),
  lockUpdate: vi.fn(),
  lockDelete: vi.fn(),
  find: vi.fn(),
  toArray: vi.fn(),
  logActivity: vi.fn(),
  sheetAccess: vi.fn(),
}));

// Execute the real handler and Zod validator without starting an HTTP server.
vi.mock("@tanstack/react-start", () => ({
  createMiddleware: () => ({ server: (handler: unknown) => handler }),
  createServerFn: () => {
    let schema: { parse: (data: unknown) => unknown } | undefined;
    const builder = {
      middleware: () => builder,
      validator: (value: typeof schema) => {
        schema = value;
        return builder;
      },
      handler:
        (handler: (input: { context: unknown; data?: unknown }) => unknown) =>
        async (input: { context: unknown; data?: unknown }) =>
          handler({
            ...input,
            data: schema ? schema.parse(input.data) : input.data,
          }),
    };
    return builder;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => {
    throw new Error("No request context in unit test");
  },
}));
vi.mock("./auth", () => ({
  requireAuth: {},
  requireSessionProfile: async (context: { user: SessionUser }) => context.user,
}));
vi.mock("./mock-access", () => ({ mockSheetAccess: db.sheetAccess }));
vi.mock("./mongo", () => ({
  getCollection: async (name: string) =>
    name === "crm_mock_import_locks"
      ? { updateOne: db.lockUpdate, deleteOne: db.lockDelete }
      : {
          findOne: db.findOne,
          updateOne: db.updateOne,
          bulkWrite: db.bulkWrite,
          find: db.find,
        },
  parseObjectId: async (id: string) => id,
}));
vi.mock("./activity", () => ({ logActivity: db.logActivity }));
vi.mock("./students-mongo", () => ({ readMongoStudentContacts: async () => [] }));

import {
  updateMongoMockField,
  updateMongoMockRecord,
  importMongoMockRows,
  listMongoMockRows,
  listSharedMockCandidates,
  assignMongoMockCandidate,
} from "./mock-mongo";

const hr: SessionUser = {
  id: "000000000000000000000001",
  email: "hr@example.test",
  fullName: "Test HR",
  department: "HR",
  role: "member",
  active: true,
  navPermissions: { shared: true, candidates: true, sheets: false },
};
const admin: SessionUser = {
  ...hr,
  id: "000000000000000000000002",
  role: "admin",
  department: null,
};
const outsider: SessionUser = { ...hr, id: "000000000000000000000003" };
const assignment = (permission: "edit" | "view"): MockAssignment => ({
  userId: hr.id,
  name: hr.fullName,
  department: hr.department,
  permission,
  assignedBy: admin.id,
  assignedAt: "2026-12-08T00:00:00Z",
});
const cells = () => [
  "8",
  "Synthetic candidate",
  "9000000000",
  "synthetic@example.test",
  "Product Management",
  "June",
  "",
  "",
  "booked",
  "",
  "",
  "",
  "Done",
  "",
  "",
  "",
];
const record = (assignments = [assignment("edit")]) => ({
  _id: "Sheet9:8",
  serial: "8",
  cells: cells(),
  version: 1,
  assignments,
  updatedAt: new Date(0),
  updatedBy: admin.id,
});
const call = (fn: unknown, user: SessionUser, data?: unknown) =>
  (fn as (input: { context: { user: SessionUser }; data?: unknown }) => Promise<unknown>)({
    context: { user },
    data,
  });
const edit = (field: string, value: string, version = 1) => ({
  recordId: "Sheet9:8",
  version,
  field,
  value,
});
const editAll = (changes: { field: string; value: string }[], version = 1) => ({
  recordId: "Sheet9:8",
  version,
  changes,
});

beforeEach(() => {
  vi.resetAllMocks();
  db.sheetAccess.mockResolvedValue("none");
  db.findOne.mockResolvedValue(record());
  db.updateOne.mockResolvedValue({ matchedCount: 1 });
  db.bulkWrite.mockResolvedValue({ upsertedCount: 1, matchedCount: 0 });
  db.toArray.mockResolvedValue([record()]);
  db.find.mockReturnValue({
    sort: () => ({ limit: () => ({ toArray: db.toArray }) }),
    toArray: db.toArray,
    limit: () => ({ toArray: db.toArray }),
  });
  db.logActivity.mockResolvedValue(undefined);
});

describe("mock candidate MongoDB mutation handlers", () => {
  it.each([
    ["booked", "booked"],
    ["1st attemp dnp", "1st attempt dnp"],
    ["2nd attempt dnp", "2nd attempt dnp"],
    ["3rd attemp dnp", "3rd attempt dnp"],
    ["not interested", "not interested"],
    ["pending", "pending"],
    ["closed", "closed"],
  ])("stores calling status %s as %s", async (value, expected) => {
    await expect(call(updateMongoMockField, hr, edit("callingStatus", value))).resolves.toEqual({
      ok: true,
    });
    expect(db.updateOne).toHaveBeenCalledWith(
      { _id: "Sheet9:8", version: 1 },
      {
        $set: {
          cells: expect.arrayContaining([expected]),
          updatedAt: expect.any(Date),
          updatedBy: hr.id,
        },
        $inc: { version: 1 },
      },
    );
    expect(db.updateOne.mock.calls[0]?.[1].$set.cells[8]).toBe(expected);
  });

  it("updates both tracking fields and preserves the legacy candidate, rating position and stable ID", async () => {
    const old = record();
    old.cells.push("4");
    db.findOne.mockResolvedValue(old);
    await expect(
      call(
        updateMongoMockRecord,
        hr,
        editAll([
          { field: "emailSent", value: "Yes" },
          { field: "cvReceived", value: "Not yet" },
          { field: "name", value: "Updated candidate" },
        ]),
      ),
    ).resolves.toEqual({ ok: true });
    const [filter, update] = db.updateOne.mock.calls[0]!;
    expect(filter).toEqual({ _id: "Sheet9:8", version: 1 });
    expect(update.$set.cells).toHaveLength(18);
    expect(update.$set.cells[0]).toBe("8");
    expect(update.$set.cells[1]).toBe("Updated candidate");
    expect(update.$set.cells[15]).toBe("Not yet");
    expect(update.$set.cells[16]).toBe("4");
    expect(update.$set.cells[17]).toBe("Yes");
    expect(update.$inc).toEqual({ version: 1 });
    expect(db.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: hr.id,
        entityId: "Sheet9:8",
        details: { fields: ["emailSent", "cvReceived", "name"] },
      }),
    );
  });

  it.each([
    ["emailSent", "Maybe"],
    ["cvReceived", "No"],
    ["callingStatus", "wrong"],
  ])("rejects arbitrary %s values in both single and bulk updates", async (field, value) => {
    await expect(call(updateMongoMockField, hr, edit(field, value))).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      call(updateMongoMockRecord, hr, editAll([{ field, value }])),
    ).rejects.toMatchObject({ status: 400 });
    expect(db.updateOne).not.toHaveBeenCalled();
    expect(db.logActivity).not.toHaveBeenCalled();
  });

  it("rejects Viewer updates even if the Viewer has legacy sheet edit access", async () => {
    db.findOne.mockResolvedValue(record([assignment("view")]));
    db.sheetAccess.mockResolvedValue("edit");
    await expect(call(updateMongoMockField, hr, edit("emailSent", "Yes"))).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      call(updateMongoMockRecord, hr, editAll([{ field: "cvReceived", value: "Yes" }])),
    ).rejects.toMatchObject({ status: 403 });
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it("denies an unrelated or revoked employee and an inactive employee", async () => {
    await expect(
      call(updateMongoMockField, outsider, edit("emailSent", "Yes")),
    ).rejects.toMatchObject({ status: 403 });
    expect(db.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        assignments: { $elemMatch: { userId: outsider.id, department: "HR" } },
      }),
    );
    await expect(
      call(updateMongoMockField, { ...hr, active: false }, edit("emailSent", "Yes")),
    ).rejects.toMatchObject({ status: 403 });
    db.findOne.mockResolvedValue(record([]));
    await expect(
      call(updateMongoMockRecord, hr, editAll([{ field: "cvReceived", value: "Yes" }])),
    ).rejects.toMatchObject({ status: 403 });
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it("rejects a stale version before writing", async () => {
    await expect(call(updateMongoMockField, hr, edit("emailSent", "Yes", 2))).rejects.toMatchObject(
      { status: 409 },
    );
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it("detects concurrent changes between read and write", async () => {
    db.updateOne.mockResolvedValue({ matchedCount: 0 });
    await expect(
      call(updateMongoMockRecord, hr, editAll([{ field: "emailSent", value: "Yes" }])),
    ).rejects.toMatchObject({ status: 409 });
    expect(db.logActivity).not.toHaveBeenCalled();
  });

  it("rejects duplicate field changes and attempts to mutate the record ID", async () => {
    await expect(
      call(
        updateMongoMockRecord,
        hr,
        editAll([
          { field: "emailSent", value: "Yes" },
          { field: "emailSent", value: "Not yet" },
        ]),
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(call(updateMongoMockField, admin, edit("id", "9"))).rejects.toMatchObject({
      status: 400,
    });
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it("rejects pending without a reason, then accepts a valid atomic outcome update", async () => {
    await expect(
      call(updateMongoMockRecord, hr, editAll([{ field: "status", value: "Pending" }])),
    ).rejects.toMatchObject({ status: 403 });
    expect(db.updateOne).not.toHaveBeenCalled();
    await expect(
      call(
        updateMongoMockRecord,
        hr,
        editAll([
          { field: "status", value: "Pending" },
          { field: "cancellationReason", value: "Awaiting confirmation" },
        ]),
      ),
    ).resolves.toEqual({ ok: true });
    expect(db.updateOne.mock.calls[0]?.[1].$set.cells.slice(12, 14)).toEqual([
      "Pending",
      "Awaiting confirmation",
    ]);
  });
});

describe("mock candidate imports and sharing handlers", () => {
  it("imports a legacy row with a collision under a fresh serial and never overwrites the existing person", async () => {
    const incoming = cells();
    incoming[1] = "Different candidate";
    incoming[2] = "9000000001";
    incoming[3] = "different@example.test";
    db.updateOne.mockResolvedValue({ upsertedCount: 1, matchedCount: 0 });
    await expect(call(importMongoMockRows, admin, { rows: [incoming] })).resolves.toMatchObject({
      inserted: 1,
      existing: 0,
      updated: 0,
      conflicts: 0,
      outcomes: [{ sourceSerial: "8", recordSerial: "9", status: "inserted" }],
    });
    expect(db.updateOne).toHaveBeenCalledWith(
      { _id: "Sheet9:9" },
      {
        $setOnInsert: expect.objectContaining({
          serial: "9",
          cells: expect.arrayContaining(["Different candidate"]),
        }),
      },
      { upsert: true },
    );
    expect(db.lockDelete).toHaveBeenCalled();
  });

  it("allocates a valid record serial for a new contact with no source serial", async () => {
    const incoming = cells();
    incoming[0] = "NA";
    incoming[1] = "Different candidate";
    incoming[2] = "9000000001";
    incoming[3] = "new@example.test";
    db.updateOne.mockResolvedValue({ upsertedCount: 1, matchedCount: 0 });
    await expect(call(importMongoMockRows, admin, { rows: [incoming] })).resolves.toMatchObject({
      inserted: 1,
      outcomes: [{ sourceSerial: "NA", recordSerial: "9", status: "inserted" }],
    });
    expect(db.updateOne).toHaveBeenCalledWith(
      { _id: "Sheet9:9" },
      { $setOnInsert: expect.objectContaining({ serial: "9", sourceSerial: "NA" }) },
      { upsert: true },
    );
  });

  it("matches the same contact even with another serial and fills only blank values with version protection", async () => {
    const incoming = cells();
    incoming[0] = "99";
    incoming[14] = "New feedback";
    incoming[15] = "Yes";
    incoming[16] = "";
    incoming[17] = "Yes";
    await expect(call(importMongoMockRows, admin, { rows: [incoming] })).resolves.toMatchObject({
      updated: 1,
      inserted: 0,
      outcomes: [{ sourceSerial: "99", recordSerial: "8", status: "updated" }],
    });
    expect(db.updateOne).toHaveBeenCalledWith(
      { _id: "Sheet9:8", version: 1 },
      {
        $set: expect.objectContaining({ cells: expect.arrayContaining(["New feedback", "Yes"]) }),
        $inc: { version: 1 },
      },
    );
  });

  it("preserves existing contact record on repeated import without writing", async () => {
    await expect(call(importMongoMockRows, admin, { rows: [cells()] })).resolves.toMatchObject({
      existing: 1,
      inserted: 0,
      updated: 0,
    });
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it("reports identity conflict instead of updating mismatched contact", async () => {
    const incoming = cells();
    incoming[2] = "9000000001";
    await expect(call(importMongoMockRows, admin, { rows: [incoming] })).resolves.toMatchObject({
      conflicts: 1,
      inserted: 0,
      updated: 0,
    });
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it("rejects concurrent imports while an active import holds the lock", async () => {
    db.lockUpdate.mockRejectedValue({ code: 11000 });
    await expect(call(importMongoMockRows, admin, { rows: [cells()] })).rejects.toMatchObject({
      status: 409,
    });
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it("assigns the next free serial when the sheet has no S.No", async () => {
    const missingSerial = cells();
    missingSerial[0] = "NA";
    await expect(
      call(importMongoMockRows, admin, { rows: [missingSerial] }),
    ).resolves.toEqual({ inserted: 1, existing: 0, updated: 0 });
    const update = db.bulkWrite.mock.calls[0]?.[0][0].updateOne;
    expect(update.filter).toEqual({ _id: "Sheet9:1" });
    expect(update.update.$setOnInsert.serial).toBe("1");
    expect(update.update.$setOnInsert.cells[0]).toBe("1");
  });

  it("updates existing records only when explicitly requested and preserves assignments", async () => {
    db.bulkWrite.mockResolvedValue({ upsertedCount: 0, matchedCount: 1 });
    await expect(
      call(importMongoMockRows, admin, { rows: [cells()], updateExisting: true }),
    ).resolves.toEqual({ inserted: 0, existing: 0, updated: 1 });
    const update = db.bulkWrite.mock.calls[0]?.[0][0].updateOne;
    expect(update.filter).toEqual({ _id: "Sheet9:8" });
    expect(update.upsert).toBeUndefined();
    expect(update.update.$set.cells).toHaveLength(18);
    expect(update.update.$set.serial).toBe("8");
    expect(update.update.$inc).toEqual({ version: 1 });
    expect(update.update.$set.assignments).toBeUndefined();
  });

  it("rejects duplicate serials and non-admin imports", async () => {
    await expect(
      call(importMongoMockRows, admin, { rows: [cells(), cells()] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(call(importMongoMockRows, hr, { rows: [cells()] })).rejects.toMatchObject({
      status: 403,
    });
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it("serializes only permitted candidates and does not expose other recipients", async () => {
    const other = { ...assignment("edit"), userId: outsider.id, name: "Other employee" };
    const mixed = record([assignment("edit"), other]);
    const privateRecord = { ...record([other]), _id: "Sheet9:9", serial: "9" };
    db.toArray.mockResolvedValue([mixed, privateRecord]);
    const result = (await call(listSharedMockCandidates, hr)) as {
      records: { recordId: string; assignments: MockAssignment[]; editableFields: string[] }[];
    };
    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.recordId).toBe("Sheet9:8");
    expect(result.records[0]?.assignments).toEqual([assignment("edit")]);
    expect(result.records[0]?.editableFields).toContain("emailSent");
    expect(result.records[0]?.editableFields).toContain("cvReceived");
  });

  it("returns no editable fields to a Viewer", async () => {
    db.toArray.mockResolvedValue([record([assignment("view")])]);
    const result = (await call(listMongoMockRows, hr)) as {
      records: { recordAccess: string; editableFields: string[] }[];
    };
    expect(result.records[0]?.recordAccess).toBe("view");
    expect(result.records[0]?.editableFields).toEqual([]);
  });

  it("allows only admins to share and prevents duplicate recipients", async () => {
    const data = {
      recordId: "Sheet9:8",
      version: 1,
      recipients: [{ userId: hr.id, permission: "edit" }],
      message: "",
    };
    await expect(call(assignMongoMockCandidate, hr, data)).rejects.toMatchObject({ status: 403 });
    await expect(
      call(assignMongoMockCandidate, admin, {
        ...data,
        recipients: [...data.recipients, ...data.recipients],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it("writes explicit grants with version protection and logs the assignment", async () => {
    db.toArray.mockResolvedValue([
      {
        _id: hr.id,
        fullName: hr.fullName,
        department: hr.department,
        role: "member",
        active: true,
      },
    ]);
    await expect(
      call(assignMongoMockCandidate, admin, {
        recordId: "Sheet9:8",
        version: 1,
        recipients: [{ userId: hr.id, permission: "view" }],
        message: "Please review",
      }),
    ).resolves.toEqual({ ok: true });
    const update = db.updateOne.mock.calls[0]?.[1];
    expect(update.$set.assignments).toEqual([
      expect.objectContaining({ userId: hr.id, permission: "view", message: "Please review" }),
    ]);
    expect(update.$inc).toEqual({ version: 1 });
    expect(db.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({ action: "mock_candidate_assigned" }),
    );
  });
});
