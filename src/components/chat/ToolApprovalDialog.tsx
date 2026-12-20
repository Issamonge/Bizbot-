import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { buildApprovalRequest, approvalPrompt, type ApprovalRequest } from "@/lib/toolApproval";

export interface ToolApprovalDialogProps {
  open: boolean;
  tool: string;
  input: string;
  onDecision: (approved: boolean) => void;
}

export function ToolApprovalDialog({ open, tool, input, onDecision }: ToolApprovalDialogProps) {
  const [req] = useState<ApprovalRequest>(() => buildApprovalRequest(tool, input));
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onDecision(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Approve {tool}</DialogTitle>
          <DialogDescription className="whitespace-pre-wrap font-mono text-xs">
            {approvalPrompt(req)}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onDecision(false)}>
            Deny
          </Button>
          <Button onClick={() => onDecision(true)}>Approve</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
