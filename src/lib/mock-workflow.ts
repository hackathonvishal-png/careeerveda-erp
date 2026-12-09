import type { MockField } from "./mock-sheet";

export type WorkflowDepartment="HR"|"Backend";
export type MockAssignment={userId:string;name:string;department:string|null;permission?:"view"|"edit";assignedBy:string;assignedAt:string;message?:string;messageUpdatedAt?:string;messageUpdatedBy?:string};
export const MOCK_OUTCOMES=["Done","Pending","Cancelled"] as const;
type Actor={id:string;role:string;department:string|null};
const statusKey=(value:string)=>value.trim().toLowerCase();
const cancelled=(value:string)=>["cancelled","canceled"].includes(statusKey(value));
/** The browser and server use the same field policy; row access is checked separately. */
export function canEditMockField(actor:Actor,assignments:MockAssignment[],field:MockField,recordAccess?:"admin"|"edit"|"view"|"none"):boolean {
 if(field==="id")return false;
 if(actor.role==="admin"||recordAccess==="admin")return true;
 // Match by user ID. Department is metadata and may drift after profile edits.
 const own=assignments.find(a=>a.userId===actor.id);
 const explicit=own?.permission;
 // Explicit per-row permission takes precedence.
 if(explicit==="view")return false;
 if(explicit==="edit")return true;
 // Whole-sheet grant (admin "Share whole sheet") allows full edits.
 if(recordAccess==="edit")return true;
 if(recordAccess==="view")return false;
 if(!own)return false;
 // Legacy assignment (no explicit permission) retains original department-specific restrictions.
 if(["name","email","phone","course","month"].includes(field))return false;
 if(actor.department!=="HR"&&actor.department!=="Backend")return false;
 if(["callingDate","message","callingStatus","callingRemark","whatsappStatus","emailSent"].includes(field))return actor.department==="Backend";
 if(["date","timeSlot"].includes(field))return true;
 if(field==="status"||field==="cancellationReason")return true;
 return actor.department==="HR"&&["feedback","cvReceived","score"].includes(field);
}
/** Mask private department notes before parsing or serializing candidate records.
 * An explicitly shared record is returned in full so the recipient can see the
 * details they were given. */
export function maskMockCells(actor:Actor,cells:string[],assignments:MockAssignment[]=[],recordAccess?:"admin"|"edit"|"view"|"none"):string[]{
 const result=[...cells];
 if(actor.role==="admin"||recordAccess==="admin")return result;
 // Whole-sheet or explicit per-row share: show full record.
 if(recordAccess==="edit"||recordAccess==="view")return result;
 if(assignments.some(a=>a.userId===actor.id&&a.permission))return result;
 if(actor.department!=="Backend")for(const index of [6,7,8,9,17])if(index<result.length)result[index]="";
 if(actor.department!=="HR")for(const index of [14,15,16])result[index]="";
 return result;
}
export function mockWorkflowError(actor:Actor,assignments:MockAssignment[],beforeStatus:string,afterStatus:string,changes:MockField[],reason:string,recordAccess?:"admin"|"edit"|"view"|"none"):string|null{
  if(changes.some(field=>!canEditMockField(actor,assignments,field,recordAccess)))return "You do not have permission to edit this field.";
  if(actor.role==="admin")return null;
  // Whole-sheet editor (no explicit per-row restriction) can save without legacy outcome gating.
  const assigned=assignments.find(a=>a.userId===actor.id);
  const explicitEdit=assigned?.permission==="edit";
  if(!explicitEdit&&recordAccess==="edit")return null;
  const protectedFields=changes.filter(field=>["status","cancellationReason","feedback","cvReceived"].includes(field));
  if(!protectedFields.length)return null;
  if(!assigned)return "Assign this candidate to your account before updating interview outcomes.";
  const hr=actor.department==="HR";
  const backend=actor.department==="Backend";
  if(!explicitEdit){
    if(!hr&&!backend)return "Interview outcomes require an assigned HR or Backend member.";
    if(protectedFields.some(field=>field==="feedback"||field==="cvReceived")&&!hr)return "Interview feedback and CV status are managed by HR.";
  }
  if(protectedFields.includes("status")){
    const next=statusKey(afterStatus);
    if(!MOCK_OUTCOMES.some(value=>statusKey(value)===next))return "Select a valid interview outcome.";
    if(!explicitEdit){
      if(cancelled(afterStatus)&&!backend)return "Only the assigned Backend member can cancel this interview.";
      if(!cancelled(afterStatus)&&!hr)return "Only the assigned HR member can record a non-cancelled interview outcome.";
      if(cancelled(beforeStatus)&&!cancelled(afterStatus))return "Ask an admin to reopen a cancelled interview.";
    }
  }
  if(protectedFields.includes("cancellationReason")){
    if(!explicitEdit&&(cancelled(afterStatus)?!backend:!hr))return cancelled(afterStatus)?"Cancellation reason must be entered by assigned Backend.":"Pending reason must be entered by assigned HR.";
    if(!cancelled(afterStatus)&&statusKey(afterStatus)!=="pending"&&reason.trim())return "Set the interview status to Pending or Cancelled before entering a reason.";
  }
  if((protectedFields.includes("status")||protectedFields.includes("cancellationReason"))&&(cancelled(afterStatus)||statusKey(afterStatus)==="pending")){
    if(!reason.trim()||/^(na|n\/a|[-—–])$/i.test(reason.trim()))return "Enter the pending or cancellation reason together with the status.";
    if(protectedFields.includes("status")&&statusKey(beforeStatus)!==statusKey(afterStatus)&&!protectedFields.includes("cancellationReason"))return "Enter a new reason for this changed outcome using Edit record.";
  }
  return null;
}

/** Retain selected assignments, add new recipients and update instructions only
 * when a nonblank message is supplied. Unselected recipients are removed. */
export function mergeMockAssignments(
  previous:MockAssignment[],
  selectedIds:string[],
  eligible:Pick<MockAssignment,"userId"|"name"|"department">[],
  message:string,
  actorId:string,
  now:string,
  permissions?:Record<string,"view"|"edit">,
):MockAssignment[]{
  const old=new Map(previous.map(a=>[a.userId,a]));
  const available=new Map(eligible.map(a=>[a.userId,a]));
  const note=message.trim();
  return [...new Set(selectedIds)].map(id=>{
    const existing=old.get(id);
    const member=available.get(id);
    if(!member&&(!existing||note))throw new Error("Each new or messaged recipient must be an active eligible employee.");
    const assignment:MockAssignment=existing?{...existing,...(member??{})}:{...member!,assignedBy:actorId,assignedAt:now};
    if(permissions?.[id])assignment.permission=permissions[id];
    return note?{...assignment,message:note,messageUpdatedAt:now,messageUpdatedBy:actorId}:assignment;
  });
}

/** Whole-sheet grants (from admin "Share whole sheet") give access to all rows.
 * Explicit per-row permission takes precedence when set; otherwise whole-sheet grant applies. */
export function mockCandidateAccess(actor:Actor & {active?:boolean},assignments:MockAssignment[],sheetAccess:"admin"|"edit"|"view"|"none",_sharedOnly=false):"admin"|"edit"|"view"|"none"{
  if(actor.active===false)return "none";
  if(actor.role==="admin")return "admin";
  // Match by user ID; department is not a stable authorization key.
  const assignment=assignments.find(a=>a.userId===actor.id);
  const permission=assignment?.permission;
  if(permission==="view"||permission==="edit")return permission;
  // Whole-sheet grant gives access to every row.
  if(sheetAccess==="edit"||sheetAccess==="view")return sheetAccess;
  return "none";
}
