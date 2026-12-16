"use client"

import React, { useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Check, ChevronsUpDown, Loader2, Search, X } from "lucide-react"
import { cn } from "@/lib/utils"
import type { Ingredient } from "@/lib/firestore"
import { getEffectiveIngredientPrice } from "@/lib/firestore"
import { stockService } from "@/lib/firestore/stockService"
import { getCanonicalIngredientUnit } from "@/lib/stock-management"

interface StockIngredientPickerProps {
  ingredients: Ingredient[]
  value: string
  onChange: (ingredientId: string) => void
  storeAliasesByMaster: Record<string, string[]>
  sqlAliasesByMaster: Record<string, string[]>
  targetDate?: string
  placeholder?: string
  disabled?: boolean
}

export function StockIngredientPicker({
  ingredients,
  value,
  onChange,
  storeAliasesByMaster,
  sqlAliasesByMaster,
  targetDate,
  placeholder = "Search ERP / Store / Old SQL ingredient...",
  disabled = false,
}: StockIngredientPickerProps) {
  const [open, setOpen] = useState(false)
  const [queryText, setQueryText] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [isSearching, setIsSearching] = useState(false)
  const [cacheMeta, setCacheMeta] = useState<{
    cacheSource: "redis" | "memory" | "miss"
    latencyMs: number
  } | null>(null)
  const [highlightedIdx, setHighlightedIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const selected = useMemo(
    () => ingredients.find((i) => i.id === value) || null,
    [ingredients, value]
  )

  useEffect(() => {
    if (!open) return
    const handleOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", handleOutside)
    return () => document.removeEventListener("mousedown", handleOutside)
  }, [open])

  useEffect(() => {
    if (open) {
      setHighlightedIdx(0)
      requestAnimationFrame(() => {
        inputRef.current?.focus()
      })
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const trimmed = queryText.trim()
    if (!trimmed) {
      setDebouncedQuery("")
      setIsSearching(false)
      return
    }

    let cancelled = false
    setIsSearching(true)
    const timer = setTimeout(async () => {
      try {
        const res = await stockService.searchIngredientsCached(trimmed, 80)
        if (!cancelled) {
          setCacheMeta({ cacheSource: res.cacheSource, latencyMs: res.latencyMs })
        }
      } catch {
        // Silent fallback to local 3-way index
      } finally {
        if (!cancelled) {
          setDebouncedQuery(queryText)
          setIsSearching(false)
        }
      }
    }, 150)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, queryText])

  const { filteredItems, totalMatches } = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase()
    if (!q) {
      const sorted = [...ingredients].sort((a, b) => a.name.localeCompare(b.name))
      return {
        filteredItems: sorted.slice(0, 80),
        totalMatches: sorted.length,
      }
    }

    const scored: Array<{ ing: Ingredient; score: number }> = []
    for (const ing of ingredients) {
      const nm = (ing.name || "").toLowerCase()
      const store = storeAliasesByMaster[ing.id] || []
      const sql = sqlAliasesByMaster[ing.id] || []

      let score = 0
      if (nm === q) score = 100
      else if (nm.startsWith(q)) score = 90
      else if (nm.includes(q)) score = 70
      else if (store.some((s) => s.toLowerCase().includes(q))) score = 50
      else if (sql.some((s) => s.toLowerCase().includes(q))) score = 40

      if (score > 0) {
        scored.push({ ing, score })
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return a.ing.name.localeCompare(b.ing.name)
    })

    return {
      filteredItems: scored.slice(0, 80).map((s) => s.ing),
      totalMatches: scored.length,
    }
  }, [ingredients, debouncedQuery, storeAliasesByMaster, sqlAliasesByMaster])

  const selectIngredient = (ingId: string) => {
    onChange(ingId)
    setOpen(false)
    setQueryText("")
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setHighlightedIdx((prev) => Math.min(prev + 1, Math.max(0, filteredItems.length - 1)))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setHighlightedIdx((prev) => Math.max(0, prev - 1))
    } else if (e.key === "Enter") {
      e.preventDefault()
      const target = filteredItems[highlightedIdx] || filteredItems[0]
      if (target) selectIngredient(target.id)
    } else if (e.key === "Escape") {
      e.preventDefault()
      setOpen(false)
    }
  }

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen((prev) => !prev)}
          className="w-full justify-between text-left font-normal h-9 px-3 bg-white hover:bg-slate-50 border-slate-300 text-slate-900"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span className={cn("truncate", !selected && "text-slate-500")}>
              {selected
                ? `${selected.name} (${getCanonicalIngredientUnit(selected)} · ₹${getEffectiveIngredientPrice(selected, targetDate).price.toFixed(2)})`
                : ingredients.length === 0
                  ? "Loading ingredients..."
                  : placeholder}
            </span>
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
        {selected && !disabled && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Clear selected ingredient"
            onClick={() => {
              onChange("")
              setQueryText("")
              setOpen(true)
            }}
            className="h-9 w-8 shrink-0 text-slate-400 hover:text-slate-700"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>

      {open && (
        <div
          className="absolute left-0 top-full mt-1 z-[60] w-full min-w-[340px] sm:w-[440px] rounded-lg border border-slate-200 bg-white shadow-xl"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2 border-b px-3 py-2 bg-slate-50/70 rounded-t-lg">
            {isSearching ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600" />
            ) : (
              <Search className="h-4 w-4 shrink-0 text-slate-400" />
            )}
            <Input
              ref={inputRef}
              value={queryText}
              onChange={(e) => {
                setQueryText(e.target.value)
                setHighlightedIdx(0)
              }}
              onKeyDown={handleKeyDown}
              placeholder="Type ERP name, Store name, or Old SQL name..."
              className="h-7 border-0 bg-transparent p-0 text-xs shadow-none focus-visible:ring-0"
            />
            {queryText && (
              <button
                type="button"
                onClick={() => {
                  setQueryText("")
                  setDebouncedQuery("")
                  setIsSearching(false)
                  inputRef.current?.focus()
                }}
                className="text-slate-400 hover:text-slate-700 p-0.5"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="px-3 py-1 border-b bg-slate-50/40 text-[10px] text-slate-500 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5">
              {isSearching ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin text-indigo-600" />
                  <span className="text-indigo-700 font-medium">Searching Redis index...</span>
                </>
              ) : totalMatches === 0 ? (
                "No matches"
              ) : (
                `Showing ${filteredItems.length} of ${totalMatches} matches (Main ERP · Store · SQL)`
              )}
            </span>
            <span className="inline-flex items-center gap-1.5 shrink-0">
              {cacheMeta && debouncedQuery.trim() && !isSearching && (
                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-medium">
                  {cacheMeta.cacheSource === "redis" ? "Redis" : "Cache"} {cacheMeta.latencyMs}ms
                </span>
              )}
              <span>Enter to select</span>
            </span>
          </div>

          <div className="max-h-72 overflow-y-auto p-1">
            {filteredItems.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                No matching ingredient found for &quot;{queryText}&quot;.
              </div>
            ) : (
              filteredItems.map((ing, idx) => {
                const unit = getCanonicalIngredientUnit(ing)
                const rate = getEffectiveIngredientPrice(ing, targetDate).price
                const storeAliases = storeAliasesByMaster[ing.id] || []
                const sqlAliases = sqlAliasesByMaster[ing.id] || []
                const isSelected = value === ing.id
                const isHighlighted = idx === highlightedIdx

                return (
                  <button
                    key={ing.id}
                    type="button"
                    onMouseEnter={() => setHighlightedIdx(idx)}
                    onClick={() => selectIngredient(ing.id)}
                    className={cn(
                      "w-full text-left flex flex-col items-start gap-0.5 rounded-md px-2.5 py-2 transition-colors",
                      isHighlighted
                        ? "bg-indigo-50 text-slate-900"
                        : "hover:bg-slate-50 text-slate-800",
                      isSelected && "bg-indigo-50/80"
                    )}
                  >
                    <div className="flex items-center w-full justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-medium text-xs truncate">
                        <Check
                          className={cn(
                            "h-3.5 w-3.5 shrink-0",
                            isSelected ? "opacity-100 text-indigo-600" : "opacity-0"
                          )}
                        />
                        <span className="truncate">{ing.name}</span>
                      </span>
                      <span className="text-[11px] font-medium text-slate-600 shrink-0 tabular-nums">
                        ₹{rate.toFixed(2)}/{unit}
                      </span>
                    </div>
                    {(storeAliases.length > 0 || sqlAliases.length > 0) && (
                      <div className="pl-5 text-[10px] text-slate-500 truncate max-w-full">
                        {storeAliases.length > 0 && `Store: ${storeAliases[0]}`}
                        {storeAliases.length > 0 && sqlAliases.length > 0 && " · "}
                        {sqlAliases.length > 0 && `SQL: ${sqlAliases[0]}`}
                      </div>
                    )}
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}
