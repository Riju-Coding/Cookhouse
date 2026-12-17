"use client"

import { useState, useMemo, useRef, useEffect } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { Trash2, Edit, Plus, Search, X, ChevronDown, RefreshCw, type LucideIcon } from "lucide-react"
import { toast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"
import {
  EmptyStatePanel,
  FilterToolbar,
  WORKSPACE_TABLE_CLASSES,
  WorkspaceHeader,
  WorkspacePageShell,
  WorkspaceTableCard,
  useAsyncAction,
  useLegacyCacheMeta,
} from "@/components/admin/workspace"

interface Column {
  key: string
  label: string
  render?: (value: any, item: any) => React.ReactNode
}

interface FormField {
  name: string
  label: string
  type: "text" | "select" | "textarea" | "switch" | "searchable-select" | "custom"
  required?: boolean
  options?: { value: string; label: string }[]
  onSearch?: (query: string) => void
  onLoadMore?: () => void
  hasMore?: boolean
  showIf?: (formData: Record<string, any>) => boolean
  getSelectedLabel?: (value: any) => any // allows returning string or an array of objects for chips
  isMulti?: boolean
  renderCustom?: (value: any, onChange: (val: any) => void, formData: Record<string, any>) => React.ReactNode
}

interface CrudTableProps {
  title: string
  data: any[]
  columns: Column[]
  formFields: FormField[]
  onAdd: (data: any) => Promise<void>
  onEdit: (id: string, data: any) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onBulkDelete?: (ids: string[]) => Promise<void>
  isAdding?: boolean
  isEditing?: boolean
  editingId?: string | null
  deletingIds?: Set<string>
  /** Subtitle under the title. */
  description?: React.ReactNode
  /** True while the page is saving (add/edit/delete). Disables the form buttons. */
  loading?: boolean
  /** True during the page's first data load: shows shimmer rows instead of "No data". */
  initialLoading?: boolean
  /** Reloads the data. Adds a Refresh button; its spinner is handled here. */
  onRefresh?: () => Promise<void> | void
  /** Legacy collection name (e.g. "suppliers") to show the Redis/cache badge for. */
  cacheCollection?: string
  icon?: LucideIcon
  /** "page" (default): full sticky page header. "embedded": compact header for use inside tabs/cards. */
  variant?: "page" | "embedded"
}

// Custom component for the Searchable Select (Supports chunk loading & multi-select chips)
function SearchableSelectInput({ 
  field, 
  value, 
  onChange 
}: { 
  field: FormField
  value: any
  onChange: (val: any) => void 
}) {
  const [isOpen, setIsOpen] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [])

  const isMulti = field.isMulti
  const valueArray = Array.isArray(value) ? value : (value ? [value] : [])

  // Render Logic for Chips vs Single Text
  let selectedDisplay: React.ReactNode = "Select an option..."

  if (isMulti) {
    const selectedObjects = field.getSelectedLabel
      ? field.getSelectedLabel(valueArray) // array of {value, label}
      : valueArray.map(v => ({ value: v, label: field.options?.find(o => o.value === v)?.label || v }))

    if (Array.isArray(selectedObjects) && selectedObjects.length > 0) {
      selectedDisplay = (
        <div className="flex flex-wrap gap-1">
          {selectedObjects.map((obj: any) => (
            <span
              key={obj.value}
              className="flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"
              onClick={(e) => e.stopPropagation()} // Prevent dropdown toggle when clicking on chip area
            >
              <span className="max-w-[150px] truncate">{obj.label}</span>
              <X
                className="h-3 w-3 cursor-pointer rounded-full hover:bg-muted-foreground/20 hover:text-destructive"
                onClick={(e) => {
                  e.stopPropagation()
                  onChange(valueArray.filter(v => v !== obj.value))
                }}
              />
            </span>
          ))}
        </div>
      )
    } else {
      selectedDisplay = <span className="text-muted-foreground">Select options...</span>
    }
  } else {
    selectedDisplay = <span className="truncate pr-4">
      {field.getSelectedLabel 
        ? field.getSelectedLabel(value)
        : (field.options?.find(o => o.value === value)?.label || "Select an option...")}
    </span>
  }

  return (
    <div className="relative" ref={dropdownRef}>
      <div
        className="flex min-h-10 w-full items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background cursor-pointer hover:bg-accent/50"
        onClick={() => setIsOpen(!isOpen)}
      >
        <div className="flex-1">{selectedDisplay}</div>
        <ChevronDown className="h-4 w-4 opacity-50 shrink-0 ml-2" />
      </div>
      
      {isOpen && (
        <div className="absolute z-50 mt-1 max-h-60 w-full overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md outline-none animate-in fade-in-80 zoom-in-95">
          <div className="p-2 border-b sticky top-0 bg-popover z-10">
            <div className="relative">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search..."
                className="h-9 pl-8"
                onChange={(e) => field.onSearch && field.onSearch(e.target.value)}
                autoFocus
              />
            </div>
          </div>
          <div
            className="max-h-48 overflow-y-auto p-1"
            onScroll={(e) => {
              const target = e.currentTarget
              if (target.scrollHeight - target.scrollTop <= target.clientHeight + 5) {
                field.onLoadMore && field.onLoadMore()
              }
            }}
          >
            {field.options?.map(opt => {
              const isSelected = isMulti ? valueArray.includes(opt.value) : value === opt.value
              
              return (
                <div
                  key={opt.value}
                  className={`relative flex w-full cursor-pointer select-none items-center gap-2 rounded-sm py-2 px-2 text-sm outline-none hover:bg-accent hover:text-accent-foreground ${
                    isSelected ? 'bg-accent/50 text-accent-foreground font-medium' : ''
                  }`}
                  onClick={() => {
                    if (isMulti) {
                      if (isSelected) {
                        onChange(valueArray.filter(v => v !== opt.value))
                      } else {
                        onChange([...valueArray, opt.value])
                      }
                    } else {
                      onChange(opt.value)
                      setIsOpen(false)
                    }
                  }}
                >
                  {isMulti && (
                    <Checkbox checked={isSelected} tabIndex={-1} aria-hidden="true" className="pointer-events-none" />
                  )}
                  <span className="flex-1 truncate">{opt.label}</span>
                </div>
              )
            })}
            {field.options?.length === 0 && (
              <div className="p-4 text-sm text-muted-foreground text-center">No results found.</div>
            )}
            {field.hasMore && (
              <div className="p-2 text-sm text-muted-foreground text-center animate-pulse flex items-center justify-center gap-2">
                <Spinner className="h-3 w-3" /> Loading more...
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Please try again."
}

export function CrudTable({
  title,
  data,
  columns,
  formFields,
  onAdd,
  onEdit,
  onDelete,
  onBulkDelete,
  isAdding = false,
  isEditing = false,
  editingId = null,
  deletingIds,
  description,
  loading = false,
  initialLoading = false,
  onRefresh,
  cacheCollection,
  icon,
  variant = "page",
}: CrudTableProps) {
  void editingId
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [localEditingId, setLocalEditingId] = useState<string | null>(null)
  const [formData, setFormData] = useState<Record<string, any>>({})
  const [searchQuery, setSearchQuery] = useState("")
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [localDeletingIds, setLocalDeletingIds] = useState<Set<string>>(new Set())
  const cacheMeta = useLegacyCacheMeta(cacheCollection ?? "")

  const filteredData = useMemo(() => {
    if (!searchQuery.trim()) return data

    const query = searchQuery.toLowerCase()
    return data.filter((item) => columns.some((column) => String(item[column.key]).toLowerCase().includes(query)))
  }, [data, searchQuery, columns])

  const isAllSelected = filteredData.length > 0 && selectedIds.size === filteredData.length
  const isIndeterminate = selectedIds.size > 0 && selectedIds.size < filteredData.length

  const refresh = useAsyncAction(async () => {
    if (onRefresh) await onRefresh()
  }, {
    onError: (error) => toast({ title: `Couldn't refresh ${title}`, description: errorMessage(error), variant: "destructive" }),
  })

  const submit = useAsyncAction(async () => {
    if (localEditingId) {
      await onEdit(localEditingId, formData)
    } else {
      await onAdd(formData)
    }
    handleCloseDialog()
  }, {
    onError: (error) => {
      console.error("Error submitting form:", error)
      toast({ title: "Couldn't save", description: errorMessage(error), variant: "destructive" })
    },
  })

  const bulkDelete = useAsyncAction(async () => {
    if (selectedIds.size === 0) return
    if (onBulkDelete) {
      await onBulkDelete(Array.from(selectedIds))
    } else {
      await Promise.all(Array.from(selectedIds).map((id) => onDelete(id)))
    }
    setSelectedIds(new Set())
  }, {
    onError: (error) => {
      console.error("Error bulk deleting:", error)
      toast({ title: "Couldn't delete the selected rows", description: errorMessage(error), variant: "destructive" })
    },
  })

  const isRowDeleting = (id: string) => localDeletingIds.has(id) || Boolean(deletingIds?.has(id))

  const handleDeleteOne = async (id: string) => {
    if (isRowDeleting(id)) return
    setLocalDeletingIds((prev) => new Set(prev).add(id))
    try {
      await onDelete(id)
    } catch (error) {
      console.error("Error deleting:", error)
      toast({ title: "Couldn't delete", description: errorMessage(error), variant: "destructive" })
    } finally {
      setLocalDeletingIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  const handleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(filteredData.map((item) => item.id)))
    }
  }

  const handleSelectOne = (id: string) => {
    const newSelected = new Set(selectedIds)
    if (newSelected.has(id)) {
      newSelected.delete(id)
    } else {
      newSelected.add(id)
    }
    setSelectedIds(newSelected)
  }

  const handleOpenDialog = (item?: any) => {
    if (item) {
      setLocalEditingId(item.id)
      const initialData: Record<string, any> = {}
      formFields.forEach((field) => {
        initialData[field.name] = item[field.name] !== undefined ? item[field.name] : ""
      })
      setFormData(initialData)
    } else {
      setLocalEditingId(null)
      const initialData: Record<string, any> = {}
      formFields.forEach((field) => {
        initialData[field.name] = field.type === "switch" ? false : field.isMulti ? [] : ""
      })
      setFormData(initialData)
    }
    setIsDialogOpen(true)
  }

  function handleCloseDialog() {
    setIsDialogOpen(false)
    setLocalEditingId(null)
    setFormData({})
  }

  const handleInputChange = (field: string, value: any) => {
    setFormData((prev) => ({
      ...prev,
      [field]: value,
    }))
  }

  const renderFormField = (field: FormField) => {
    if (field.showIf && !field.showIf(formData)) {
      return null
    }

    const value = formData[field.name]

    switch (field.type) {
      case "switch":
        return (
          <div key={field.name} className="flex items-center space-x-2 py-2">
            <Switch
              id={field.name}
              checked={!!value}
              onCheckedChange={(checked) => handleInputChange(field.name, checked)}
            />
            <Label htmlFor={field.name}>{field.label}</Label>
          </div>
        )

      case "searchable-select":
        return (
          <div key={field.name} className="grid gap-2">
            <Label htmlFor={field.name}>{field.label}</Label>
            <SearchableSelectInput
              field={field}
              value={value}
              onChange={(val) => handleInputChange(field.name, val)}
            />
          </div>
        )

      case "select":
        return (
          <div key={field.name} className="grid gap-2">
            <Label htmlFor={field.name}>{field.label}</Label>
            <Select value={value || ""} onValueChange={(val) => handleInputChange(field.name, val)}>
              <SelectTrigger>
                <SelectValue placeholder="Select an option" />
              </SelectTrigger>
              <SelectContent>
                {field.options?.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )

      case "textarea":
        return (
          <div key={field.name} className="grid gap-2">
            <Label htmlFor={field.name}>{field.label}</Label>
            <textarea
              id={field.name}
              value={value || ""}
              onChange={(e) => handleInputChange(field.name, e.target.value)}
              required={field.required}
              className="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            />
          </div>
        )

      case "custom":
        return (
          <div key={field.name} className="grid gap-2">
            {field.renderCustom ? field.renderCustom(value, (val) => handleInputChange(field.name, val), formData) : null}
          </div>
        )

      default:
        return (
          <div key={field.name} className="grid gap-2">
            <Label htmlFor={field.name}>{field.label}</Label>
            <Input
              id={field.name}
              type={field.type}
              value={value || ""}
              onChange={(e) => handleInputChange(field.name, e.target.value)}
              required={field.required}
            />
          </div>
        )
    }
  }

  const saving = submit.pending || isAdding || isEditing || loading
  const hasSearch = Boolean(searchQuery.trim())
  const embedded = variant === "embedded"
  const singular = title.endsWith("s") ? title.slice(0, -1) : title

  const addButton = (
    <Button
      size="sm"
      onClick={() => handleOpenDialog()}
      disabled={isAdding}
      className="gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white"
    >
      {isAdding ? <Spinner className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
      {isAdding ? "Adding..." : "Add New"}
    </Button>
  )

  const bulkDeleteButton =
    selectedIds.size > 0 ? (
      <Button variant="destructive" size="sm" onClick={() => bulkDelete.run()} disabled={bulkDelete.pending} className="gap-1.5">
        {bulkDelete.pending ? <Spinner className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
        {bulkDelete.pending ? "Deleting..." : `Delete Selected (${selectedIds.size})`}
      </Button>
    ) : null

  const table = (
    <table className={WORKSPACE_TABLE_CLASSES.table}>
      <thead className={WORKSPACE_TABLE_CLASSES.thead}>
        <tr>
          <th className={cn(WORKSPACE_TABLE_CLASSES.th, "w-12")}>
            <Checkbox
              checked={isAllSelected}
              data-indeterminate={isIndeterminate || undefined}
              onCheckedChange={handleSelectAll}
              aria-label="Select all"
            />
          </th>
          {columns.map((column) => (
            <th key={column.key} className={WORKSPACE_TABLE_CLASSES.th}>
              {column.label}
            </th>
          ))}
          <th className={cn(WORKSPACE_TABLE_CLASSES.th, "w-24 text-right")}>Actions</th>
        </tr>
      </thead>
      <tbody>
        {filteredData.map((item) => (
          <tr key={item.id} className={cn(WORKSPACE_TABLE_CLASSES.tr, selectedIds.has(item.id) && "bg-indigo-50/60")}>
            <td className={WORKSPACE_TABLE_CLASSES.td}>
              <Checkbox
                checked={selectedIds.has(item.id)}
                onCheckedChange={() => handleSelectOne(item.id)}
                aria-label={`Select ${item.name || item.id}`}
              />
            </td>
            {columns.map((column) => (
              <td key={`${item.id}-${column.key}`} className={WORKSPACE_TABLE_CLASSES.td}>
                {column.render ? column.render(item[column.key], item) : item[column.key]}
              </td>
            ))}
            <td className={cn(WORKSPACE_TABLE_CLASSES.td, "whitespace-nowrap text-right")}>
              <div className="inline-flex gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleOpenDialog(item)}
                  disabled={isEditing}
                  className="h-8 w-8 p-0"
                  aria-label={`Edit ${item.name || item.id}`}
                  title="Edit"
                >
                  <Edit className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleDeleteOne(item.id)}
                  disabled={isRowDeleting(item.id)}
                  className="h-8 w-8 p-0 border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                  aria-label={`Delete ${item.name || item.id}`}
                  title="Delete"
                >
                  {isRowDeleting(item.id) ? <Spinner className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
                </Button>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )

  const emptyState = hasSearch ? (
    <EmptyStatePanel
      variant="no-results"
      description={`Nothing matches "${searchQuery.trim()}".`}
      actionLabel="Clear search"
      onAction={() => setSearchQuery("")}
    />
  ) : (
    <EmptyStatePanel
      title={`No ${title.toLowerCase()} yet`}
      description={`Add the first ${singular.toLowerCase()} to get started.`}
      actionLabel="Add New"
      onAction={() => handleOpenDialog()}
    />
  )

  const filterBar = (
    <FilterToolbar
      search={searchQuery}
      onSearchChange={setSearchQuery}
      searchPlaceholder={`Search ${title.toLowerCase()}…`}
      resultCount={
        initialLoading ? undefined : hasSearch ? `Showing ${filteredData.length} of ${data.length}` : `${data.length} total`
      }
      trailing={bulkDeleteButton}
      className={embedded ? "bg-white" : undefined}
    />
  )

  const tableCard = (
    <WorkspaceTableCard
      loading={initialLoading}
      refreshing={refresh.pending}
      isEmpty={filteredData.length === 0}
      empty={emptyState}
      skeletonColumns={Math.min(columns.length + 1, 6)}
    >
      {table}
    </WorkspaceTableCard>
  )

  return (
    <>
      {embedded ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
                {!initialLoading && (
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                    {data.length.toLocaleString("en-IN")}
                  </span>
                )}
              </div>
              {description && <p className="text-xs text-slate-500 mt-0.5">{description}</p>}
            </div>
            <div className="flex items-center gap-2">
              {onRefresh && (
                <Button variant="outline" size="sm" onClick={() => refresh.run()} disabled={refresh.pending}>
                  <RefreshCw className={cn("h-4 w-4 mr-1.5", refresh.pending && "animate-spin")} />
                  Refresh
                </Button>
              )}
              {addButton}
            </div>
          </div>
          {filterBar}
          {tableCard}
        </div>
      ) : (
        <WorkspacePageShell>
          <WorkspaceHeader
            title={title}
            description={description}
            icon={icon}
            recordCount={initialLoading ? null : data.length}
            cache={cacheMeta}
            onRefresh={onRefresh ? () => refresh.run() : undefined}
            refreshing={refresh.pending}
            actions={addButton}
          />
          {filterBar}
          {tableCard}
        </WorkspacePageShell>
      )}

      <Dialog open={isDialogOpen} onOpenChange={(open) => (open ? setIsDialogOpen(true) : handleCloseDialog())}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {localEditingId ? "Edit" : "Add New"} {singular}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-4">{formFields.map((field) => renderFormField(field))}</div>
          <div className="flex justify-end gap-2 mt-4">
            <Button variant="outline" onClick={handleCloseDialog} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => submit.run()} disabled={saving} className="gap-2 bg-indigo-600 hover:bg-indigo-700 text-white">
              {saving ? (
                <>
                  <Spinner className="h-4 w-4" />
                  {localEditingId ? "Updating..." : "Adding..."}
                </>
              ) : localEditingId ? (
                "Update"
              ) : (
                "Add"
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
