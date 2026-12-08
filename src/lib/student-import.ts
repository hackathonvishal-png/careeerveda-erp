import {readDelimited,prepareMockImport} from "./mock-import";
import {headerKey,normalizeSheetText,normalizePhone} from "./sheet-quality";
import {isMissingMockValue,normalizeIntakeMonth,detectMockColumns} from "./mock-sheet";

export const STUDENT_CSV_HEADERS=["Customer Name","Customer Email","Customer Phone","Course","Month"] as const;
export const studentFields=["name","email","phone","course","month"] as const;
export type StudentImportRow=Record<typeof studentFields[number],string>;
export type StudentEnrollment=StudentImportRow&{id:string;dataQuality:string[];sourceRow:number|null;version:number};
const aliases=[
 ["Customer Name","Name","Student Name","Full Name","Candidate Name","Name of Student"],
 ["Customer Email","Email","Email ID","Email address","Student Email","Registered Email Address"],
 ["Customer Phone","Phone","Phn no","Mobile Number","Phone Number","Contact Number","Registered Mobile Number","Student Phone"],
 ["Course","Course Name","Program","Program Name","Enrolled Course"],
 ["Month","Batch","Batch Month","Intake Month","Enrollment Month"]
];
export function cleanStudentValue(value:string){
 const s=value.replace(/&(?:nbsp|#160|#x20|#32);/gi," ").replace(/\\([@.])/g,"$1").replace(/[\u200B-\u200D\uFEFF]/g,"").trim();
 return isMissingMockValue(s)?"":s;
}
const validEmail=(s:string)=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
export function studentPhoneKey(s:string){
 const digits=normalizePhone(s);
 return /^[+\d\s().-]+$/.test(s)&&digits.length>=10&&digits.length<=15?digits:"";
}
export function validateStudentImportRow(row:StudentImportRow){
 if(studentFields.some(k=>typeof row[k]!=="string"||row[k].length>500))throw new Error("Each field must contain at most 500 characters.");
 if(![row.name,row.email,row.phone].some(v=>cleanStudentValue(v)))throw new Error("At least one name, email or phone is required.");
}
export function normalizeStudentEnrollment(input:StudentImportRow){
 const raw=Object.fromEntries(studentFields.map(k=>[k,cleanStudentValue(input[k])])) as StudentImportRow;
 validateStudentImportRow(raw);
 const emailKey=validEmail(raw.email)?normalizeSheetText(raw.email):"";
 const phoneKey=studentPhoneKey(raw.phone),nameKey=normalizeSheetText(raw.name);
 const course=["Product Management","Business Analytics","Data Analytics","Gen AI"].find(c=>normalizeSheetText(c)===normalizeSheetText(raw.course))??raw.course;
 const month=normalizeIntakeMonth(raw.month);
 const dataQuality:string[]=[];
 if(!raw.name)dataQuality.push("missing_name");
 if(!raw.email)dataQuality.push("missing_email");else if(!emailKey)dataQuality.push("invalid_email_format");
 if(!raw.phone)dataQuality.push("missing_phone");else if(!phoneKey)dataQuality.push("phone_requires_review");
 if(!course)dataQuality.push("missing_course");if(!month)dataQuality.push("missing_month");else if(!/^(January|February|March|April|May|June|July|August|September|October|November|December)$/.test(month))dataQuality.push("invalid_intake_month");
 // Compatibility with the earlier Mongosh enrollment import, including invalid raw emails.
 const identity=JSON.stringify([nameKey,normalizeSheetText(raw.email),phoneKey||normalizeSheetText(raw.phone),normalizeSheetText(course),normalizeSheetText(month)]);
 return {name:raw.name,email:emailKey,phone:raw.phone,course,month,nameKey,emailKey,phoneKey,sourceValues:{email:raw.email,course:raw.course,month:raw.month},dataQuality,identity};
}
function mapping(row:string[]){
 const keys=row.map(v=>headerKey(cleanStudentValue(v)));
 const matches=aliases.map(group=>keys.map((v,i)=>group.some(a=>headerKey(a)===v)?i:-1).filter(i=>i>=0));
 if(matches.some(m=>m.length!==1))return null;
 const indices=matches.map(m=>m[0]!);
 return new Set(indices).size===5?indices:null;
}
export function prepareStudentImport(input:string){
 if(new TextEncoder().encode(input).byteLength>4000000)throw new Error("File exceeds 4 MB.");
 const text=input.replace(/^\uFEFF/,"").replace(/^sep=[,;\t]\s*(?:\r\n|\n|\r)/i,"");
 let table:string[][]|undefined,indices:number[]|null=null,header=-1;
 for(const delimiter of [",","\t",";"]){
  try{
   const rows=readDelimited(text,delimiter);
   const i=rows.findIndex((r,j)=>j<30&&mapping(r)!==null);
   if(i<0||rows.slice(0,i).some(r=>r.filter(v=>v.trim()).length>1))continue;
   const map=mapping(rows[i]!);if(map){table=rows;indices=map;header=i;break;}
  }catch{/* Try the other delimiters. */}
 }
 if(!table||!indices)throw new Error("Expected five student columns: Customer Name, Customer Email, Customer Phone, Course, Month. You can also upload a Sheet9 mock interview template; company applications require their own module.");
 const sourceHeader=table[header]!;
 const recognized=detectMockColumns(sourceHeader);
 const isSheet9=sourceHeader.some(h=>["sno","serialno","srno","slno","serialnumber","srnumber"].includes(headerKey(h)))&&recognized.callingStatus!==undefined&&recognized.date!==undefined&&recognized.status!==undefined;
 // Reuse the complete candidate parser when a real interview template is detected.
 // It validates serials, detects duplicates, maps reordered headers and rejects unknown populated fields.
 const interviewPreview=isSheet9?prepareMockImport(input):null;
 if(interviewPreview){
  table=[...interviewPreview.rows];
  indices=[1,3,2,4,5];
  header=-1;
 }

 const rows:StudentImportRow[]=[],seen=new Set<string>();let duplicates=interviewPreview?.duplicates??0,flagged=0;
 for(let i=header+1;i<table.length;i++){
  const row=table[i]!;
  if(!row.some(v=>cleanStudentValue(v)))continue;
  const next=interviewPreview?null:mapping(row);if(next){indices=next;continue;}
  const allowed=new Set(indices);
  if(!interviewPreview&&row.some((v,j)=>!allowed.has(j)&&cleanStudentValue(v)))throw new Error("Row "+(i+1)+": unexpected populated column.");
  const record=Object.fromEntries(studentFields.map((k,j)=>[k,cleanStudentValue(row[indices![j]!]??"")])) as StudentImportRow;
  let normalized:ReturnType<typeof normalizeStudentEnrollment>;
  try{normalized=normalizeStudentEnrollment(record);}catch(e){throw new Error("Row "+(i+1)+": "+(e instanceof Error?e.message:"Invalid student"));}
  if(seen.has(normalized.identity)){duplicates++;continue;}
  seen.add(normalized.identity);rows.push(record);
  if(normalized.dataQuality.length)flagged++;
  if(rows.length>5000)throw new Error("Import at most 5,000 enrollments per file.");
 }
 if(!rows.length)throw new Error("No student records found.");
 return {rows,duplicates,flagged,template:interviewPreview?"sheet9" as const:"student" as const,interviewRows:interviewPreview?.rows??[]};
}
