import { useState, useEffect, useMemo } from "react";
import { candidateActivityScope } from "@/lib/crm-policy";
import { useSessionProfile } from "@/lib/auth/session-context";
import { MockSheetSharing } from "@/components/app/MockSheetSharing";
import { CalendarDays, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Database, FileUp, Filter, Pencil, RefreshCw, Search, Users, AlertCircle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { importMongoMockRows, listMongoMockRows, listSharedMockCandidates, updateMongoMockField, updateMongoMockRecord, assignMongoMockCandidate } from "@/lib/backend/mock-mongo";
import { listMockSheetRecipients } from "@/lib/backend/mock-access";
import { MOCK_OUTCOMES, canEditMockField, type MockAssignment } from "@/lib/mock-workflow";
import { SHEET9_HEADERS, MOCK_TRACKING_OPTIONS, MOCK_CALLING_STATUS_OPTIONS, isMockTrackingField } from "@/lib/mock-sheet";
import { displayMockValue, type MockRecord, type MockField } from "@/lib/mock-sheet";
import { prepareMockImport, decodeMockImport, mockImportBatches } from "@/lib/mock-import";
import { normalizeMockImportCells, type ImportOutcome } from "@/lib/mock-import-identity";
import { normalizeSheetText } from "@/lib/sheet-quality";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
type StoredRecord=MockRecord & {recordId:string;version:number;assignments:MockAssignment[];recordAccess:"admin"|"edit"|"view"|"none"};
const EMPTY_DATE_RANGES={callingFrom:"",callingTo:"",interviewFrom:"",interviewTo:""};
function isCalendarDate(value:string){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+"T00:00:00Z");
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
function choiceOptions(field:MockField):readonly string[]|null{
  if(field==="callingStatus")return MOCK_CALLING_STATUS_OPTIONS;
  if(isMockTrackingField(field))return MOCK_TRACKING_OPTIONS;
  return null;
}
function pickerKind(field:MockField){
  return field==="date"||field==="callingDate"?"date":field==="timeSlot"?"time":null;
}
function pickerValue(field:MockField,value:string){
  if(pickerKind(field)==="date")return isCalendarDate(value)?value:"";
  if(pickerKind(field)==="time")return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)?value:"";
  return value;
}
function pickerStoredValue(field:MockField,value:string){
  return field==="timeSlot"&&/^\d{2}:\d{2}$/.test(value)?value+":00":value;
}
function withinDateRange(value:string,from:string,to:string){
  if(!from&&!to)return true;
  return isCalendarDate(value)&&(!from||value>=from)&&(!to||value<=to);
}
export function AdminMockInterviews({mode="interviews"}:{mode?:"interviews"|"candidates"|"shared"}={}){
  const qc=useQueryClient();
  const profile=useSessionProfile();
  const scope=candidateActivityScope(profile);
  const isAdmin=profile.role==="admin"&&mode!=="shared";
  const [detailId,setDetailId]=useState<string|null>(null);
  const [assignment,setAssignment]=useState<StoredRecord|null>(null);
  const [selectedRecipients,setSelectedRecipients]=useState<string[]>([]);
  const [recipientPermissions,setRecipientPermissions]=useState<Record<string,"view"|"edit">>({});
  const [assignmentMessage,setAssignmentMessage]=useState("");
  const [recipientSearch,setRecipientSearch]=useState("");
  const [assignedOnly,setAssignedOnly]=useState(false);
  const [ownerFilter,setOwnerFilter]=useState("");
  const [view,setView]=useState<"directory"|"sheet">(mode==="interviews"?"sheet":"directory");
  const recipients=useQuery({queryKey:["mock-sheet-recipients",profile.id],queryFn:()=>listMockSheetRecipients(),enabled:isAdmin&&Boolean(assignment)});
  const assign=useMutation({mutationFn:()=>{
    if(!assignment)throw new Error("Select a candidate");
    return assignMongoMockCandidate({data:{recordId:assignment.recordId,version:assignment.version,recipients:selectedRecipients.map(userId=>({userId,permission:recipientPermissions[userId]??"view"})),message:assignmentMessage}});
  },onSuccess:async()=>{setAssignment(null);await qc.invalidateQueries({queryKey:["admin-mock-interviews"]});}});
  const explicitEditor=(r:StoredRecord)=>r.recordAccess==="admin"||r.recordAccess==="edit"||r.assignments.some(a=>a.userId===profile.id&&a.permission==="edit");
  function fieldAllowed(r:StoredRecord,field:MockField,status=r.status){
    if(r.recordAccess!=="admin"&&r.recordAccess!=="edit")return false;
    if(!canEditMockField(profile,r.assignments,field,r.recordAccess))return false;
    if(profile.role==="admin")return true;
    // Whole-sheet/per-row explicit editor can edit all allowed fields.
    if(r.recordAccess==="edit"||r.assignments.some(a=>a.userId===profile.id&&a.permission==="edit"))return true;
    if(!["status","cancellationReason","feedback","cvReceived"].includes(field))return true;
    if(!r.assignments.some(a=>a.userId===profile.id))return false;
    if(field==="status")return profile.department==="HR"||profile.department==="Backend";
    if(field==="cancellationReason")return /^cancelled$|^canceled$/i.test(status)?profile.department==="Backend":/^pending$/i.test(status)&&profile.department==="HR";
    return profile.department==="HR";
  }
  const [editing,setEditing]=useState<{record:StoredRecord;field:MockField;value:string}|null>(null);
  const [rowEdit,setRowEdit]=useState<{record:StoredRecord;values:Partial<Record<MockField,string>>}|null>(null);
  const fields=[["name","Name"],["phone","Phone"],["email","Email"],["course","Course"],["month","Month"],["callingDate","Calling date"],["message","Message"],["callingStatus","Calling status"],["callingRemark","Calling remark"],["date","Booked date"],["timeSlot","Time slot"],["status","Interview status"],["cancellationReason","Cancellation reason"],["feedback","Feedback"],["cvReceived","CV received"],["score","Rating"],["emailSent","Email sent"]] as const;
  const rowSave=useMutation({mutationFn:async()=>{
    if(!rowEdit)throw new Error("Select a record");
    const changes=fields.filter(([field])=>(rowEdit.values[field]??"")!==rowEdit.record[field]).map(([field])=>({field,value:rowEdit.values[field]??""}));
    if(!changes.length)throw new Error("No changes to save");
    return updateMongoMockRecord({data:{recordId:rowEdit.record.recordId,version:rowEdit.record.version,changes}});
  },onSuccess:async()=>{setRowEdit(null);await qc.invalidateQueries({queryKey:["admin-mock-interviews"]});}});
  const [missingOnly,setMissingOnly]=useState(false);
  const [showImport,setShowImport]=useState(false);
  const [showFilters,setShowFilters]=useState(false);
  const [pageSize,setPageSize]=useState(50);
  const save=useMutation({mutationFn:()=>{if(!editing) throw new Error("Select a field"); const {record,field,value}=editing; return updateMongoMockField({data:{recordId:record.recordId,version:record.version,field,value}});},onSuccess:async()=>{setEditing(null);await qc.invalidateQueries({queryKey:["admin-mock-interviews"]});}});
  function cell(r:StoredRecord,field:MockField){
    const selected=editing?.record.recordId===r.recordId&&editing.field===field;
    const editable=canEdit&&r.editableFields.includes(field)&&fieldAllowed(r,field);
    const label=fields.find(([key])=>key===field)?.[1]??field;
    if(selected&&editing&&canEdit){
      return <form className="w-full" onSubmit={e=>{e.preventDefault();if(!save.isPending)save.mutate();}}>
        {field==="callingStatus"?<select autoFocus aria-label={"Edit "+label} className="h-9 w-full min-w-0 border-2 border-blue-600 bg-background px-2 text-sm" value={editing.value} disabled={save.isPending} onChange={e=>setEditing(prev=>prev?{...prev,value:e.target.value}:null)} onKeyDown={e=>{if(e.key==="Escape"&&!save.isPending){e.preventDefault();setEditing(null);save.reset();}}}><option value="" disabled>Select status</option>{editing.record.callingStatus&&!MOCK_CALLING_STATUS_OPTIONS.some(option=>option===editing.record.callingStatus)&&<option value={editing.record.callingStatus} disabled>{editing.record.callingStatus} (existing value)</option>}{MOCK_CALLING_STATUS_OPTIONS.map(option=><option key={option} value={option}>{option}</option>)}</select>:<input autoFocus type={pickerKind(field)??"text"} step={field==="timeSlot"?1:undefined} aria-label={"Edit "+label} className="h-9 w-full min-w-0 rounded-none border-2 border-blue-600 bg-background px-2 text-sm outline-none" maxLength={2000} value={pickerValue(field,editing.value)} disabled={save.isPending} onChange={e=>setEditing(prev=>prev?{...prev,value:pickerStoredValue(field,e.target.value)}:null)} onKeyDown={e=>{if(e.key==="Escape"&&!save.isPending){e.preventDefault();setEditing(null);save.reset();}}}/>}
        {pickerKind(field)&&<div className="flex flex-wrap items-center gap-1 px-1 py-1"><Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={()=>setEditing(prev=>prev?{...prev,value:""}:null)}>Clear</Button>{editing.value&&!pickerValue(field,editing.value)&&<span className="text-xs text-amber-700">Existing: {editing.value}</span>}</div>}
      </form>;
    }
    return <button type="button" className={"block min-h-9 w-full whitespace-pre-wrap break-words px-2 py-1.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 "+(!r[field]?"text-muted-foreground ":"")+(editable?"cursor-cell hover:bg-blue-50/60 dark:hover:bg-blue-950/30":"cursor-default")} disabled={!editable||Boolean(editing)||save.isPending||rowSave.isPending||Boolean(rowEdit)} title={editable?label+": "+displayMockValue(r[field])+" — click to edit":label+" — read only"} onClick={()=>{save.reset();rowSave.reset();if(field==="status"||field==="cancellationReason"||isMockTrackingField(field)){openRecord(r);return;}setEditing({record:r,field,value:r[field]});}}>
      {r[field]&&["callingStatus","status","cvReceived","emailSent"].includes(field)?pill(r[field]):displayMockValue(r[field])}
    </button>;
  }
  const [importText,setImportText]=useState("");
  const [importError,setImportError]=useState("");
  const [importName,setImportName]=useState("");
  const [importProgress,setImportProgress]=useState<{processed:number;total:number;inserted:number;existing:number;updated:number;conflicts:number;outcomes:ImportOutcome[]}|null>(null);
  const [updateExisting,setUpdateExisting]=useState(false);
  const preview=useMemo(()=>{
    if(!importText.trim())return {data:null,error:""};
    try{return {data:prepareMockImport(importText),error:""};}
    catch(error){return {data:null,error:error instanceof Error?error.message:"Unable to validate spreadsheet"};}
  },[importText]);
  const ingest=useMutation({mutationFn:async()=>{
    if(!preview.data)throw new Error(preview.error||"Select a valid spreadsheet first");
    const rows=preview.data.rows;
    let inserted=0,existing=0,updated=0,conflicts=0,processed=0;
    const outcomes:ImportOutcome[]=[];
    setImportProgress({processed,total:rows.length,inserted,existing,updated,conflicts,outcomes:[...outcomes]});
    for(const batch of mockImportBatches(rows)){
      const result=await importMongoMockRows({data:{rows:batch,updateExisting}});
      inserted+=result.inserted;existing+=result.existing;updated+=result.updated;conflicts+=result.conflicts;outcomes.push(...result.outcomes);processed+=batch.length;
      setImportProgress({processed,total:rows.length,inserted,existing,updated,conflicts,outcomes:[...outcomes]});
    }
    return {inserted,existing,updated,conflicts,outcomes};
  },onSettled:async()=>{await qc.invalidateQueries({queryKey:["admin-mock-interviews"]});},onSuccess:(result)=>{if(!result.conflicts){setImportText("");setImportName("");setUpdateExisting(false);}setSearch("");setFilters({interviewState:"",callingStatus:"",whatsappStatus:"",course:"",month:"",interviewer:"",callingDate:"",date:"",timeSlot:"",attempt:""});setAssignedOnly(false);setOwnerFilter("");setMissingOnly(false);setDateRanges(EMPTY_DATE_RANGES);setPage(0);}});
  const clearImport=()=>{setImportText("");setImportName("");setImportError("");setImportProgress(null);ingest.reset();};
  const q=useQuery({queryKey:["admin-mock-interviews","mongodb",profile.id,mode==="shared"?"shared":"full"],queryFn:()=>mode==="shared"?listSharedMockCandidates():listMongoMockRows(),refetchInterval:15000,staleTime:0,refetchOnMount:"always"});
  const [search,setSearch]=useState("");
  const [filters,setFilters]=useState({interviewState:"",callingStatus:"",whatsappStatus:"",course:"",month:"",interviewer:"",callingDate:"",date:"",timeSlot:"",attempt:""});
  const [dateRanges,setDateRanges]=useState(EMPTY_DATE_RANGES);
  const [page,setPage]=useState(0);
  const records=q.error?[]:q.data?.records??[];
  const detail=records.find(r=>r.recordId===detailId);
  const canEditRecord=(r:StoredRecord)=>!q.error&&(r.recordAccess==="admin"||r.recordAccess==="edit");
  const canEdit=records.some(canEditRecord);
  useEffect(()=>{if(editing&&!records.some(r=>r.recordId===editing.record.recordId&&canEditRecord(r)))setEditing(null);if(rowEdit&&!records.some(r=>r.recordId===rowEdit.record.recordId&&canEditRecord(r)))setRowEdit(null);},[q.data,q.error,editing,rowEdit]);
  const filterAllowed=(key:string)=>["callingDate","callingStatus","whatsappStatus"].includes(key)?scope.calling:["date","timeSlot","interviewState","interviewer","attempt"].includes(key)?scope.interviews:true;
  const invalidDateRange=Boolean((scope.calling&&dateRanges.callingFrom&&dateRanges.callingTo&&dateRanges.callingFrom>dateRanges.callingTo)||(scope.interviews&&dateRanges.interviewFrom&&dateRanges.interviewTo&&dateRanges.interviewFrom>dateRanges.interviewTo));
  const owners=[...new Map(records.flatMap(r=>r.assignments.map(a=>[a.userId,a] as const))).values()].sort((a,b)=>a.name.localeCompare(b.name));
  const assignedCount=records.filter(r=>r.assignments.length>0).length;
  const myCount=records.filter(r=>r.assignments.some(a=>a.userId===profile.id)).length;
  const filtered=records.filter(r=>(!ownerFilter||(ownerFilter==="unassigned"?r.assignments.length===0:r.assignments.some(a=>a.userId===ownerFilter)))&&(!assignedOnly||r.assignments.some(a=>a.userId===profile.id))&&!invalidDateRange&&(!scope.calling||withinDateRange(r.callingDate,dateRanges.callingFrom,dateRanges.callingTo))&&(!scope.interviews||withinDateRange(r.date,dateRanges.interviewFrom,dateRanges.interviewTo))&&(!missingOnly||r.missingFields.length>0)&&Object.entries(filters).every(([key,value])=>!filterAllowed(key)||!value||normalizeSheetText(displayMockValue(r[key as keyof typeof filters]))===value)&&(!search.trim()||Object.entries(r).some(([key,v])=>key!=="sourceVersion"&&normalizeSheetText(String(v)).includes(normalizeSheetText(search)))));
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize));
  const current=Math.min(page,pages-1);
  const summary=q.data?.summary;
  const busy=save.isPending||rowSave.isPending;
  const activeFilters=Object.entries(filters).filter(([key,value])=>filterAllowed(key)&&Boolean(value)).length+Number(missingOnly)+Number(assignedOnly)+Number(Boolean(ownerFilter))+Number(scope.calling&&Boolean(dateRanges.callingFrom||dateRanges.callingTo))+Number(scope.interviews&&Boolean(dateRanges.interviewFrom||dateRanges.interviewTo));
  const resetFilters=()=>{setFilters({interviewState:"",callingStatus:"",whatsappStatus:"",course:"",month:"",interviewer:"",callingDate:"",date:"",timeSlot:"",attempt:""});setSearch("");setMissingOnly(false);setAssignedOnly(false);setOwnerFilter("");setDateRanges(EMPTY_DATE_RANGES);setPage(0);};
  const openRecord=(r:StoredRecord)=>{if(!canEditRecord(r))return;setEditing(null);save.reset();rowSave.reset();setRowEdit({record:r,values:Object.fromEntries(fields.map(([field])=>[field,r[field]]))});};
  const startAssignment=(r:StoredRecord)=>{
    assign.reset();setAssignment(r);setSelectedRecipients(r.assignments.map(a=>a.userId));setRecipientPermissions(Object.fromEntries(r.assignments.map(a=>[a.userId,a.permission??"view"])));setAssignmentMessage("");setRecipientSearch("");
  };
  const actions=(r:StoredRecord)=><div className="flex flex-wrap items-center gap-1.5">
    <Button type="button" size="sm" variant="outline" onClick={()=>setDetailId(r.recordId)}>View details</Button>
    {canEditRecord(r)&&<Button type="button" size="sm" variant="outline" disabled={busy||Boolean(editing)||Boolean(rowEdit)||Boolean(assignment)} onClick={()=>openRecord(r)} aria-label={"Edit full record "+(r.name||r.rowNumber-1)}><Pencil/> Edit</Button>}
    {isAdmin&&<Button type="button" size="sm" variant="outline" disabled={busy||Boolean(editing)||Boolean(rowEdit)||Boolean(assignment)||assign.isPending} onClick={()=>startAssignment(r)}>Share candidate</Button>}
    {!canEditRecord(r)&&<span className="text-xs text-muted-foreground">Viewer · Read only</span>}
  </div>;
  const ownerLabels=(r:StoredRecord)=><div className="space-y-1.5">{r.assignments.length?r.assignments.map(a=><div key={a.userId} className="max-w-full space-y-1"><span className="inline-block rounded-md border bg-muted/40 px-2 py-1 text-xs" title={(a.department??"Team")+": "+a.name}>{a.department??"Team"}: {a.name}{a.userId===profile.id?" (you)":""} · {a.permission==="edit"?"Editor":a.permission==="view"?"Viewer":"Legacy assignment"}</span>{a.message&&(isAdmin||a.userId===profile.id)&&<div className="whitespace-pre-wrap break-words rounded border-l-2 border-blue-400 bg-muted/30 px-2 py-1 text-xs"><span className="font-semibold">Instructions: </span>{a.message}</div>}</div>):<span className="text-xs text-muted-foreground">Unassigned</span>}</div>;
  const filterLabels:Record<keyof typeof filters,string>={interviewState:"Interview state",callingStatus:"Calling status",whatsappStatus:"WhatsApp status",course:"Course",month:"Intake month",interviewer:"Interviewer",callingDate:"Calling date",date:"Booked interview date",timeSlot:"Time slot",attempt:"Mock attempt"};
  const availableFilters=(Object.keys(filters) as (keyof typeof filters)[]).filter(key=>filterAllowed(key)&&(key==="callingDate"||key==="date"||key==="timeSlot"||records.some(r=>Boolean(r[key]))||Boolean(filters[key])));
  const pill=(value:string)=>{
    const key=normalizeSheetText(value);
    const tone=key==="booked"||key.startsWith("booked (")?"border-blue-200 bg-blue-50 text-blue-800":key==="completed"||key==="passed"||key==="yes"?"border-emerald-200 bg-emerald-50 text-emerald-800":key==="not yet"||key.includes("pending")||key.includes("dnp")||key.includes("rescheduled")?"border-amber-200 bg-amber-50 text-amber-800":key.includes("closed")||key.includes("cancelled")||key.includes("not interested")?"border-red-200 bg-red-50 text-red-800":"border-border bg-muted text-muted-foreground";
    return <span className={"inline-flex max-w-full rounded-md border px-2 py-1 text-xs font-medium leading-tight "+tone}>{value||"NA"}</span>;
  };
  // Match the stored Sheet9 schema exactly; widths keep frozen columns aligned.
  const sheetWidths=[64,240,154,220,190,112,128,128,154,260,128,120,160,260,280,120,120,132] as const;
  const sheetFields=[null,...fields.map(([field])=>field)];
  const sheetWidth=sheetWidths.reduce((sum,width)=>sum+width,0)+220;
  const letters="ABCDEFGHIJKLMNOPQR";
  const metrics=[
    {label:mode==="shared"?"Shared candidates":"Candidate records",value:summary?.records,icon:Users,tone:"bg-blue-50 text-blue-700"},
    {label:"Booked calls",value:summary?.booked,icon:CalendarDays,tone:"bg-indigo-50 text-indigo-700"},
    {label:scope.interviews?"Completed":"Calling date recorded",value:scope.interviews?summary?.completed:records.filter(r=>isCalendarDate(r.callingDate)).length,icon:CheckCircle2,tone:"bg-emerald-50 text-emerald-700"},
    {label:mode==="shared"?"Editable candidates":"Needs review",value:mode==="shared"?records.filter(canEditRecord).length:summary?.needsReview,icon:AlertCircle,tone:"bg-amber-50 text-amber-700"},
  ];
  return <Card className="min-w-0 overflow-hidden border-border shadow-none">
    <CardHeader className="gap-4 border-b p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2"><CardTitle className="text-xl tracking-tight">{mode==="shared"?"Shared candidates":mode==="candidates"?"Candidate management":"Mock interview operations"}</CardTitle><span className="inline-flex items-center gap-1.5 rounded-full border bg-muted/50 px-2.5 py-1 text-xs text-muted-foreground"><Database className="size-3"/> MongoDB</span></div>
          <p className="text-sm text-muted-foreground">{mode==="shared"?"Only candidates explicitly shared with you are shown. Your permission applies to each individual record.":mode==="candidates"?"Search, assign and manage candidates. Switch to the spreadsheet to see every original field.":"Manage candidate outreach, interview bookings and feedback in one place."}</p>
          <p className="text-xs text-muted-foreground">{q.data?"Last database read: "+new Date(q.data.generatedAt).toLocaleString():"Sheet9 · Imported records"}{q.data&&!q.error?" · "+(mode==="shared"?"Individual access":q.data.access==="admin"?"Owner":q.data.access==="edit"?"Editor":"Viewer"):""}{q.isFetching?" · Refreshing…":""}</p>
          {scope.calling!==scope.interviews&&<p className="text-xs font-medium text-muted-foreground">{scope.calling?"Backend · Calling activity filters":"HR · Interview schedule filters"}</p>}
          {scope.interviews&&<p className="text-xs text-muted-foreground">Rating is managed by HR along with feedback and CV status; candidate Editors can also update it.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={()=>void q.refetch()} disabled={q.isFetching}><RefreshCw className={q.isFetching?"animate-spin":""}/> Refresh</Button>
          {isAdmin&&<><MockSheetSharing/><Button type="button" onClick={()=>setShowImport(v=>!v)} aria-expanded={showImport}><FileUp/> Import records <ChevronDown className={showImport?"rotate-180":""}/></Button></>}
        </div>
      </div>
      {isAdmin&&showImport&&<div className="space-y-3 rounded-xl border bg-muted/30 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-medium">Import from Sheet9</h3><p className="mt-1 text-xs text-muted-foreground">Upload CSV or TSV, or paste spreadsheet cells including the Sheet9 headings (Rating and Email sent are optional). Columns are matched by header; existing serial numbers and saved edits are preserved.</p></div><Button type="button" size="sm" variant="outline" onClick={()=>{const blob=new Blob(["\uFEFF"+SHEET9_HEADERS.join(",")+"\r\n"],{type:"text/csv;charset=utf-8"});const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download="Sheet9-import-template.csv";document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}}>Download CSV template</Button></div>
        <label className="block cursor-pointer rounded-lg border border-dashed bg-background p-4 text-sm"><span className="block font-medium">Choose CSV / TSV file</span><span className="mb-2 block text-xs text-muted-foreground">CSV UTF-8 or TSV · Up to 4 MB · Maximum 5,000 unique records</span><input className="block w-full text-sm file:mr-3 file:rounded-md file:border file:bg-background file:px-3 file:py-2 file:text-sm" type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain" disabled={ingest.isPending} onChange={async e=>{const file=e.target.files?.[0];e.target.value="";if(!file)return;clearImport();if(file.size>4000000){setImportError("File exceeds 4 MB. Split it into smaller files.");return;}try{const data=decodeMockImport(new Uint8Array(await file.arrayBuffer()));setImportName(file.name);setImportText(data);}catch(error){setImportError(error instanceof Error?error.message:"Unable to read file");}}}/></label>
        {importName&&<p className="text-xs font-medium">Selected file: {importName}</p>}
        <textarea className="block w-full rounded-lg border bg-background p-3 text-sm" rows={3} aria-label="Paste spreadsheet data" value={importText} disabled={ingest.isPending} onChange={e=>{setImportText(e.target.value);setImportName("");setImportError("");setImportProgress(null);ingest.reset();}} placeholder="Paste CSV or tab-separated spreadsheet data…"/>
        <label className="flex items-start gap-3 rounded-lg border bg-background p-3 text-sm"><input type="checkbox" className="mt-0.5" checked={updateExisting} disabled={ingest.isPending} onChange={e=>{setUpdateExisting(e.target.checked);setImportProgress(null);ingest.reset();}}/><span className="space-y-0.5"><span className="block font-medium">Update existing S.No records</span><span className="block text-xs text-muted-foreground">Overwrite the sheet fields on records that already exist. Assignments, permissions and the record ID are preserved; the saved version is incremented. Leave off to keep existing records untouched and only insert new serial numbers.</span></span></label>
        {preview.error&&<p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{preview.error} Nothing has been imported.</p>}
        {preview.data&&<div className="rounded-lg border bg-background p-3"><p className="text-sm font-semibold">Ready to import · {preview.data.rows.length} unique records</p><p className="text-xs text-muted-foreground">{preview.data.format} · template mapped to candidate fields · {preview.data.duplicates} identical duplicate rows ignored. Contact identity is checked against MongoDB on import. {updateExisting?"Existing records will be refreshed from this sheet; assignments are preserved.":"Existing non-empty fields will not be overwritten."}</p><div className="mt-2 max-w-full overflow-auto"><table className="w-full text-left text-xs"><thead><tr>{["S.No","Name","Course","Month"].map(h=><th key={h} className="border-b p-2">{h}</th>)}</tr></thead><tbody>{preview.data.rows.slice(0,10).map((r,i)=><tr key={i}>{[r[0]||"Auto",r[1],r[4],r[5]].map((value,j)=><td key={j} className="p-2">{value||"NA"}</td>)}</tr>)}</tbody></table></div><details className="mt-2 text-xs"><summary className="cursor-pointer font-medium">Data format checks ({preview.data.rows.filter(row=>normalizeMockImportCells(row).warnings.length).length} rows need review)</summary><ul className="mt-2 max-h-48 overflow-auto space-y-1">{preview.data.rows.map(row=>({serial:row[0],warnings:normalizeMockImportCells(row).warnings})).filter(row=>row.warnings.length).map((row,i)=><li key={i}>S.No {row.serial||"NA"}: {row.warnings.join("; ")}</li>)}</ul></details></div>}
        {importProgress&&<div className="space-y-1" role="status"><progress className="h-2 w-full" value={importProgress.processed} max={importProgress.total}/><p className="text-xs text-muted-foreground">{importProgress.processed} of {importProgress.total} confirmed · {importProgress.inserted} inserted · {importProgress.updated} updated · {importProgress.existing} preserved · {importProgress.conflicts} conflicts</p></div>}
        <div className="flex flex-wrap gap-2"><Button type="button" disabled={!preview.data||ingest.isPending||Boolean(importError)} onClick={()=>{setImportError("");ingest.mutate();}}>{ingest.isPending?"Importing records…":ingest.error?"Retry import safely":"Import into MongoDB"}</Button><Button type="button" variant="outline" disabled={ingest.isPending} onClick={clearImport}>Clear</Button></div>
      </div>}
      {importError&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{importError}</p>}
      {ingest.error&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{ingest.error.message} Confirmed batches are retained. Retry the same file safely; existing records will not be overwritten.</p>}
      {ingest.data&&<p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">Import complete: {ingest.data.inserted} new records inserted; {ingest.data.updated} existing records updated; {ingest.data.existing} existing records preserved; {ingest.data.conflicts} conflicts.{ingest.data.existing>0&&!updateExisting?" Tick “Update existing S.No records” and import again to refresh those preserved rows with the sheet values.":""}</p>}
      {importProgress&&importProgress.outcomes.length>0&&<details open className="rounded-lg border p-3 text-xs"><summary className="cursor-pointer font-medium">Import results by source serial</summary><div className="mt-2 max-h-72 overflow-auto"><table className="w-full text-left"><thead><tr>{["Source S.No","Stored S.No","Result","Explanation"].map(h=><th key={h} className="border-b p-2">{h}</th>)}</tr></thead><tbody>{importProgress.outcomes.map((r,i)=><tr key={i}><td className="border-b p-2">{r.sourceSerial}</td><td className="border-b p-2">{r.recordSerial??"—"}</td><td className="border-b p-2">{r.status}</td><td className="border-b p-2">{r.reason}{r.warnings.length>0&&<span className="block text-amber-700">{r.warnings.join("; ")}</span>}</td></tr>)}</tbody></table></div></details>}
    </CardHeader>
    <CardContent className="min-w-0 space-y-5 p-4 sm:p-6">
      {q.isLoading&&<p role="status" className="rounded-lg border p-5 text-sm text-muted-foreground">Loading MongoDB records…</p>}
      {q.error&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{q.error.message}</p>}
      {q.data&&!q.error&&<>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{metrics.map(({label,value,icon:Icon,tone})=><div key={label} className="rounded-xl border bg-background p-4"><div className="flex items-center justify-between gap-2"><span className="text-xs font-medium text-muted-foreground">{label}</span><span className={"rounded-lg p-2 "+tone}><Icon className="size-4"/></span></div><div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight">{value??0}</div></div>)}</div>
        <details className="rounded-lg border bg-muted/20 px-3 py-2 text-sm"><summary className="cursor-pointer font-medium">Data quality & additional statistics</summary><div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">{[["Estimated people",summary?.estimatedPeople],["Status not recorded",summary?.notRecorded],["Missing fields",summary?.missingFields],["Incomplete records",summary?.incompleteRecords]].map(([label,value])=><div key={label} className="rounded-md bg-background p-2"><p className="text-xs text-muted-foreground">{label}</p><strong className="tabular-nums">{value}</strong></div>)}</div></details>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-48 flex-1"><Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground"/><Input aria-label="Search candidates" className="pl-9" placeholder="Search name, phone, email, course…" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/></div>
            <Button type="button" variant="outline" aria-expanded={showFilters} onClick={()=>setShowFilters(v=>!v)}><Filter/> Filters{activeFilters?" ("+activeFilters+")":""}</Button>
            {(activeFilters>0||search)&&<Button type="button" variant="ghost" onClick={resetFilters}>Clear all</Button>}
          </div>
          <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant={assignedOnly?"default":"outline"} onClick={()=>{setAssignedOnly(v=>!v);setOwnerFilter("");setPage(0);}}>Assigned to me ({myCount})</Button>{scope.calling&&([["","All call statuses"],["booked","Booked"],["pending","Pending"],["NA","No call status"]] as const).map(([value,label])=><Button key={label} type="button" size="sm" variant={filters.callingStatus===normalizeSheetText(value)?"default":"outline"} onClick={()=>{setFilters(prev=>({...prev,callingStatus:normalizeSheetText(value)}));setPage(0);}}>{label}</Button>)}</div>
          <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-muted/20 p-3">
            <label className="min-w-48 flex-1 space-y-1 text-xs font-medium">Assigned employee<select className="block h-9 w-full rounded-md border bg-background px-2 text-sm font-normal" value={ownerFilter} onChange={e=>{setOwnerFilter(e.target.value);setAssignedOnly(false);setPage(0);}}><option value="">All employees / unassigned</option><option value="unassigned">Unassigned ({records.length-assignedCount})</option>{owners.map(a=><option key={a.userId} value={a.userId}>{a.name} · {a.department}</option>)}</select></label>
            <span className="pb-2 text-xs text-muted-foreground">{assignedCount} assigned · {records.length-assignedCount} unassigned</span>
          </div>
          <div className={"grid gap-3 "+(scope.calling&&scope.interviews?"lg:grid-cols-2":"grid-cols-1")}>
            {([{title:"Calling activity",field:"callingDate",from:"callingFrom",to:"callingTo"},{title:"Interview schedule",field:"date",from:"interviewFrom",to:"interviewTo"}] as const).filter(item=>item.field==="callingDate"?scope.calling:scope.interviews).map(({title,field,from,to})=>{
              const datedCount=filtered.filter(r=>isCalendarDate(r[field])).length;
              const missingCount=filtered.filter(r=>!r[field]).length;
              const invalidCount=filtered.length-datedCount-missingCount;
              const dates=[...new Set(records.map(r=>r[field]).filter(isCalendarDate))].sort((a,b)=>b.localeCompare(a));
              return <section key={field} className="space-y-3 rounded-xl border bg-muted/20 p-3">
                <div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 text-sm font-semibold"><CalendarDays className="size-4 text-muted-foreground"/>{title}</h3><Button type="button" size="sm" variant="ghost" onClick={()=>{setFilters(prev=>({...prev,[field]:""}));setDateRanges(prev=>({...prev,[from]:"",[to]:""}));setPage(0);}}>Reset</Button></div>
                <label className="block space-y-1 text-xs font-medium">{field==="callingDate"?"Calling date":"Booked interview date"}<select className="block h-9 w-full rounded-md border bg-background px-2 text-sm font-normal" value={filters[field]} onChange={e=>{setFilters(prev=>({...prev,[field]:e.target.value}));setDateRanges(prev=>({...prev,[from]:"",[to]:""}));setPage(0);}}><option value="">All dates</option><option value="na">NA — not recorded</option>{dates.map(date=><option key={date} value={date}>{date}</option>)}{[...new Set(records.map(r=>r[field]).filter(v=>v&&!isCalendarDate(v)))].map(value=><option key={value} value={normalizeSheetText(value)}>{value} (check date)</option>)}</select></label>
                <div className="grid grid-cols-2 gap-2">{([{key:from,label:"From"},{key:to,label:"To"}] as const).map(({key,label})=><label key={key} className="min-w-0 space-y-1 text-xs font-medium">{label}<Input type="date" aria-label={title+" "+label.toLowerCase()} value={dateRanges[key]} onChange={e=>{setDateRanges(prev=>({...prev,[key]:e.target.value}));setFilters(prev=>({...prev,[field]:""}));setPage(0);}}/></label>)}</div>
                <p className="text-xs text-muted-foreground"><strong className="text-foreground">{datedCount}</strong> matching records with {field==="callingDate"?"a recorded calling date":"a booked date"} · {missingCount} not recorded{invalidCount?" · "+invalidCount+" check date":""}</p>
              </section>;
            })}
          </div>
          {invalidDateRange&&<p role="alert" className="text-sm text-red-700">The From date must be on or before the To date.</p>}
          {showFilters&&<div className="space-y-3 rounded-xl border bg-muted/20 p-3"><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{availableFilters.filter(key=>key!=="callingDate"&&key!=="date").map(key=><label key={key} className="space-y-1 text-xs font-medium">{filterLabels[key]}<select className="block h-9 w-full rounded-md border bg-background px-2 text-sm font-normal" value={filters[key]} onChange={e=>{setFilters(prev=>({...prev,[key]:e.target.value}));setPage(0);}}><option value="">All</option>{[...new Map(records.map(r=>[normalizeSheetText(displayMockValue(r[key])),displayMockValue(r[key])])).entries()].sort((a,b)=>a[1].localeCompare(b[1])).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>)}</div><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={missingOnly} onChange={e=>{setMissingOnly(e.target.checked);setPage(0);}}/> Show only records with missing fields</label></div>}
        </div>
        {assign.isSuccess&&<p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Candidate sharing saved. Recipients can open Shared With Me to view their candidates and instructions.</p>}
        {(save.isSuccess||rowSave.isSuccess)&&<p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Candidate changes saved to MongoDB.</p>}
        <div className="overflow-hidden rounded-xl border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-4 py-3"><div><h3 className="text-sm font-semibold">{view==="sheet"?(mode==="shared"?"Shared candidate spreadsheet":"Sheet9 · Candidate spreadsheet"):mode==="shared"?"Shared candidate directory":"Candidate directory"}</h3><p className="text-xs text-muted-foreground">{filtered.length} of {records.length} records · {view==="sheet"?SHEET9_HEADERS.length+" columns · Scroll horizontally":"Candidate details and assigned owners"}</p></div><div className="flex flex-wrap items-center gap-2"><div className="flex rounded-md border bg-background p-0.5"><Button type="button" size="sm" variant={view==="directory"?"default":"ghost"} disabled={Boolean(editing)||busy} onClick={()=>setView("directory")}>Directory</Button><Button type="button" size="sm" variant={view==="sheet"?"default":"ghost"} disabled={Boolean(editing)||busy} onClick={()=>setView("sheet")}>Spreadsheet</Button></div><label className="flex items-center gap-2 text-xs text-muted-foreground">Rows per page<select className="rounded border bg-background px-2 py-1 text-foreground" value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(0);}}>{[10,25,50,100,250,...(records.length>250&&records.length<=500?[records.length]:[])].map(n=><option key={n} value={n}>{n}</option>)}</select></label></div></div>
          {view==="sheet"?<><div className="flex min-h-11 flex-wrap items-center gap-2 border-b bg-background px-3 py-2 text-xs">
            <span className="inline-flex min-w-16 items-center justify-center rounded border bg-muted/30 px-2 py-1 font-mono">{editing?(letters[fields.findIndex(([key])=>key===editing.field)+1]??"A")+editing.record.rowNumber:"A1"}</span>
            <span className="font-semibold italic text-muted-foreground">fx</span>
            <span className="min-w-0 flex-1 truncate" title={editing?.value}>{editing?editing.value||"NA":canEdit?"Click any cell to edit · Enter to save · Esc to cancel":"Viewer access · Read only"}</span>
            {canEdit&&editing&&<><Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={()=>{setEditing(null);save.reset();}}>Cancel</Button><Button type="button" size="sm" disabled={save.isPending||editing.value===editing.record[editing.field]} onClick={()=>save.mutate()}>{save.isPending?"Saving…":"Save cell"}</Button></>}
          </div>
          {save.error&&editing&&<p role="alert" className="border-b bg-red-50 px-3 py-2 text-sm text-red-800">{save.error.message} Cancel and reopen the cell after refreshing if the record changed.</p>}
          <div className="max-h-[640px] overflow-auto overscroll-contain">
            <table aria-label="Sheet9 candidate spreadsheet" className="table-fixed border-separate border-spacing-0 text-left text-sm" style={{width:sheetWidth,minWidth:sheetWidth}}>
              <colgroup>{sheetWidths.map((width,i)=><col key={i} style={{width}}/>)}<col style={{width:220}}/></colgroup>
              <thead className="sticky top-0 z-30">
                <tr>{SHEET9_HEADERS.map((header,i)=><th key={header} scope="col" className={"h-7 border-b border-r bg-muted text-center text-[11px] font-medium text-muted-foreground "+(i===0?"sticky left-0 z-40":i===1?"sticky left-[64px] z-40 border-r-2":"")}>{letters[i]}</th>)}<th className="border-b bg-muted text-center text-[11px] font-medium text-muted-foreground xl:sticky xl:right-0 xl:z-40">—</th></tr>
                <tr>{SHEET9_HEADERS.map((header,i)=><th key={header} scope="col" className={"border-b border-r bg-emerald-50 px-2 py-2.5 text-xs font-semibold text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100 "+(i===0?"sticky left-0 z-40":i===1?"sticky left-[64px] z-40 border-r-2":"")}>{header}</th>)}<th scope="col" className="border-b bg-emerald-50 px-2 text-xs font-semibold text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100 xl:sticky xl:right-0 xl:z-40 xl:border-l-2">Actions</th></tr>
              </thead>
              <tbody>{filtered.slice(current*pageSize,current*pageSize+pageSize).map(r=><tr key={r.recordId} className="group align-top">
                <td className="sticky left-0 z-20 border-b border-r bg-muted px-2 py-2 text-center text-xs tabular-nums text-muted-foreground">{r.rowNumber-1}</td>
                {sheetFields.slice(1).map((field,i)=>field&&<td key={field} className={"border-b border-r bg-background p-0 group-hover:bg-muted/30 "+(i===0?"sticky left-[64px] z-20 border-r-2 font-medium":"")}>{cell(r,field)}</td>)}
                <td className="border-b bg-background px-2 py-1 xl:sticky xl:right-0 xl:z-20 xl:border-l-2">{actions(r)}<div className="mt-1">{ownerLabels(r)}</div></td>
              </tr>)}</tbody>
            </table></div></>:<div className="divide-y">
            {filtered.slice(current*pageSize,current*pageSize+pageSize).map(r=><article key={r.recordId} className="grid min-w-0 gap-3 p-4 hover:bg-muted/20 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <div className="min-w-0 space-y-1"><div className="flex items-center gap-2"><span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">{r.name?r.name.slice(0,2).toUpperCase():"NA"}</span><div className="min-w-0"><p className="break-words text-sm font-semibold">{r.name||"Unnamed candidate"}</p><p className="text-xs text-muted-foreground">#{r.rowNumber-1} · {r.phone||"Phone NA"}</p></div></div><p className="break-all text-xs text-muted-foreground">{r.email||"Email not recorded"}</p><p className="text-xs">{r.course||"Course NA"} · {r.month||"Month NA"}</p></div>
              <div className="min-w-0 space-y-1.5"><p className="text-xs font-medium text-muted-foreground">Calling activity</p>{pill(r.callingStatus)}<p className="text-xs">{r.callingDate||"Date not recorded"}</p><p className="text-xs">Email sent: {r.emailSent||"Not recorded"}</p>{r.callingRemark&&<p className="line-clamp-2 break-words text-xs text-muted-foreground" title={r.callingRemark}>{r.callingRemark}</p>}</div>
              <div className="min-w-0 space-y-1.5"><p className="text-xs font-medium text-muted-foreground">Interview</p>{pill(r.status||r.interviewState)}<p className="text-xs">{r.date||"Date not recorded"}{r.timeSlot?" · "+r.timeSlot:""}</p><p className="text-xs">CV received: {r.cvReceived||"Not recorded"}</p>{r.cancellationReason&&<p className="line-clamp-2 break-words text-xs text-muted-foreground" title={r.cancellationReason}>{r.cancellationReason}</p>}</div>
              <div className="min-w-0 space-y-2"><p className="text-xs font-medium text-muted-foreground">{mode==="shared"?"Your access & instructions":"Assigned owners"}</p>{ownerLabels(r)}{actions(r)}</div>
              {mode==="shared"&&<div className="grid gap-2 rounded-md bg-muted/30 p-3 text-xs sm:col-span-2 sm:grid-cols-2 xl:col-span-4"><div><span className="font-medium">Feedback: </span><span className="whitespace-pre-wrap break-words">{r.feedback||"Not recorded"}</span></div><div><span className="font-medium">CV received: </span>{r.cvReceived||"Not recorded"}</div><div><span className="font-medium">Rating: </span>{r.score||"Not recorded"}</div></div>}
            </article>)}
          </div>}
          {!filtered.length&&<div className="space-y-2 p-12 text-center"><Search className="mx-auto size-7 text-muted-foreground"/><p className="font-medium">{records.length?"No matching candidates":mode==="shared"?"No candidates shared with you":"No imported candidates"}</p><p className="text-sm text-muted-foreground">{records.length?"Try a different search or clear your filters.":mode==="shared"?"Candidates shared by your admin will appear here.":"Import Sheet9 to start managing records."}</p>{(records.length>0||isAdmin)&&<Button type="button" size="sm" variant="outline" onClick={()=>records.length?resetFilters():setShowImport(true)}>{records.length?"Clear filters":"Open import"}</Button>}</div>}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs text-muted-foreground"><span>Showing {filtered.length?current*pageSize+1:0}–{Math.min((current+1)*pageSize,filtered.length)} of {filtered.length}</span><div className="flex items-center gap-2"><Button type="button" size="icon" variant="outline" className="size-8" aria-label="Previous page" disabled={!current} onClick={()=>setPage(current-1)}><ChevronLeft/></Button><span className="tabular-nums">Page {current+1} of {pages}</span><Button type="button" size="icon" variant="outline" className="size-8" aria-label="Next page" disabled={current+1>=pages} onClick={()=>setPage(current+1)}><ChevronRight/></Button></div></div>
        </div>
      </>}
      <Dialog open={Boolean(detail)} onOpenChange={open=>{if(!open)setDetailId(null);}}><DialogContent className="w-[95vw] max-w-3xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>{detail?.name||"Candidate details"}</DialogTitle><DialogDescription>Record #{detail?detail.rowNumber-1:""} · {detail&&canEditRecord(detail)?"Editor":"Viewer · Read only"}</DialogDescription></DialogHeader>
        {detail&&<div className="space-y-4">
          <div className="rounded-lg border bg-muted/20 p-3"><h3 className="mb-2 text-sm font-semibold">Assignment & instructions</h3>{ownerLabels(detail)}</div>
          {[{title:"Candidate profile",keys:["name","phone","email","course","month"]},{title:"Calling activity",keys:["callingDate","message","callingStatus","callingRemark","emailSent"]},{title:"Interview schedule & outcome",keys:["date","timeSlot","status","cancellationReason","feedback","cvReceived","score"]}].map(group=><section key={group.title} className="rounded-lg border p-3"><h3 className="mb-3 text-sm font-semibold">{group.title}</h3><dl className="grid gap-3 sm:grid-cols-2">{fields.filter(([field])=>group.keys.includes(field)).map(([field,label])=><div key={field} className={"min-w-0 "+(["callingRemark","cancellationReason","feedback"].includes(field)?"sm:col-span-2":"")}><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-sm">{detail[field]||"NA"}</dd></div>)}</dl></section>)}
          <DialogFooter><Button type="button" variant="outline" onClick={()=>setDetailId(null)}>Close</Button>{canEditRecord(detail)&&<Button type="button" onClick={()=>{setDetailId(null);openRecord(detail);}}>Edit permitted fields</Button>}</DialogFooter>
        </div>}
      </DialogContent></Dialog>
      <Dialog open={isAdmin&&Boolean(assignment)} onOpenChange={open=>{if(!open&&!assign.isPending)setAssignment(null);}}><DialogContent className="w-[95vw] max-w-2xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Share individual candidate</DialogTitle><DialogDescription>{assignment?.name||"Unnamed candidate"} · Select active employees and choose a permission for each. No whole-sheet access is required.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2"><span className="text-sm font-medium">{selectedRecipients.length} selected</span><span className="text-xs text-muted-foreground">Only this candidate will be shared</span></div>
          <Input aria-label="Search assignment recipients" placeholder="Search by employee name or department…" value={recipientSearch} onChange={e=>setRecipientSearch(e.target.value)}/>
          {recipients.isLoading&&<p className="text-sm text-muted-foreground">Loading employees…</p>}
          <div className="max-h-64 space-y-2 overflow-y-auto rounded-lg border p-3">
            {(recipients.data??[]).filter(u=>normalizeSheetText(u.name+" "+(u.email??"")+" "+(u.department??"")).includes(normalizeSheetText(recipientSearch))).map(u=>{
              const selected=selectedRecipients.includes(u.id);
              return <div key={u.id} className="flex flex-wrap items-center gap-3 rounded-md border p-2">
                <label className="flex min-w-40 flex-1 items-center gap-3"><input type="checkbox" checked={selected} disabled={assign.isPending} onChange={e=>setSelectedRecipients(prev=>e.target.checked?[...new Set([...prev,u.id])]:prev.filter(id=>id!==u.id))}/><span className="min-w-0"><span className="block text-sm font-medium">{u.name}</span><span className="block text-xs text-muted-foreground">{u.department??"Unassigned"} · {u.email}</span></span></label>
                <select aria-label={"Candidate permission for "+u.name} className="rounded-md border bg-background px-2 py-1 text-sm" disabled={!selected||assign.isPending} value={recipientPermissions[u.id]??"view"} onChange={e=>setRecipientPermissions(prev=>({...prev,[u.id]:e.target.value as "view"|"edit"}))}><option value="view">Viewer</option><option value="edit">Editor</option></select>
              </div>;
            })}
            {!recipients.isLoading&&!(recipients.data??[]).some(u=>normalizeSheetText(u.name+" "+(u.email??"")+" "+(u.department??"")).includes(normalizeSheetText(recipientSearch)))&&<p className="text-sm text-muted-foreground">No matching active employees. Check Team settings.</p>}
            {assignment?.assignments.filter(a=>!recipients.data?.some(u=>u.id===a.userId)).map(a=><label key={a.userId} className="flex items-center gap-2 rounded border p-2 text-sm"><input type="checkbox" checked={selectedRecipients.includes(a.userId)} disabled={assign.isPending||recipients.isLoading} onChange={e=>setSelectedRecipients(prev=>e.target.checked?[...new Set([...prev,a.userId])]:prev.filter(id=>id!==a.userId))}/><span>{a.name} · Inactive or unavailable account — uncheck to remove.</span></label>)}
          </div>
          <p className="text-xs text-muted-foreground">Viewer: read only. Editor: may update all 17 fields on this candidate — including name, phone, email, course, month, outreach, booking, interview outcome, feedback, CV status, Rating and Email sent — regardless of department. This does not grant access to other candidates or change whole-sheet permissions. An explicit Viewer grant also makes this candidate read-only for an existing sheet editor.</p>
          <label className="block space-y-1 text-sm font-medium">Custom message / work instructions <span className="font-normal text-muted-foreground">(optional)</span><textarea className="block w-full rounded-md border bg-background p-3 text-sm font-normal" rows={4} maxLength={2000} value={assignmentMessage} disabled={assign.isPending} onChange={e=>setAssignmentMessage(e.target.value)} placeholder="Enter instructions for the selected employees…"/></label>
          <div className="flex justify-between gap-2 text-xs text-muted-foreground"><span>New message applies to all selected recipients; leave blank to preserve existing instructions.</span><span>{assignmentMessage.length}/2000</span></div>
          {assignment?.assignments.some(a=>!selectedRecipients.includes(a.userId))&&<p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">Saving removes {assignment.assignments.filter(a=>!selectedRecipients.includes(a.userId)).length} individual share(s). Legacy defaults cannot grant access to removed assignments.</p>}
        </div>
        {recipients.error&&<p role="alert" className="text-sm text-red-700">{recipients.error.message}</p>}{assign.error&&<p role="alert" className="text-sm text-red-700">{assign.error.message}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={assign.isPending} onClick={()=>setAssignment(null)}>Cancel</Button><Button type="button" disabled={assign.isPending||recipients.isLoading||Boolean(recipients.error)||(!selectedRecipients.length&&Boolean(assignmentMessage.trim()))||selectedRecipients.some(id=>!recipients.data?.some(u=>u.id===id))} onClick={()=>assign.mutate()}>{assign.isPending?"Saving…":"Save sharing ("+selectedRecipients.length+")"}</Button></DialogFooter>
      </DialogContent></Dialog>
      <Dialog open={canEdit&&Boolean(rowEdit)} onOpenChange={open=>{if(!open&&!rowSave.isPending)setRowEdit(null);}}><DialogContent className="max-h-[90dvh] w-[95vw] max-w-3xl overflow-y-auto p-4 sm:p-6">
        <DialogHeader><DialogTitle>Edit candidate record</DialogTitle><DialogDescription>{rowEdit?.record.name||"Unnamed candidate"} · Record #{rowEdit?rowEdit.record.rowNumber-1:""} · Saved directly to MongoDB</DialogDescription></DialogHeader>
        {rowEdit&&<form className="space-y-5" onSubmit={e=>{e.preventDefault();rowSave.mutate();}}>
          {[{title:"Candidate profile",keys:["name","phone","email","course","month"]},{title:"Outreach & booking",keys:["callingDate","message","callingStatus","callingRemark","date","timeSlot","emailSent"]},{title:"Interview outcome",keys:["status","cancellationReason","feedback","cvReceived","score"]}].map(group=><section key={group.title} className="space-y-3 rounded-xl border p-3"><h3 className="text-sm font-semibold">{group.title}</h3>{group.title==="Interview outcome"&&<p className="text-xs text-muted-foreground">Assigned HR records completion, pending reasons, feedback, CV status and Rating. Assigned Backend records cancellation and its reason. An explicit Editor can update every candidate field, regardless of department. Set the status and reason together.</p>}<div className="grid gap-3 sm:grid-cols-2">{fields.filter(([field])=>group.keys.includes(field)).map(([field,label])=><label key={field} className={"space-y-1 text-xs font-medium "+(["feedback","callingRemark","cancellationReason"].includes(field)?"sm:col-span-2":"")}>{label}
          {choiceOptions(field)?<select aria-label={label} className="block w-full rounded-md border bg-background p-2 text-sm" value={rowEdit.values[field]??""} disabled={rowSave.isPending||!fieldAllowed(rowEdit.record,field)} onChange={e=>setRowEdit(prev=>prev?{...prev,values:{...prev.values,[field]:e.target.value}}:null)}><option value="" disabled>Select status</option>{rowEdit.record[field]&&!choiceOptions(field)?.some(option=>option===rowEdit.record[field])&&<option value={rowEdit.record[field]} disabled>{rowEdit.record[field]} (existing value)</option>}{choiceOptions(field)?.map(option=><option key={option} value={option}>{option}</option>)}</select>:pickerKind(field)?<div className="space-y-1"><div className="flex items-center gap-2"><Input type={pickerKind(field)??"text"} step={field==="timeSlot"?1:undefined} aria-label={label} value={pickerValue(field,rowEdit.values[field]??"")} disabled={rowSave.isPending||!fieldAllowed(rowEdit.record,field)} onChange={e=>setRowEdit(prev=>prev?{...prev,values:{...prev.values,[field]:pickerStoredValue(field,e.target.value)}}:null)}/><Button type="button" size="sm" variant="outline" disabled={rowSave.isPending||!fieldAllowed(rowEdit.record,field)||!rowEdit.values[field]} onClick={()=>setRowEdit(prev=>prev?{...prev,values:{...prev.values,[field]:""}}:null)}>Clear</Button></div>{rowEdit.values[field]&&!pickerValue(field,rowEdit.values[field]??"")&&<p className="text-xs text-amber-700">Existing value: {rowEdit.values[field]} — select a valid value to replace it.</p>}<p className="text-xs font-normal text-muted-foreground">{field==="timeSlot"?"Select the intended time; confirm AM/PM for imported slots.":"Leave empty if no date is recorded."}</p></div>:field==="status"?<select className="block w-full rounded-md border bg-background p-2 text-sm" value={rowEdit.values.status??""} disabled={rowSave.isPending||!fieldAllowed(rowEdit.record,field)} onChange={e=>setRowEdit(prev=>prev?{...prev,values:{...prev.values,status:e.target.value}}:null)}><option value="">NA</option>{rowEdit.record.status&&!MOCK_OUTCOMES.some(s=>s===rowEdit.record.status)&&<option value={rowEdit.record.status}>{rowEdit.record.status}</option>}{MOCK_OUTCOMES.filter(s=>isAdmin||profile.role==="admin"||explicitEditor(rowEdit.record)||(profile.department==="Backend"?s==="Cancelled":s!=="Cancelled")||s===rowEdit.record.status).map(s=><option key={s} value={s}>{s}</option>)}</select>:["feedback","callingRemark","cancellationReason"].includes(field)?<textarea rows={3} className="block w-full rounded-md border bg-background p-2 text-sm font-normal" maxLength={2000} value={rowEdit.values[field]??""} disabled={rowSave.isPending||!fieldAllowed(rowEdit.record,field,rowEdit.values.status??"")} onChange={e=>setRowEdit(prev=>prev?{...prev,values:{...prev.values,[field]:e.target.value}}:null)} placeholder="NA"/>:<Input maxLength={2000} value={rowEdit.values[field]??""} disabled={rowSave.isPending||!fieldAllowed(rowEdit.record,field,rowEdit.values.status??"")} onChange={e=>setRowEdit(prev=>prev?{...prev,values:{...prev.values,[field]:e.target.value}}:null)} placeholder="NA"/>}</label>)}</div></section>)}
          {rowSave.error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{rowSave.error.message}</p>}
          <DialogFooter><Button type="button" variant="outline" disabled={rowSave.isPending} onClick={()=>setRowEdit(null)}>Cancel</Button><Button type="submit" disabled={rowSave.isPending||!fields.some(([field])=>(rowEdit.values[field]??"")!==rowEdit.record[field])}>{rowSave.isPending?"Saving…":"Save all changes"}</Button></DialogFooter>
        </form>}
      </DialogContent></Dialog>
    </CardContent>
  </Card>;
}
