import {describe,it,expect} from "vitest";
import {canEditMockField,maskMockCells,mockCandidateAccess,mockWorkflowError,type MockAssignment} from "./mock-workflow";
import {memberPassword} from "./member-password";
const hr={id:"hr1",role:"member",department:"HR",active:true};
const backend={id:"be1",role:"member",department:"Backend",active:true};
const admin={id:"a1",role:"admin",department:null,active:true};
const grants:MockAssignment[]=[{userId:"hr1",name:"HR",department:"HR",permission:"edit",assignedBy:"a1",assignedAt:"2026-01-01"},{userId:"be1",name:"Backend",department:"Backend",permission:"edit",assignedBy:"a1",assignedAt:"2026-01-01"}];
const legacy:MockAssignment[]=[{userId:"hr1",name:"HR",department:"HR",assignedBy:"a1",assignedAt:"2026-01-01"},{userId:"be1",name:"Backend",department:"Backend",assignedBy:"a1",assignedAt:"2026-01-01"}];
describe("privacy and field authorization",()=>{
 it("denies unrelated users and inactive recipients",()=>{
  expect(mockCandidateAccess({...hr,id:"unrelated"},grants,"none",true)).toBe("none");
  // Whole-sheet grant gives access to all rows (admin share-whole-sheet).
  expect(mockCandidateAccess({...hr,id:"unrelated"},grants,"edit")).toBe("edit");
  // Whole-sheet view grant gives access to all rows.
  expect(mockCandidateAccess(hr,[],"view")).toBe("view");
  // Department metadata may drift after profile edits; share is keyed by user ID.
  expect(mockCandidateAccess({...hr,department:"Backend"},grants,"edit")).toBe("edit");
  expect(mockCandidateAccess(hr,[{...grants[0]!,permission:"view"}],"edit")).toBe("view");
  expect(mockCandidateAccess({...hr,active:false},grants,"edit")).toBe("none");
 });
 it("keeps identity fields admin-only for legacy assignments and separates department edits",()=>{
  expect(canEditMockField(hr,legacy,"email")).toBe(false);
  expect(canEditMockField(backend,legacy,"name")).toBe(false);
  expect(canEditMockField(admin,legacy,"email")).toBe(true);
  expect(canEditMockField(hr,legacy,"callingRemark")).toBe(false);
  expect(canEditMockField(backend,legacy,"callingRemark")).toBe(true);
  expect(canEditMockField(hr,legacy,"feedback")).toBe(true);
  expect(canEditMockField(backend,legacy,"feedback")).toBe(false);
  expect(canEditMockField(hr,legacy,"score")).toBe(true);
  expect(canEditMockField(backend,legacy,"score")).toBe(false);
  expect(mockWorkflowError(hr,legacy,"Scheduled","Scheduled",["callingRemark"],"")).not.toBeNull();
  expect(mockWorkflowError(backend,legacy,"Scheduled","Scheduled",["email"],"")).not.toBeNull();
 });
 it("lets an explicit per-candidate Editor edit identity and perform every workflow activity",()=>{
  const shared:MockAssignment[]=[{userId:"be1",name:"Backend",department:"Backend",permission:"edit",assignedBy:"a1",assignedAt:"2026-01-01"}];
  const row=Array.from({length:17},(_,i)=>"field"+i);
  expect(canEditMockField(backend,shared,"callingRemark")).toBe(true);
  expect(canEditMockField(backend,shared,"feedback")).toBe(true);
  expect(canEditMockField(backend,shared,"cvReceived")).toBe(true);
  expect(canEditMockField(backend,shared,"score")).toBe(true);
  expect(canEditMockField(backend,shared,"status")).toBe(true);
  expect(canEditMockField(backend,shared,"cancellationReason")).toBe(true);
  expect(canEditMockField(backend,shared,"date")).toBe(true);
  expect(canEditMockField(backend,shared,"timeSlot")).toBe(true);
  expect(canEditMockField(backend,shared,"name")).toBe(true);
  expect(canEditMockField(backend,[{...shared[0]!,permission:"view"}],"score")).toBe(false);
  expect(maskMockCells(backend,row,shared)).toEqual(row);
  expect(mockWorkflowError(backend,shared,"Scheduled","Done",["status"],"")).toBeNull();
  expect(mockWorkflowError(backend,[{...shared[0]!,permission:"view"}],"Scheduled","Done",["status"],"")).not.toBeNull();
  expect(mockWorkflowError(backend,shared,"Scheduled","Pending",["status","cancellationReason"],"")).not.toBeNull();
 });
 it("masks department fields before serializing and never mutates storage",()=>{
  const row=Array.from({length:17},(_,i)=>"field"+i);
  expect(maskMockCells(hr,row)[9]).toBe("");
  expect(maskMockCells(hr,row)[14]).toBe("field14");
  expect(maskMockCells(hr,row)[16]).toBe("field16");
  expect(maskMockCells(backend,row)[14]).toBe("");
  expect(maskMockCells(backend,row)[16]).toBe("");
  expect(maskMockCells(backend,row)[9]).toBe("field9");
  expect(maskMockCells(admin,row)).toEqual(row);
  expect(row[14]).toBe("field14");
 });
 it("enforces password length and bcrypt byte bounds",()=>{
  expect(memberPassword.safeParse("Abc123").success).toBe(false);
  expect(memberPassword.safeParse("Aa7!"+"é".repeat(36)).success).toBe(false);
  expect(memberPassword.safeParse("Aa7!some-long-password").success).toBe(true);
 });
});
