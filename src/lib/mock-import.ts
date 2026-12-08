import { detectMockColumns, isMissingMockValue, parseMockSheet, SHEET9_HEADERS, type MockField } from "./mock-sheet";
import { headerKey } from "./sheet-quality";

const columns:MockField[]=["name","phone","email","course","month","callingDate","message","callingStatus","callingRemark","date","timeSlot","status","cancellationReason","feedback","cvReceived","score","emailSent"];
// Partial templates are safe when they identify a row and include a contact header.
// All missing optional fields are represented as empty cells and never overwrite stored values.
const serialKeys=new Set(["sno","serialno","srno","slno","serialnumber","srnumber"]);
export type ImportPreview={rows:string[][];duplicates:number;format:string};
const clean=(v:string)=>v.replace(/&(?:nbsp|#160|#x20|#32);/gi," ").trim();
const key=(v:string)=>headerKey(clean(v));

export function readDelimited(text:string,delimiter:string):string[][]{
  const rows:string[][]=[];
  let row:string[]=[],cell="",quoted=false,closed=false;
  function pushCell(){row.push(cell);cell="";closed=false;}
  function pushRow(){pushCell();rows.push(row);row=[];}
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}
      else cell+=ch;
    }else if(ch===delimiter)pushCell();
    else if(ch==="\r"||ch==="\n"){if(ch==="\r"&&text[i+1]==="\n")i++;pushRow();}
    else if(closed){if(ch!==" "&&ch!=="\t")throw new Error("Unexpected character after quoted field at row "+(rows.length+1));}
    else if(ch==='"'&&!cell.trim()){cell="";quoted=true;}
    else cell+=ch;
  }
  if(quoted)throw new Error("Unclosed quoted field at row "+(rows.length+1));
  if(row.length||cell||closed)pushRow();
  return rows;
}
function mapping(row:string[]){
  const serial=row.map((v,i)=>serialKeys.has(key(v))?i:-1).filter(i=>i>=0);
  const recognized=detectMockColumns(row);
  // Accept partial templates (contact + at least one field) and sheets that
  // omit the S.No column, but never accept two serial-like headers.
  if(serial.length>1||(recognized.email===undefined&&recognized.phone===undefined)||Object.keys(recognized).length<2)return null;
  const indices=[serial[0]??-1,...columns.map(field=>recognized[field]??-1)];
  const used=indices.filter(index=>index>=0);
  if(new Set(used).size!==used.length)return null;
  // Drop trailing optional columns absent from older exports.
  while(indices.length>16&&indices[indices.length-1]===-1)indices.pop();
  return indices;
}
export function validateMockImportRow(cells:string[],rowNumber:number){
  const label="Row "+rowNumber+": ";
  if(cells.length<16||cells.length>SHEET9_HEADERS.length)throw new Error(label+"expected 16 to 18 fields.");
  const serial=(cells[0]??"").trim();
  if(serial&&!isMissingMockValue(serial)&&!/^[1-9][0-9]{0,8}$/.test(serial))throw new Error(label+"S.No must be a positive whole number (1–999999999). Leave it blank or NA to assign the next free number.");
  if(cells.slice(1,4).every(isMissingMockValue))throw new Error(label+"enter at least one name, phone or email.");
  const long=cells.findIndex(v=>v.length>2000);
  if(long>=0)throw new Error(label+SHEET9_HEADERS[long]+" exceeds 2,000 characters.");
  if(parseMockSheet("Sheet9",[[...SHEET9_HEADERS],cells]).records.length!==1)throw new Error(label+"candidate identity could not be read.");
}

export function prepareMockImport(input:string):ImportPreview{
  if(new TextEncoder().encode(input).byteLength>4000000)throw new Error("Import text exceeds 4 MB. Split it into smaller files.");
  const text=input.replace(/^\uFEFF/,"");
  if(!text.trim())throw new Error("Choose a CSV/TSV file or paste the original spreadsheet range.");
  if(text.includes("\0"))throw new Error("Unsupported file encoding. Save the sheet as CSV UTF-8 or TSV.");
  const first=text.split(/\r?\n|\r/).find(line=>line.trim())??"";
  const explicit=first.match(/^sep=([,;\t])\s*$/i);
  const body=explicit?text.slice(text.indexOf(first)+first.length).replace(/^(?:\r\n|\n|\r)/,""):text;
  const delimiters=explicit?[explicit[1]!]:[",","\t",";"];
  let source:string[][]|undefined,indices:number[]|null=null,headerIndex=-1,format="",parseError:unknown;
  for(const delimiter of delimiters){
    try{
      const candidate=readDelimited(body,delimiter);
      // Accept blank rows and title lines before the real header, but never
      // silently discard candidate-shaped rows before it.
      const i=candidate.findIndex((row,index)=>index<30&&mapping(row)!==null);
      if(i<0)continue;
      if(candidate.slice(0,i).some(row=>row.filter(v=>v.trim()).length>1))continue;
      const map=mapping(candidate[i]!);
      if(map){source=candidate;indices=map;headerIndex=i;format=delimiter==="\t"?"TSV":delimiter===";"?"Semicolon CSV":"CSV";break;}
    }catch(error){parseError=error;}
  }
  if(!source||!indices)throw new Error("Could not recognize Sheet9 headers. Include S.No, Email or Phone, and at least one other recognized field. Download the template and save as CSV UTF-8."+(explicit&&parseError instanceof Error?" "+parseError.message:""));
  const rows:string[][]=[],seen=new Map<string,string>();let duplicates=0;
  for(let i=headerIndex+1;i<source.length;i++){
    const row=source[i]!;
    if(!row.some(v=>v.trim()))continue;
    const repeated=mapping(row);
    if(repeated){indices=repeated;continue;}
    const allowed=new Set(indices);
    if(row.some((v,j)=>!allowed.has(j)&&v.trim()))throw new Error("Row "+(i+1)+": unexpected populated column outside the Sheet9 fields.");
    const cells=indices.map(j=>clean(row[j]??""));
    if(isMissingMockValue(cells[0]??""))cells[0]="";
    validateMockImportRow(cells,i+1);
    if(isMissingMockValue(cells[0]??""))cells[0]="";
    const serial=cells[0]!,fingerprint=JSON.stringify(cells);
    const seenKey=serial?"serial:"+serial:"missing:"+fingerprint;
    if(seen.has(seenKey)){if(seen.get(seenKey)!==fingerprint)throw new Error("Row "+(i+1)+": conflicting duplicate S.No "+serial+". Resolve it before importing.");duplicates++;continue;}
    seen.set(seenKey,fingerprint);rows.push(cells);
    if(rows.length>5000)throw new Error("Import at most 5,000 unique records per file.");
  }
  if(!rows.length)throw new Error("The file contains headers but no candidate records.");
  return {rows,duplicates,format};
}
export function decodeMockImport(bytes:Uint8Array){
  if(bytes[0]===0xff&&bytes[1]===0xfe)return new TextDecoder("utf-16le",{fatal:true}).decode(bytes);
  if(bytes[0]===0xfe&&bytes[1]===0xff)return new TextDecoder("utf-16be",{fatal:true}).decode(bytes);
  try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes);}
  catch{throw new Error("File is not UTF-8 or BOM-marked UTF-16. Save as CSV UTF-8 and try again.");}
}
export function mockImportBatches(rows:string[][]){
  const batches:string[][][]=[],encoder=new TextEncoder();
  let batch:string[][]=[],size=0;
  for(const row of rows){
    const bytes=encoder.encode(JSON.stringify(row)).byteLength+64;
    if(batch.length&&(batch.length>=25||size+bytes>64000)){batches.push(batch);batch=[];size=0;}
    batch.push(row);size+=bytes;
  }
  if(batch.length)batches.push(batch);
  return batches;
}
