"use client"

import React from "react"
import { TableCell, TableRow } from "@/components/ui/table"
import { StockEntryForm, type StockFormTarget } from "@/components/admin/stock-entry-form"

export type StockEditMode = "edit" | "delete"

/** The stock entry form as a full-width table row, right under the row being changed. */
export function StockEntryEditRow({
  colSpan,
  target,
  onCancel,
  onDone,
}: {
  colSpan: number
  target: StockFormTarget
  onCancel: () => void
  onDone: () => Promise<void> | void
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className="p-2 bg-white">
        <StockEntryForm target={target} onCancel={onCancel} onDone={onDone} />
      </TableCell>
    </TableRow>
  )
}
