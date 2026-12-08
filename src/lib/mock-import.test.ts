import { describe, expect, it } from "vitest";
import { prepareMockImport, decodeMockImport, mockImportBatches } from "./mock-import";
import { SHEET9_HEADERS } from "./mock-sheet";
const row=["1","Synthetic candidate","+91 9000000000","","Data Analytics","June","01/12/2026","","booked","Call, confirm","03/12/2026","10:30:00","","","Line 1\nLine 2 with \"quotes\"","","",""];
const csv=(rows:readonly (readonly string[])[],delimiter=",")=>rows.map(r=>r.map(v=>'"'+v.replace(/"/g,'""')+'"').join(delimiter)).join("\r\n");
describe("Sheet9 import",()=>{
 it("accepts legacy exports and preserves the new Email sent column",()=>{
  expect(prepareMockImport(csv([SHEET9_HEADERS.slice(0,16),row.slice(0,16)])).rows).toEqual([row.slice(0,16)]);
  expect(prepareMockImport(csv([SHEET9_HEADERS.slice(0,17),row.slice(0,17)])).rows).toEqual([row.slice(0,17)]);
  const updated=[...row];updated[15]="Yes";updated[17]="Not yet";
  expect(prepareMockImport(csv([SHEET9_HEADERS,updated])).rows).toEqual([updated]);
 });
 it("reads UTF-8 BOM CSV, commas, escaped quotes, line breaks and blank fields",()=>{
  expect(prepareMockImport("\uFEFF"+csv([SHEET9_HEADERS,row])).rows).toEqual([row]);
 });
 it("reads tab and semicolon delimiters, reordered columns and repeated headers",()=>{
  const reverse=(r:readonly string[])=>[...r].reverse();
  expect(prepareMockImport(csv([reverse(SHEET9_HEADERS),reverse(row)],"\t")).rows).toEqual([row]);
  expect(prepareMockImport("sep=;\r\n"+csv([SHEET9_HEADERS,row],";")).rows).toEqual([row]);
 });
 it("ignores identical repeated rows and rejects conflicting serials",()=>{
  expect(prepareMockImport(csv([SHEET9_HEADERS,row,SHEET9_HEADERS,row])).duplicates).toBe(1);
  expect(()=>prepareMockImport(csv([SHEET9_HEADERS,row,row.map((v,i)=>i===1?"Different":v)]))).toThrow(/conflicting duplicate/);
 });
 it("rejects missing identities and extra populated columns",()=>{
  expect(()=>prepareMockImport(csv([SHEET9_HEADERS,row.map((v,i)=>i>=1&&i<=3?"NA":v)]))).toThrow(/name, phone or email/);
  expect(()=>prepareMockImport(csv([SHEET9_HEADERS,[...row,"unexpected"]]))).toThrow(/unexpected populated/);
 });
 it("accepts a missing or NA serial so the server can assign the next free number",()=>{
  const na=row.map((v,i)=>i===0?"NA":v);
  const blank=row.map((v,i)=>i===0?"":v);
  expect(prepareMockImport(csv([SHEET9_HEADERS,na])).rows[0]?.[0]).toBe("");
  expect(prepareMockImport(csv([SHEET9_HEADERS,blank])).rows[0]?.[0]).toBe("");
  expect(()=>prepareMockImport(csv([SHEET9_HEADERS,row.map((v,i)=>i===0?"zero":v)]))).toThrow(/S.No/);
 });
 it("accepts sheets with no S.No column and leaves the serial for the server",()=>{
  const preview=prepareMockImport(csv([SHEET9_HEADERS.slice(1),row.slice(1)]));
  expect(preview.rows).toHaveLength(1);
  expect(preview.rows[0]?.[0]).toBe("");
  expect(preview.rows[0]).toHaveLength(SHEET9_HEADERS.length);
  expect(preview.rows[0]?.[1]).toBe(row[1]);
 });
 it("supports trailing empty cells and Unicode decoding",()=>{
  expect(prepareMockImport(csv([SHEET9_HEADERS,row.slice(0,-1)])).rows).toEqual([row]);
  expect(decodeMockImport(new TextEncoder().encode("Name,नाम"))).toBe("Name,नाम");
 });
 it("bounds request batches and preserves every row",()=>{
  const rows=Array.from({length:270},(_,i)=>[String(i+1),...row.slice(1)]);
  const batches=mockImportBatches(rows);
  expect(batches.flat()).toEqual(rows);
  expect(batches.every(b=>b.length<=25)).toBe(true);
 });
});

it("accepts multiple missing source serials and deduplicates exact repeated rows",()=>{
 const first=[...row];first[0]="NA";
 const second=[...row];second[0]="";second[1]="Another student";second[2]="9000000001";
 const result=prepareMockImport(csv([SHEET9_HEADERS,first,second,first]));
 expect(result.rows).toHaveLength(2);
 expect(result.rows.map(r=>r[0])).toEqual(["",""]);
 expect(result.duplicates).toBe(1);
});
