import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { listMockSheetRecipients, setMockSheetRecipient } from "@/lib/backend/mock-access";
import { useSessionProfile } from "@/lib/auth/session-context";

export function MockSheetSharing(){
  const profile=useSessionProfile();
  const qc=useQueryClient();
  const [open,setOpen]=useState(false);
  const [search,setSearch]=useState("");
  const [selected,setSelected]=useState<{id:string;permission:"none"|"view"|"edit"}|null>(null);
  const key=["mock-sheet-recipients",profile.id];
  const q=useQuery({queryKey:key,queryFn:()=>listMockSheetRecipients(),enabled:open&&profile.role==="admin",staleTime:0});
  const save=useMutation({mutationFn:async()=>{
    if(!selected)throw new Error("Select an employee and permission");
    return setMockSheetRecipient({data:{userId:selected.id,permission:selected.permission}});
  },onSuccess:async()=>{setSelected(null);await qc.invalidateQueries({queryKey:key});await qc.invalidateQueries({queryKey:["mock-sheet-access"]});}});
  if(profile.role!=="admin")return null;
  const members=(q.error?[]:q.data??[]).filter(u=>[u.name,u.email,u.department??""].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  return <>
    <Button type="button" variant="outline" onClick={()=>{setOpen(true);setSelected(null);setSearch("");save.reset();}}><Share2/> Share whole sheet</Button>
    <Dialog open={open} onOpenChange={value=>{if(!save.isPending)setOpen(value);}}>
      <DialogContent className="w-[95vw] max-w-2xl max-h-[90dvh] overflow-auto">
        <DialogHeader><DialogTitle>Share whole candidate sheet</DialogTitle><DialogDescription>Give a team member access to the entire candidate sheet (all records), not just individually assigned rows. Choose Viewer for read-only access or Editor to allow edits. Individual row permissions still take precedence when set.</DialogDescription></DialogHeader>
        <Input aria-label="Search employees" placeholder="Search name, department or email" value={search} onChange={e=>setSearch(e.target.value)}/>
        {q.isLoading&&<p className="text-sm text-muted-foreground">Loading employees…</p>}
        {q.error&&<p role="alert" className="text-sm text-red-700">{q.error.message}</p>}
        <div className="max-h-[50vh] divide-y overflow-auto rounded-lg border">
          {members.map(u=><div key={u.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
            <div className="min-w-0 flex-1"><p className="text-sm font-medium">{u.name}</p><p className="text-xs text-muted-foreground break-all">{u.department||"Unassigned"} · {u.email}</p><p className="mt-1 text-xs text-muted-foreground">Current access: {u.permission==="none"?"No access":u.permission==="view"?"Viewer (whole sheet)":"Editor (whole sheet)"}</p></div>
            <select aria-label={"Access for "+u.name} className="rounded-md border bg-background p-2 text-sm" disabled={save.isPending} value={selected?.id===u.id?selected.permission:u.permission} onChange={e=>{save.reset();setSelected({id:u.id,permission:e.target.value as "none"|"view"|"edit"});}}>
              <option value="none">No access</option><option value="view">Viewer (whole sheet)</option><option value="edit">Editor (whole sheet)</option>
            </select>
            <Button type="button" size="sm" disabled={save.isPending||selected?.id!==u.id||selected.permission===u.permission} onClick={()=>save.mutate()}>Apply</Button>
          </div>)}
          {!q.isLoading&&!members.length&&!q.error&&<p className="p-4 text-sm text-muted-foreground">No matching active employees.</p>}
        </div>
        {save.error&&<p role="alert" className="text-sm text-red-700">{save.error.message}</p>}
        {save.isSuccess&&<p role="status" className="text-sm text-emerald-700">Whole-sheet access updated. The selected member can now see the sheet in Candidates / Shared With Me.</p>}
      </DialogContent>
    </Dialog>
  </>;
}
