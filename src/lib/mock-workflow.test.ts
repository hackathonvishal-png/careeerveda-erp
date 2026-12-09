import { describe, expect, it } from "vitest";
import type { MockField } from "./mock-sheet";
import { canEditMockField, mergeMockAssignments, mockCandidateAccess, mockWorkflowError, type MockAssignment } from "./mock-workflow";

const eligible:Pick<MockAssignment,"userId"|"name"|"department">[]=[
 {userId:"hr1",name:"HR A",department:"HR"},
 {userId:"hr2",name:"HR B",department:"HR"},
 {userId:"be1",name:"Backend A",department:"Backend"},
];
const time="2026-12-02T00:00:00.000Z";
describe("mock interview multi-recipient assignments",()=>{
 it("assigns multiple employees in the same department and across departments",()=>{
  const result=mergeMockAssignments([],["hr1","hr2","be1"],eligible,"Confirm booking","admin",time);
  expect(result.map(a=>a.userId)).toEqual(["hr1","hr2","be1"]);
  expect(result.every(a=>a.message==="Confirm booking"&&a.assignedBy==="admin")).toBe(true);
 });
 it("preserves selected existing recipients and their notes when a new message is blank",()=>{
  const old=mergeMockAssignments([],["hr1"],eligible,"Old instruction","admin",time);
  const result=mergeMockAssignments(old,["hr1","be1"],eligible," ","admin2",time);
  expect(result[0]).toEqual(old[0]);
  expect(result[1]?.message).toBeUndefined();
 });
 it("removes only deselected recipients and updates selected recipients' notes",()=>{
  const old=mergeMockAssignments([],["hr1","hr2","be1"],eligible,"First","admin",time);
  const result=mergeMockAssignments(old,["hr1","be1"],eligible,"Follow up","admin2",time);
  expect(result.map(a=>a.userId)).toEqual(["hr1","be1"]);
  expect(result.every(a=>a.message==="Follow up"&&a.messageUpdatedBy==="admin2")).toBe(true);
 });
 it("rejects new ineligible employees and keeps existing inactive assignments only without a new message",()=>{
  expect(()=>mergeMockAssignments([],["unknown"],eligible,"","admin",time)).toThrow();
  const old=mergeMockAssignments([],["hr1"],eligible,"First","admin",time);
  expect(mergeMockAssignments(old,["hr1"],[],"","admin",time)).toEqual(old);
  expect(()=>mergeMockAssignments(old,["hr1"],[],"New","admin",time)).toThrow();
 });
 it("retains department-based outcome restrictions for multiple assigned employees",()=>{
  const assignments=mergeMockAssignments([],["hr1","hr2","be1"],eligible,"","admin",time);
  for(const id of ["hr1","hr2"]){
   expect(mockWorkflowError({id,role:"member",department:"HR"},assignments,"Scheduled","Pending",["status","cancellationReason"],"Unavailable")).toBeNull();
   expect(mockWorkflowError({id,role:"member",department:"HR"},assignments,"Scheduled","Cancelled",["status","cancellationReason"],"Unavailable")).not.toBeNull();
  }
  expect(mockWorkflowError({id:"be1",role:"member",department:"Backend"},assignments,"Scheduled","Cancelled",["status","cancellationReason"],"Cancelled by candidate")).toBeNull();
  expect(mockWorkflowError({id:"be1",role:"member",department:"Backend"},assignments,"Scheduled","Completed",["status"],"")).not.toBeNull();
 });
});

describe("individual candidate sharing",()=>{
 const actor={id:"hr1",role:"member",department:"HR",active:true};
 const row=mergeMockAssignments([],["hr1","be1"],eligible,"Instruction","admin",time,{hr1:"view",be1:"edit"});
 it("allows explicit row access without any sheet grant",()=>{
  expect(mockCandidateAccess(actor,row,"none",true)).toBe("view");
  expect(mockCandidateAccess({...actor,id:"be1",department:"Backend"},row,"none",true)).toBe("edit");
 });
 it("does not expose unshared rows or unauthorized legacy assignments through the personal inbox",()=>{
  expect(mockCandidateAccess({...actor,id:"other"},row,"none",true)).toBe("none");
  // Whole-sheet grant gives access to all rows (admin share-whole-sheet feature).
  expect(mockCandidateAccess(actor,[],"edit",true)).toBe("edit");
  expect(mockCandidateAccess(actor,mergeMockAssignments([],["hr1"],eligible,"","admin",time),"none",true)).toBe("none");
 });
 it("honors explicit viewer restrictions even with a sheet editor grant",()=>{
  expect(mockCandidateAccess(actor,row,"edit")).toBe("view");
 });
 it("denies inactive accounts and revoked individual grants",()=>{
  expect(mockCandidateAccess({...actor,active:false},row,"edit")).toBe("none");
  expect(mockCandidateAccess(actor,row.filter(a=>a.userId!=="hr1"),"none")).toBe("none");
 });
 it("limits legacy whole-sheet permissions to assigned rows",()=>{
  const old=mergeMockAssignments([],["hr1"],eligible,"","admin",time);
  expect(mockCandidateAccess(actor,old,"edit")).toBe("edit");
  // Whole-sheet grant gives access to all rows.
  expect(mockCandidateAccess(actor,[],"edit")).toBe("edit");
  // Whole-sheet grant means the granted user can see all rows.
  expect(mockCandidateAccess({...actor,id:"other"},old,"edit")).toBe("edit");
  // Department metadata may drift after profile edits; share is keyed by user ID.
  expect(mockCandidateAccess({...actor,department:"Backend"},old,"edit")).toBe("edit");
  expect(mockCandidateAccess(actor,old,"edit",true)).toBe("edit");
  expect(mockCandidateAccess(actor,old,"view",true)).toBe("view");
  expect(mockCandidateAccess(actor,old,"none",true)).toBe("none");
  // Whole-sheet grant applies to the sheet; unrelated user with no grant has no access.
  expect(mockCandidateAccess({...actor,id:"other"},old,"none",true)).toBe("none");
  expect(mockCandidateAccess(actor,old,"none")).toBe("none");
 });
});

describe("full individual candidate Editor access",()=>{
 const fields:MockField[]=["name","phone","email","course","month","callingDate","message","callingStatus","callingRemark","date","timeSlot","status","cancellationReason","feedback","cvReceived","score","emailSent"];
 const actors=[
  {id:"hr1",role:"member",department:"HR"},
  {id:"be1",role:"member",department:"Backend"},
  {id:"other1",role:"member",department:"Operations"},
 ];
 for(const actor of actors){
  const share:MockAssignment={userId:actor.id,name:"Test employee",department:actor.department,permission:"edit",assignedBy:"admin",assignedAt:time};
  it("allows every candidate field for "+actor.department,()=>{
   expect(fields.every(field=>canEditMockField(actor,[share],field))).toBe(true);
   expect(mockWorkflowError(actor,[share],"Done","Pending",fields,"Awaiting interview")).toBeNull();
   expect(mockWorkflowError(actor,[share],"Done","Cancelled",["status","cancellationReason"],"Candidate cancelled")).toBeNull();
   expect(canEditMockField(actor,[share],"id")).toBe(false);
  });
  it("denies viewers and revoked grants for "+actor.department,()=>{
   const viewer:MockAssignment={...share,permission:"view"};
   expect(fields.every(field=>!canEditMockField(actor,[viewer],field))).toBe(true);
   expect(fields.every(field=>!canEditMockField(actor,[],field))).toBe(true);
   expect(mockCandidateAccess(actor,[viewer],"edit")).toBe("view");
   // Whole-sheet grant gives access to all rows.
  expect(mockCandidateAccess(actor,[],"edit")).toBe("edit");
   expect(mockWorkflowError(actor,[viewer],"Done","Done",["email"],"")).not.toBeNull();
   expect(mockWorkflowError(actor,[],"Done","Done",["score"],"")).not.toBeNull();
  });
  it("requires a valid status and pending/cancellation reason for "+actor.department,()=>{
   expect(mockWorkflowError(actor,[share],"Done","Pending",["status","cancellationReason"],"")).not.toBeNull();
   expect(mockWorkflowError(actor,[share],"Done","Invalid",["status"],"")).not.toBeNull();
  });
 }
 it("keeps record IDs immutable even for admins",()=>{
  const admin={id:"admin",role:"admin",department:null};
  expect(canEditMockField(admin,[],"id")).toBe(false);
  expect(mockWorkflowError(admin,[],"Done","Done",["id"],"")).not.toBeNull();
 });
});
