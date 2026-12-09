import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireAuth, requireSessionProfile, type SessionUser, type UserDoc } from "./auth";
import { assertAdmin } from "./guards";
import { mockSheetAccess } from "./mock-access";
import { requireSameOrigin, withSecurity, AppError } from "./security";
import { getCollection, parseObjectId } from "./mongo";
import { logActivity } from "./activity";
import { parseMockSheet, SHEET9_HEADERS, resolveMockColumn, summarizeMockRecords, isMissingMockValue, padMockCells, isMockTrackingField, validMockTrackingUpdate, validMockCallingStatus, normalizeMockCallingStatus, type MockField } from "@/lib/mock-sheet";
import { mergeMockAssignments, mockCandidateAccess, mockWorkflowError, maskMockCells, canEditMockField, type MockAssignment } from "@/lib/mock-workflow";
import { readMongoStudentContacts } from "./students-mongo";
import { buildStudentContactIndex, findStudentEmail, type StudentContactIndex } from "@/lib/student-contact-lookup";
import { validateMockImportRow } from "@/lib/mock-import";
import { planMockCandidateImport, type ImportOutcome } from "@/lib/mock-import-identity";
type Context={user?:SessionUser;userId?:string};
type Doc={_id:string;serial:string;sourceSerial?:string;cells:string[];version:number;updatedAt:Date;updatedBy:string;assignments?:MockAssignment[]};
const collection=()=>getCollection<Doc>("crm_mock_interviews");
const headers=[...SHEET9_HEADERS];
const dataset="Sheet9";
export const importMongoMockRows=createServerFn({method:"POST"}).middleware([requireAuth,requireSameOrigin]).validator(z.object({rows:z.array(z.array(z.string().max(2000)).min(16).max(18)).min(1).max(100),updateExisting:z.boolean().optional().default(false)})).handler(withSecurity(async ({context,data}:{context:Context;data:{rows:string[][];updateExisting?:boolean}})=>{
 const profile=await requireSessionProfile(context);assertAdmin(profile);
 const seen=new Set<string>();
 for(const [index,input] of data.rows.entries()){
  const cells=padMockCells(input.map(v=>v.trim()));
  try{validateMockImportRow(cells,index+1);}catch(error){throw new AppError(error instanceof Error?error.message:"Invalid candidate row",400);}
  const serial=cells[0]!;
  if(!isMissingMockValue(serial)){if(seen.has(serial))throw new AppError("Duplicate serial number in import batch: "+serial,400);seen.add(serial);}
 }
 // Serialize imports across server instances, but not employee edits. Existing
 // records are updated using their version so concurrent edits cannot be lost.
 const locks=await getCollection<{_id:string;owner:string;expiresAt:Date}>("crm_mock_import_locks");
 const {randomUUID}=await import("node:crypto");
 const owner=randomUUID(),now=new Date();
 try{
  await locks.updateOne({_id:dataset,expiresAt:{$lte:now}},{$set:{owner,expiresAt:new Date(now.getTime()+120000)}},{upsert:true});
 }catch(error){
  if(typeof error==="object"&&error!==null&&"code" in error&&error.code===11000)throw new AppError("Another candidate import is running. Retry shortly.",409);
  throw error;
 }
 try{
  const col=await collection();
  const docs=await col.find({}).limit(5001).toArray();
  if(docs.length>5000)throw new AppError("Dataset exceeds import limit; administrator review required",400);
  const updateExisting=data.updateExisting===true;
  const outcomes:ImportOutcome[]=[];
  for(const input of data.rows){
   const plan=planMockCandidateImport(input,docs,{overwrite:updateExisting});
   const result=plan.outcome;
   if(result.status==="inserted"&&plan.cells&&result.recordSerial){
    if(docs.length>=5000){outcomes.push({...result,status:"conflict",reason:"Candidate limit reached; server pagination is required."});continue;}
    const doc:Doc={_id:dataset+":"+result.recordSerial,serial:result.recordSerial,sourceSerial:result.sourceSerial,cells:plan.cells,version:1,updatedAt:new Date(),updatedBy:profile.id};
    // Do not overwrite a document even if a legacy importer races this import.
    const write=await col.updateOne({_id:doc._id},{$setOnInsert:doc},{upsert:true});
    if(write.upsertedCount!==1){outcomes.push({...result,status:"conflict",reason:"Record was inserted concurrently. Retry the import."});continue;}
    docs.push(doc);
   }else if(result.status==="updated"&&plan.cells&&plan.existingId){
    const doc=docs.find(d=>d._id===plan.existingId)!;
    const write=await col.updateOne({_id:doc._id,version:doc.version},{$set:{cells:plan.cells,updatedAt:new Date(),updatedBy:profile.id},$inc:{version:1}});
    if(write.matchedCount!==1){outcomes.push({...result,status:"conflict",reason:"Candidate changed during import. Retry after reviewing."});continue;}
    doc.cells=plan.cells;doc.version++;
   }
   outcomes.push(result);
  }
  const counts={inserted:outcomes.filter(r=>r.status==="inserted").length,updated:outcomes.filter(r=>r.status==="updated").length,existing:outcomes.filter(r=>r.status==="existing").length,conflicts:outcomes.filter(r=>r.status==="conflict").length};
  await logActivity({actorId:profile.id,action:"mock_mongo_import",entityType:"mock_interviews",entityId:dataset,details:{...counts,updateExisting}});
  return {...counts,outcomes};
 }finally{
  await locks.deleteOne({_id:dataset,owner});
 }
}));
let studentContactCache:{value:StudentContactIndex;expiresAt:number}|undefined;
async function loadStudentContactIndex(){
 const now=Date.now();
 if(studentContactCache&&studentContactCache.expiresAt>now)return studentContactCache.value;
 try{
  const value=buildStudentContactIndex(await readMongoStudentContacts());
  studentContactCache={value,expiresAt:now+60_000};
  return value;
 }catch(error){
  console.warn("[student contact index]",error instanceof Error?error.name:"UnknownError");
  return studentContactCache?.value??buildStudentContactIndex([]);
 }
}
/** Fill an empty candidate email from the matching student register entry (never overwrites). */
function withStudentEmails(docs:Doc[],index:StudentContactIndex){
 const nameColumn=resolveMockColumn(headers,"name"),emailColumn=resolveMockColumn(headers,"email"),phoneColumn=resolveMockColumn(headers,"phone");
 if(emailColumn<1)return docs;
 return docs.map(doc=>{
  const current=doc.cells[emailColumn]??"";
  if(!isMissingMockValue(current))return doc;
  const email=findStudentEmail({name:doc.cells[nameColumn]??"",phone:doc.cells[phoneColumn]??"",email:current},index);
  if(!email)return doc;
  const cells=[...doc.cells];cells[emailColumn]=email;
  return {...doc,cells};
 });
}
function serializeRows(docs:Doc[],profile:SessionUser,sheetAccess:"admin"|"edit"|"view"|"none",sharedOnly=false){
 const records=docs.sort((a,b)=>Number(a.serial)-Number(b.serial)).flatMap(doc=>{
   const access=mockCandidateAccess(profile,doc.assignments??[],sheetAccess,sharedOnly);
   if(access==="none")return [];
   // Match by user ID; department metadata can drift after profile changes.
   const assignments:MockAssignment[]=(doc.assignments??[]).filter(a=>profile.role==="admin"||a.userId===profile.id);
   const visibleCells=maskMockCells(profile,padMockCells(doc.cells),assignments,access);
   return parseMockSheet(dataset,[headers,visibleCells]).records.map(record=>({...record,editableFields:record.editableFields.filter(field=>canEditMockField(profile,assignments,field,access)),recordId:doc._id,version:doc.version,rowNumber:Number(doc.serial)+1,sourceVersion:"",assignments,recordAccess:access}));
 });
 return {access:sheetAccess,records,summary:summarizeMockRecords(records),generatedAt:new Date().toISOString()};
}
export const listMongoMockRows=createServerFn({method:"GET"}).middleware([requireAuth]).handler(withSecurity(async ({context}:{context:Context})=>{
 const profile=await requireSessionProfile(context);
 const access=await mockSheetAccess(profile);
 // Whole-sheet grant gives access to all rows; otherwise only explicitly shared rows.
 const filter=profile.role==="admin"||access==="edit"||access==="view"?{}:{assignments:{$elemMatch:{userId:profile.id,permission:{$in:["view","edit"]}}}};
 const docs=await (await collection()).find(filter).sort({_id:1}).limit(5001).toArray();
 if(docs.length>5000)throw new AppError("Dataset exceeds dashboard limit; server pagination required",400);
 const contactIndex=await loadStudentContactIndex();
 return serializeRows(withStudentEmails(docs,contactIndex),profile,access);
}));
export const listSharedMockCandidates=createServerFn({method:"GET"}).middleware([requireAuth]).handler(withSecurity(async ({context}:{context:Context})=>{
 const profile=await requireSessionProfile(context);
 if(!profile.active)throw new AppError("Forbidden",403);
 const sheetAccess=await mockSheetAccess(profile);
 const hasSheet=sheetAccess==="admin"||sheetAccess==="edit"||sheetAccess==="view";
 // Whole-sheet grant shows all rows; otherwise only rows explicitly shared with this user.
 const filter=hasSheet?{}:{assignments:{$elemMatch:{userId:profile.id,permission:{$in:["view","edit"]}}}};
 const docs=await (await collection()).find(filter).sort({_id:1}).limit(5001).toArray();
 if(docs.length>5000)throw new AppError("Shared dataset exceeds dashboard limit",400);
 const contactIndex=await loadStudentContactIndex();
 return serializeRows(withStudentEmails(docs,contactIndex),profile,sheetAccess,true);
}));
async function getEditableCandidate(profile:SessionUser,recordId:string,version:number){
 const col=await collection();
 const sheetAccess=await mockSheetAccess(profile);
 const hasSheet=sheetAccess==="admin"||sheetAccess==="edit"||sheetAccess==="view";
 // Whole-sheet grant can access any row; otherwise require an explicit assignment.
 const doc=await col.findOne({_id:recordId,...(profile.role==="admin"||hasSheet?{}:{assignments:{$elemMatch:{userId:profile.id}}})});
 const access=mockCandidateAccess(profile,doc?.assignments??[],sheetAccess);
 if(!doc||(access!=="admin"&&access!=="edit"))throw new AppError("Forbidden: Candidate edit access required",403);
 if(doc.version!==version)throw new AppError("Record changed; refresh before editing",409);
 return {col,doc,access};
}
export const updateMongoMockField=createServerFn({method:"POST"}).middleware([requireAuth,requireSameOrigin]).validator(z.object({recordId:z.string().regex(/^Sheet9:[1-9][0-9]{0,8}$/),version:z.number().int().positive(),field:z.string().max(40),value:z.string().max(2000)})).handler(withSecurity(async ({context,data}:{context:Context;data:{recordId:string;version:number;field:string;value:string}})=>{
 const profile=await requireSessionProfile(context);
 if(!Object.prototype.hasOwnProperty.call({name:1,phone:1,email:1,course:1,month:1,callingDate:1,message:1,callingStatus:1,callingRemark:1,date:1,timeSlot:1,status:1,cancellationReason:1,feedback:1,cvReceived:1,score:1,emailSent:1},data.field))throw new AppError("Field is not editable",400);
 const column=resolveMockColumn(headers,data.field as MockField);
 if(column<1)throw new AppError("Field is not editable",400);
 const {col,doc,access}=await getEditableCandidate(profile,data.recordId,data.version);
 if(isMockTrackingField(data.field)&&!validMockTrackingUpdate(data.value))throw new AppError("Select Yes or Not yet",400);
 if(data.field==="callingStatus"&&!validMockCallingStatus(data.value))throw new AppError("Select a valid calling status",400);
 const cells=padMockCells(doc.cells);cells[column]=data.field==="callingStatus"?normalizeMockCallingStatus(data.value):/^(na|n\/a)$/i.test(data.value.trim())?"":data.value.trim();

 const workflowError=mockWorkflowError(profile,doc.assignments??[],doc.cells[12]??"",cells[12]??"",[data.field as MockField],cells[13]??"",access);
 if(workflowError)throw new AppError(workflowError,403);
 if(!parseMockSheet(dataset,[headers,cells]).records.length)throw new AppError("Keep at least one candidate identity field",400);
 const result=await col.updateOne({_id:doc._id,version:doc.version},{$set:{cells,updatedAt:new Date(),updatedBy:profile.id},$inc:{version:1}});
 if(!result.matchedCount)throw new AppError("Record changed; refresh before editing",409);
 await logActivity({actorId:profile.id,action:"mock_mongo_edit",entityType:"mock_interviews",entityId:doc._id,details:{field:data.field}});
 return {ok:true};
}));

const editableFields=["name","phone","email","course","month","callingDate","message","callingStatus","callingRemark","date","timeSlot","status","cancellationReason","feedback","cvReceived","score","emailSent"] as const;
export const updateMongoMockRecord=createServerFn({method:"POST"}).middleware([requireAuth,requireSameOrigin]).validator(z.object({
 recordId:z.string().regex(/^Sheet9:[1-9][0-9]{0,8}$/),version:z.number().int().positive(),
 changes:z.array(z.object({field:z.enum(editableFields),value:z.string().max(2000)})).min(1).max(17)
})).handler(withSecurity(async ({context,data}:{context:Context;data:{recordId:string;version:number;changes:{field:typeof editableFields[number];value:string}[]}})=>{
 const profile=await requireSessionProfile(context);
 const {col,doc,access}=await getEditableCandidate(profile,data.recordId,data.version);
 const cells=padMockCells(doc.cells);
 const seen=new Set<string>();
 for(const change of data.changes){
   if(seen.has(change.field))throw new AppError("Duplicate field",400);
   seen.add(change.field);
   if(isMockTrackingField(change.field)&&!validMockTrackingUpdate(change.value))throw new AppError("Select Yes or Not yet",400);
   if(change.field==="callingStatus"&&!validMockCallingStatus(change.value))throw new AppError("Select a valid calling status",400);
   const index=resolveMockColumn(headers,change.field);
   if(index<1)throw new AppError("Invalid editable column",400);
   cells[index]=change.field==="callingStatus"?normalizeMockCallingStatus(change.value):/^(na|n\/a)$/i.test(change.value.trim())?"":change.value.trim();
 }
 const workflowError=mockWorkflowError(profile,doc.assignments??[],doc.cells[12]??"",cells[12]??"",[...seen] as MockField[],cells[13]??"",access);
 if(workflowError)throw new AppError(workflowError,403);
 if(!parseMockSheet(dataset,[headers,cells]).records.length)throw new AppError("Keep at least one candidate identity field",400);
 const result=await col.updateOne({_id:doc._id,version:doc.version},{$set:{cells,updatedAt:new Date(),updatedBy:profile.id},$inc:{version:1}});
 if(!result.matchedCount)throw new AppError("Record changed; refresh and reopen the editor",409);
 await logActivity({actorId:profile.id,action:"mock_mongo_edit",entityType:"mock_interviews",entityId:doc._id,details:{fields:[...seen]}});
 return {ok:true};
}));

const assignmentSchema=z.object({
 recordId:z.string().regex(/^Sheet9:[1-9][0-9]{0,8}$/),
 version:z.number().int().positive(),
 recipients:z.array(z.object({userId:z.string().regex(/^[a-f0-9]{24}$/),permission:z.enum(["view","edit"])})).max(100),
 message:z.string().trim().max(2000).default("")
});
export const assignMongoMockCandidate=createServerFn({method:"POST"}).middleware([requireAuth,requireSameOrigin]).validator(assignmentSchema).handler(withSecurity(async ({context,data}:{context:Context;data:z.infer<typeof assignmentSchema>})=>{
 const profile=await requireSessionProfile(context);assertAdmin(profile);
 const userIds=data.recipients.map(r=>r.userId);
 if(new Set(userIds).size!==userIds.length)throw new AppError("Duplicate employee selection",400);
 if(data.message&&!userIds.length)throw new AppError("Select at least one employee to send instructions",400);
 const col=await collection();
 const doc=await col.findOne({_id:data.recordId,version:data.version});
 if(!doc)throw new AppError("Record changed; refresh before assigning",409);
 const ids=await Promise.all(userIds.map(id=>parseObjectId(id)));
 const validIds=ids.filter((id):id is NonNullable<typeof id>=>Boolean(id));
 const users=await (await getCollection<UserDoc>("users")).find({_id:{$in:validIds},active:{$ne:false},role:"member"},{projection:{fullName:1,department:1,role:1,active:1}}).toArray();
 if(users.length!==userIds.length)throw new AppError("Select only active employees",400);
 const eligible:Pick<MockAssignment,"userId"|"name"|"department">[]=users.map(u=>({userId:String(u._id),name:u.fullName,department:u.department??null}));
 const permissions=Object.fromEntries(data.recipients.map(r=>[r.userId,r.permission]));
 let assignments:MockAssignment[];
 try{assignments=mergeMockAssignments(doc.assignments??[],userIds,eligible,data.message,profile.id,new Date().toISOString(),permissions);}
 catch(error){throw new AppError(error instanceof Error?error.message:"Invalid assignment",400);}
 const result=await col.updateOne({_id:doc._id,version:doc.version},{$set:{assignments,updatedAt:new Date(),updatedBy:profile.id},$inc:{version:1}});
 if(!result.matchedCount)throw new AppError("Record changed; refresh before assigning",409);
 await logActivity({actorId:profile.id,action:"mock_candidate_assigned",entityType:"mock_interviews",entityId:doc._id,details:{recipients:data.recipients,removedIds:(doc.assignments??[]).filter(a=>!userIds.includes(a.userId)).map(a=>a.userId),hasMessage:Boolean(data.message)}});
 return {ok:true};
}));
