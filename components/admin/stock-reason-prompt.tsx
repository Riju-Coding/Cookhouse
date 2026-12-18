"use client"

import React, { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { toast } from "@/hooks/use-toast"
import {
  isStockChangePending,
  registerStockReasonPrompt,
  StockReasonCancelledError,
} from "@/lib/stock-change-client"

/** Shows the right toast for a failed or held stock write. */
export function reportStockWriteError(err: unknown, failedTitle: string): void {
  if (isStockChangePending(err)) {
    toast({ title: `Sent for approval: ${err.request.requestNo}`, description: err.message })
    return
  }
  if (err instanceof StockReasonCancelledError) {
    toast({ title: "Nothing changed", description: err.message })
    return
  }
  toast({ title: failedTitle, description: (err as Error)?.message, variant: "destructive" })
}

/**
 * Mount once on the stock page: when the server needs a reason for a stock change, this dialog
 * asks for it and the change is sent again with the reason.
 */
export function StockReasonPromptHost() {
  const [message, setMessage] = useState<string | null>(null)
  const [reason, setReason] = useState("")
  const resolver = useRef<((value: string | null) => void) | null>(null)

  useEffect(
    () =>
      registerStockReasonPrompt(
        (msg) =>
          new Promise<string | null>((resolve) => {
            resolver.current?.(null)
            resolver.current = resolve
            setReason("")
            setMessage(msg)
          })
      ),
    []
  )

  const finish = (value: string | null) => {
    resolver.current?.(value)
    resolver.current = null
    setMessage(null)
  }

  return (
    <Dialog open={message !== null} onOpenChange={(open) => !open && finish(null)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Why is this being changed?</DialogTitle>
          <DialogDescription className="text-xs">{message}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label className="text-xs">Reason (saved with the change and shown to approvers)</Label>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={3}
            placeholder="e.g. Bakery slip for 10 Dec was entered twice"
            autoFocus
          />
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => finish(null)}>
            Cancel
          </Button>
          <Button size="sm" disabled={!reason.trim()} onClick={() => finish(reason.trim())}>
            Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
