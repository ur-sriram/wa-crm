import { useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Checkbox } from "@workspace/ui/components/checkbox"
import { Input } from "@workspace/ui/components/input"
import { Label } from "@workspace/ui/components/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { Textarea } from "@workspace/ui/components/textarea"
import {
  BookOpenIcon,
  Loader2Icon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react"
import { toast } from "sonner"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import {
  deleteKnowledgeEntryFn,
  getKnowledgeEntriesFn,
  KNOWLEDGE_CATEGORIES,
  KNOWLEDGE_CATEGORY_LABELS,
  syncAllKnowledgeFn,
  upsertKnowledgeEntryFn
  
  
} from "../hooks/use-knowledge"
import type {KnowledgeCategory, KnowledgeEntryDto} from "../hooks/use-knowledge";
import { ingestAgentDocument } from "@/features/agent/hooks/use-agent"
import { extractTextFromDocument } from "@/features/agent/lib/extract-document"

const MAX_IMPORT_CHARS = 100_000

export function KnowledgeManager({ workspaceId }: { workspaceId: string }) {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState("")
  const [categoryFilter, setCategoryFilter] = useState("all")
  const debouncedSearch = useDebouncedValue(search, 250)

  const [sheetOpen, setSheetOpen] = useState(false)
  const [editing, setEditing] = useState<KnowledgeEntryDto | null>(null)
  const [category, setCategory] = useState<KnowledgeCategory>("faq")
  const [title, setTitle] = useState("")
  const [content, setContent] = useState("")
  const [enabled, setEnabled] = useState(true)
  const [sortOrder, setSortOrder] = useState("0")

  const [importOpen, setImportOpen] = useState(false)
  const [importSource, setImportSource] = useState("")
  const [importText, setImportText] = useState("")
  const [importLoading, setImportLoading] = useState(false)
  const importFileRef = useRef<HTMLInputElement>(null)

  const entriesQuery = useQuery({
    queryKey: ["knowledge-entries", workspaceId, categoryFilter, debouncedSearch],
    queryFn: () =>
      getKnowledgeEntriesFn({
        data: { workspaceId, category: categoryFilter, q: debouncedSearch },
      }),
  })

  function openNew() {
    setEditing(null)
    setCategory(categoryFilter !== "all" ? (categoryFilter as KnowledgeCategory) : "faq")
    setTitle("")
    setContent("")
    setEnabled(true)
    setSortOrder("0")
    setSheetOpen(true)
  }

  function openEdit(entry: KnowledgeEntryDto) {
    setEditing(entry)
    setCategory(entry.category)
    setTitle(entry.title)
    setContent(entry.content)
    setEnabled(entry.enabled)
    setSortOrder(String(entry.sortOrder))
    setSheetOpen(true)
  }

  const saveMutation = useMutation({
    mutationFn: () =>
      upsertKnowledgeEntryFn({
        data: {
          workspaceId,
          id: editing?.id,
          category,
          title: title.trim(),
          content: content.trim(),
          enabled,
          sortOrder: Number.parseInt(sortOrder, 10) || 0,
        },
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["knowledge-entries", workspaceId] })
      setSheetOpen(false)
      toast.success(
        res.vectorSynced
          ? "Saved and indexed for AI retrieval"
          : "Saved to Knowledge Base"
      )
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to save entry"),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteKnowledgeEntryFn({ data: { workspaceId, id } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["knowledge-entries", workspaceId] })
      toast.success("Knowledge entry deleted")
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Delete failed"),
  })

  const syncAllMutation = useMutation({
    mutationFn: () => syncAllKnowledgeFn({ data: { workspaceId } }),
    onSuccess: (res) => {
      toast.success(`Synced ${res.synced} of ${res.total} entries to Vectorize AI search`)
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Sync failed"),
  })

  function openImport() {
    setImportSource("")
    setImportText("")
    setImportOpen(true)
  }

  async function handleImportFile(file?: File | null) {
    if (!file) return
    setImportLoading(true)
    try {
      const { source, text } = await extractTextFromDocument(file)
      setImportSource(source)
      setImportText(text)
      toast.success(`Loaded ${file.name} — review the text, then import`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't read that file.")
    } finally {
      setImportLoading(false)
      if (importFileRef.current) importFileRef.current.value = ""
    }
  }

  const importMutation = useMutation({
    mutationFn: () =>
      ingestAgentDocument({
        data: {
          workspaceId,
          source: importSource.trim(),
          text: importText,
          docId: importSource.trim() || undefined,
        },
      }),
    onSuccess: (res: { chunks?: number } | undefined) => {
      queryClient.invalidateQueries({ queryKey: ["agent-knowledge", workspaceId] })
      queryClient.invalidateQueries({ queryKey: ["knowledge-entries", workspaceId] })
      toast.success(`Imported ${res?.chunks ?? 0} chunk(s) into the knowledge base`)
      setImportOpen(false)
      setImportSource("")
      setImportText("")
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Import failed"),
  })

  const entries = entriesQuery.data ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64">
            <SearchIcon className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search store policies, FAQs…"
              className="ps-8"
            />
          </div>

          <Select
            value={categoryFilter}
            onValueChange={(v) => setCategoryFilter(v ?? "all")}
          >
            <SelectTrigger className="w-52">
              <SelectValue>
                {categoryFilter === "all"
                  ? "All Categories"
                  : (KNOWLEDGE_CATEGORY_LABELS as Record<string, string>)[categoryFilter] ??
                    categoryFilter}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Categories</SelectItem>
              {KNOWLEDGE_CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {KNOWLEDGE_CATEGORY_LABELS[c]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={openImport}>
            <UploadIcon className="me-1.5 size-3.5" />
            Import Document
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={syncAllMutation.isPending}
            onClick={() => syncAllMutation.mutate()}
          >
            {syncAllMutation.isPending ? (
              <Loader2Icon className="me-1.5 size-3.5 animate-spin" />
            ) : (
              <RefreshCwIcon className="me-1.5 size-3.5" />
            )}
            Sync All to AI
          </Button>
          <Button size="sm" onClick={openNew}>
            <PlusIcon className="me-1.5 size-4" />
            Add Entry
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 overflow-y-auto pb-4 md:grid-cols-2">
        {entriesQuery.isError ? (
          <div className="col-span-full rounded-2xl border border-destructive/40 bg-destructive/5 p-8 text-center text-sm text-destructive">
            Failed to load knowledge base entries. Ensure database migrations are applied and try
            again.
          </div>
        ) : entriesQuery.isLoading ? (
          <div className="col-span-full flex justify-center py-12 text-muted-foreground">
            <Loader2Icon className="size-5 animate-spin" />
          </div>
        ) : entries.length === 0 ? (
          <div className="col-span-full rounded-2xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
            No knowledge base entries yet. Add your store address, shipping rules, return/unboxing
            policy, payment info, and FAQs.
          </div>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-col justify-between gap-2 rounded-2xl border border-border bg-card p-4"
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookOpenIcon className="size-4 shrink-0 text-muted-foreground" />
                    <h3 className="text-sm font-semibold">{entry.title}</h3>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="outline" className="text-[10px]">
                      {KNOWLEDGE_CATEGORY_LABELS[entry.category]}
                    </Badge>
                    {!entry.enabled && (
                      <Badge variant="secondary" className="text-[10px]">
                        Disabled
                      </Badge>
                    )}
                  </div>
                </div>
                <p className="line-clamp-4 whitespace-pre-wrap text-xs text-muted-foreground">
                  {entry.content}
                </p>
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <Button variant="ghost" size="sm" onClick={() => openEdit(entry)}>
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate(entry.id)}
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{editing ? "Edit Knowledge Entry" : "Add Knowledge Entry"}</SheetTitle>
            <SheetDescription>
              Entries stored here are searched directly by the AI sales assistant and synced to
              semantic search.
            </SheetDescription>
          </SheetHeader>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              saveMutation.mutate()
            }}
            className="flex flex-col gap-4 px-6 py-4"
          >
            <div className="flex flex-col gap-1.5">
              <Label>Category</Label>
              <Select
                value={category}
                onValueChange={(v) => setCategory(v as KnowledgeCategory)}
              >
                <SelectTrigger>
                  <SelectValue>{KNOWLEDGE_CATEGORY_LABELS[category]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {KNOWLEDGE_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {KNOWLEDGE_CATEGORY_LABELS[c]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="kb-title">Title</Label>
              <Input
                id="kb-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Store Address & Support Contacts"
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="kb-content">Policy / Answer Content</Label>
              <Textarea
                id="kb-content"
                rows={7}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Exact verified store policy details..."
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="kb-priority">Sort Priority</Label>
                <Input
                  id="kb-priority"
                  type="number"
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value)}
                />
              </div>
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={enabled}
                    onCheckedChange={(checked) => setEnabled(!!checked)}
                  />
                  Active for AI assistant
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setSheetOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saveMutation.isPending}>
                {saveMutation.isPending && <Loader2Icon className="me-1.5 size-4 animate-spin" />}
                Save Entry
              </Button>
            </div>
          </form>
        </SheetContent>
      </Sheet>

      <Sheet open={importOpen} onOpenChange={setImportOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Import Document (.pdf / .txt / .md)</SheetTitle>
            <SheetDescription>
              Text is extracted in your browser and indexed for the AI agent.
              Re-importing the same file name replaces the previous version.
            </SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-4 px-6 py-4">
            <input
              ref={importFileRef}
              type="file"
              accept=".pdf,.txt,.md,.markdown"
              className="hidden"
              onChange={(e) => handleImportFile(e.target.files?.[0])}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={importLoading}
                onClick={() => importFileRef.current?.click()}
              >
                {importLoading ? (
                  <Loader2Icon className="me-1.5 size-3.5 animate-spin" />
                ) : (
                  <UploadIcon className="me-1.5 size-3.5" />
                )}
                Choose file
              </Button>
              <span className="truncate text-xs text-muted-foreground">
                {importSource || "No document selected"}
              </span>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="kb-import-text">Extracted text (review before importing)</Label>
              <Textarea
                id="kb-import-text"
                rows={6}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="Text from your document appears here…"
              />
              <p className="text-xs text-muted-foreground">
                {importText.length.toLocaleString()} / {MAX_IMPORT_CHARS.toLocaleString()} characters
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setImportOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={
                  !importSource.trim() ||
                  !importText.trim() ||
                  importText.length > MAX_IMPORT_CHARS ||
                  importMutation.isPending
                }
                onClick={() => importMutation.mutate()}
              >
                {importMutation.isPending && <Loader2Icon className="me-1.5 size-4 animate-spin" />}
                Import
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
