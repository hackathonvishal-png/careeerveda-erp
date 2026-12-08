import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/auth/session-context";
import type { SessionUser } from "@/lib/backend/auth";
import { CustomersWorkspace } from "./CustomersWorkspace";
const api = vi.hoisted(() => ({ list: vi.fn(), students: vi.fn(), interviews: vi.fn() }));
vi.mock("@/lib/backend/students-mongo", () => ({
  listMongoStudents: api.list,
  importMongoStudents: api.students,
}));
vi.mock("@/lib/backend/mock-mongo", () => ({ importMongoMockRows: api.interviews }));
vi.mock("@/components/app/StudentProfile", () => ({ StudentProfile: () => null }));
vi.mock("@/components/app/StudentEnrollmentDialogs", () => ({
  StudentEnrollmentDialog: () => null,
  StudentDeleteDialog: () => null,
}));
const user: SessionUser = {
  id: "000000000000000000000001",
  fullName: "Test Admin",
  email: "admin@example.test",
  role: "admin",
  department: null,
  active: true,
  navPermissions: { shared: true, candidates: true, sheets: true },
};
const csv =
  "S.No,Name,Phn no,Email id,Course,Month,Calling date,Message,Calling status,calling remark,Booked Date,Time slot,Interview status,pending/cancellation reason,Rating,Feedback,Email Sent,Cv received\nNA,Synthetic student,9000000000,student@example.test,Product Management,June,01/12/2026,,booked,,08/12/2026,04:30:00,done,,8/10,Feedback,Sent,";
const clients: QueryClient[] = [];
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <SessionProvider value={user}>
        <CustomersWorkspace />
      </SessionProvider>
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText("Paste student CSV or TSV"), { target: { value: csv } });
}
beforeEach(() => {
  vi.resetAllMocks();
  api.list.mockResolvedValue({ students: [], generatedAt: "2026-12-08T00:00:00Z" });
  api.students.mockResolvedValue({ inserted: 1, existing: 0 });
  api.interviews.mockResolvedValue({
    inserted: 1,
    updated: 0,
    existing: 0,
    conflicts: 0,
    outcomes: [
      {
        sourceSerial: "NA",
        recordSerial: "501",
        status: "inserted",
        reason: "Missing source serial; new record serial allocated.",
        warnings: [],
      },
    ],
  });
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((c) => c.clear());
});
describe("smart import destination selection", () => {
  it("detects an 18-column file and imports both data types only when explicitly selected", async () => {
    mount();
    expect(screen.getByText("Detected: Sheet9 mock interview template")).toBeInTheDocument();
    expect(api.students).not.toHaveBeenCalled();
    expect(api.interviews).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Import students + mock interviews" }));
    await waitFor(() =>
      expect(api.students).toHaveBeenCalledWith({
        data: {
          rows: [
            {
              name: "Synthetic student",
              email: "student@example.test",
              phone: "9000000000",
              course: "Product Management",
              month: "June",
            },
          ],
        },
      }),
    );
    await waitFor(() =>
      expect(api.interviews).toHaveBeenCalledWith({
        data: {
          rows: [
            [
              "",
              "Synthetic student",
              "9000000000",
              "student@example.test",
              "Product Management",
              "June",
              "01/12/2026",
              "",
              "booked",
              "",
              "08/12/2026",
              "04:30:00",
              "done",
              "",
              "Feedback",
              "",
              "8/10",
              "Sent",
            ],
          ],
        },
      }),
    );
    expect(
      await screen.findByText("Missing source serial; new record serial allocated."),
    ).toBeInTheDocument();
  });
  it("imports only enrollments when the user chooses that destination", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Import enrollments only" }));
    expect(await screen.findByText(/1 student enrollments confirmed/)).toBeInTheDocument();
    expect(api.students).toHaveBeenCalledTimes(1);
    expect(api.interviews).not.toHaveBeenCalled();
  });
});
