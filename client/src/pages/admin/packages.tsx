import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableCell, TableRow } from "@/components/ui/table";
import { Copy, Download, ExternalLink, Loader2, Package as PackageIcon, Pencil, Plus, Receipt } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { exportTransactions, type ExportFormat } from "@/lib/export-transactions";
import { useToast } from "@/hooks/use-toast";
import DashboardLayout from "@/components/layout/dashboard-layout";
import Header from "@/components/layout/header";
import ListToolbar from "@/components/layout/list-toolbar";
import DataTable from "@/components/primitives/DataTable";
import { useClientPagination } from "@/hooks/use-client-pagination";
import { cn } from "@/lib/utils";

type AdminPackage = {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  price: number;
  originalPrice: number | null;
  accessDays: number | null;
  videoHours: number | null;
  courseDurationDays: number | null;
  features: string[];
  isActive: boolean;
  publishStart: string | null;
  publishEnd: string | null;
  sortOrder: number;
  onSale: boolean;
  courseId: number | null;
  paidOrders: number;
  revenue: number;
};

type AdminOrder = {
  id: number;
  status: "created" | "paid" | "failed" | "refunded" | "registered"; // "registered": signed up at checkout, never clicked Pay
  packageName: string;
  amount: number;
  paymentMethod: string | null;
  razorpayPaymentId: string | null;
  failureReason: string | null;
  accessExpiresAt: string | null;
  paidAt: string | null;
  createdAt: string;
  buyerId: number;
  firstName: string;
  lastName: string;
  email: string;
  mobileNumber: string;
};

type Course = { id: number; title: string; description?: string | null };

/** Course descriptions are rich text; keep plain words, capped at the package word limit. */
const plainText = (html: string | null | undefined) =>
  (html ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().split(" ").slice(0, 250).join(" ");

const DESCRIPTION_MAX_WORDS = 250;
const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const monthKey = (d: string) => {
  const t = new Date(d);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}`;
};
const MONTH_NAMES = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString("en-IN", { month: "long" }));
const monthLabel = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
};
const inr = (n: number) => "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const fmtDate = (d: string | null) =>
  d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
/** ISO → value for <input type="datetime-local"> in the browser's time zone. */
const toLocalInput = (d: string | null) => {
  if (!d) return "";
  const date = new Date(d);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const slugify = (s: string) =>
  s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

const ORDER_STATUS: Record<AdminOrder["status"], { label: string; className: string }> = {
  paid: { label: "Paid", className: "border-green-200 bg-green-100 text-green-800" },
  created: { label: "Not completed", className: "border-slate-200 bg-slate-100 text-slate-700" },
  failed: { label: "Failed", className: "border-red-200 bg-red-100 text-red-800" },
  refunded: { label: "Refunded", className: "border-amber-200 bg-amber-100 text-amber-800" },
  registered: { label: "Registered, not paid", className: "border-blue-200 bg-blue-100 text-blue-800" },
};

type FormState = {
  name: string;
  slug: string;
  description: string;
  price: string;
  originalPrice: string;
  accessDays: string;
  videoHours: string;
  courseDurationDays: string;
  features: string;
  courseId: string;
  isActive: boolean;
  publishStart: string;
  publishEnd: string;
  sortOrder: string;
};

const emptyForm: FormState = {
  name: "",
  slug: "",
  description: "",
  price: "",
  originalPrice: "",
  accessDays: "30",
  videoHours: "",
  courseDurationDays: "",
  features: "",
  courseId: "",
  isActive: true,
  publishStart: "",
  publishEnd: "",
  sortOrder: "0",
};

function PackageDialog({
  open,
  onOpenChange,
  editing,
  courses,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing: AdminPackage | null;
  courses: Course[];
}) {
  const { toast } = useToast();
  const [form, setForm] = useState<FormState>(emptyForm);
  const [slugTouched, setSlugTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadedFor, setLoadedFor] = useState<number | "new" | null>(null);

  // Load the form each time the dialog opens for a different package.
  const key = editing ? editing.id : "new";
  if (open && loadedFor !== key) {
    setLoadedFor(key);
    setError(null);
    setSlugTouched(!!editing);
    setForm(
      editing
        ? {
            name: editing.name,
            slug: editing.slug,
            description: editing.description ?? "",
            price: String(editing.price),
            originalPrice: editing.originalPrice ? String(editing.originalPrice) : "",
            accessDays: editing.accessDays ? String(editing.accessDays) : "",
            videoHours: editing.videoHours ? String(editing.videoHours) : "",
            courseDurationDays: editing.courseDurationDays ? String(editing.courseDurationDays) : "",
            features: editing.features.join("\n"),
            courseId: editing.courseId ? String(editing.courseId) : "",
            isActive: editing.isActive,
            publishStart: toLocalInput(editing.publishStart),
            publishEnd: toLocalInput(editing.publishEnd),
            sortOrder: String(editing.sortOrder),
          }
        : emptyForm,
    );
  }
  if (!open && loadedFor !== null) setLoadedFor(null);

  const descWords = wordCount(form.description);
  // Picking a course fills in the name, link and description. A field is replaced when it's empty or still
  // holds what the previously picked course filled in, so anything typed by hand is kept. The link of a
  // saved package never changes on its own: links already shared would break.
  const pickCourse = (id: string) => {
    const c = courses.find((x) => String(x.id) === id);
    setForm((f) => {
      const next = { ...f, courseId: id };
      if (!c) return next;
      const prev = courses.find((x) => String(x.id) === f.courseId);
      const untouched = (value: string, prevValue: string | undefined) => !value.trim() || (prevValue !== undefined && value.trim() === prevValue.trim());
      if (untouched(f.name, prev?.title)) next.name = c.title;
      // The link follows the package name unless it was typed by hand.
      if (!editing && (!slugTouched || untouched(f.slug, prev && slugify(prev.title)))) next.slug = slugify(next.name);
      if (untouched(f.description, prev && plainText(prev.description))) next.description = plainText(c.description);
      return next;
    });
  };
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const body = {
        name: form.name,
        slug: form.slug,
        description: form.description || null,
        price: Number(form.price),
        originalPrice: Number(form.originalPrice),
        accessDays: form.accessDays ? Number(form.accessDays) : null,
        videoHours: Number(form.videoHours),
        courseDurationDays: Number(form.courseDurationDays),
        features: form.features.split("\n").map((s) => s.trim()).filter(Boolean),
        courseId: form.courseId ? Number(form.courseId) : undefined,
        isActive: form.isActive,
        publishStart: form.publishStart ? new Date(form.publishStart).toISOString() : null,
        publishEnd: form.publishEnd ? new Date(form.publishEnd).toISOString() : null,
        sortOrder: form.sortOrder ? Number(form.sortOrder) : 0,
      };
      if (editing) await apiRequest("PUT", `/api/admin/packages/${editing.id}`, body);
      else await apiRequest("POST", "/api/admin/packages", body);
      await queryClient.invalidateQueries({ queryKey: ["/api/admin/packages"] });
      toast({ title: editing ? "Package updated" : "Package created", description: form.name });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit package" : "New package"}</DialogTitle>
        </DialogHeader>
        <form id="package-form" className="grid gap-4 sm:grid-cols-2" onSubmit={save}>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="pkg-course">Course *</Label>
            <Select value={form.courseId} onValueChange={pickCourse}>
              <SelectTrigger id="pkg-course">
                <SelectValue placeholder="Choose the course buyers get" />
              </SelectTrigger>
              <SelectContent>
                {courses.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)}>
                    {c.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {courses.length === 0 ? "No courses yet. Create one under Academics → Courses first." : "Buyers get this course after paying. Create courses under Academics → Courses."}
            </p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="pkg-name">Name *</Label>
            <Input
              id="pkg-name"
              required
              value={form.name}
              onChange={(e) => {
                set("name", e.target.value);
                if (!slugTouched) set("slug", slugify(e.target.value));
              }}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="pkg-slug">Checkout link name *</Label>
            <Input
              id="pkg-slug"
              required
              value={form.slug}
              onChange={(e) => {
                setSlugTouched(true);
                set("slug", e.target.value.toLowerCase());
              }}
            />
            <p className="text-xs text-muted-foreground">
              Buyers pay at {window.location.origin}/checkout/{form.slug || "…"}
              {editing && editing.slug !== form.slug && " — changing this breaks links already shared."}
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="pkg-price">Price (₹) *</Label>
            <Input id="pkg-price" type="number" min="1" step="0.01" required value={form.price} onChange={(e) => set("price", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pkg-original">Original price, shown crossed out (₹) *</Label>
            <Input id="pkg-original" type="number" min="1" step="0.01" required value={form.originalPrice} onChange={(e) => set("originalPrice", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pkg-hours">Total hours of live videos *</Label>
            <Input id="pkg-hours" type="number" min="0.5" step="0.5" required value={form.videoHours} onChange={(e) => set("videoHours", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pkg-duration">Course duration (days) *</Label>
            <Input id="pkg-duration" type="number" min="1" step="1" required value={form.courseDurationDays} onChange={(e) => set("courseDurationDays", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pkg-days">Access days (empty = lifetime)</Label>
            <Input id="pkg-days" type="number" min="1" step="1" value={form.accessDays} onChange={(e) => set("accessDays", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pkg-order">Display order</Label>
            <Input id="pkg-order" type="number" min="0" step="1" value={form.sortOrder} onChange={(e) => set("sortOrder", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pkg-start">Sale starts (optional)</Label>
            <Input id="pkg-start" type="datetime-local" value={form.publishStart} onChange={(e) => set("publishStart", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pkg-end">Sale ends (optional)</Label>
            <Input id="pkg-end" type="datetime-local" value={form.publishEnd} onChange={(e) => set("publishEnd", e.target.value)} />
          </div>
          <p className="-mt-2 text-xs text-muted-foreground sm:col-span-2">
            Buyers can only pay between these times, e.g. for a launch offer or a batch with a fixed enrolment window. Leave both empty to sell any time.
          </p>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="pkg-desc">Description</Label>
            <Textarea id="pkg-desc" rows={3} value={form.description} onChange={(e) => set("description", e.target.value)} />
            <p className={cn("text-xs", descWords > DESCRIPTION_MAX_WORDS ? "font-semibold text-destructive" : "text-muted-foreground")}>
              {descWords} / {DESCRIPTION_MAX_WORDS} words
            </p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="pkg-features">Highlights, one per line</Label>
            <Textarea id="pkg-features" rows={3} placeholder={"Recorded videos\nHinglish"} value={form.features} onChange={(e) => set("features", e.target.value)} />
          </div>
          <label className="flex items-center gap-3 sm:col-span-2">
            <Switch checked={form.isActive} onCheckedChange={(v) => set("isActive", v)} />
            <span className="text-sm">On sale (turn off to stop new purchases; existing buyers keep access)</span>
          </label>
          {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="package-form" disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {editing ? "Save changes" : "Create package"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PackagesTab({ search, courses, onEdit }: { search: string; courses: Course[]; onEdit: (p: AdminPackage) => void }) {
  const { toast } = useToast();
  const { data = [], isLoading } = useQuery<AdminPackage[]>({ queryKey: ["/api/admin/packages"] });
  const term = search.trim().toLowerCase();
  const filtered = useMemo(
    () => data.filter((p) => !term || p.name.toLowerCase().includes(term) || p.slug.includes(term)),
    [data, term],
  );
  const { page, pageSize, total, pageItems, setPage, setPageSize } = useClientPagination(filtered, 10);
  const courseName = (id: number) => courses.find((c) => c.id === id)?.title ?? `Course #${id}`;

  const copyLink = (slug: string) => {
    navigator.clipboard?.writeText(`${window.location.origin}/checkout/${slug}`);
    toast({ title: "Checkout link copied" });
  };

  if (isLoading) return <Loader2 className="mx-auto my-10 h-8 w-8 animate-spin text-primary" />;

  return (
    <DataTable
      title="Packages"
      columns={[
        { key: "name", label: "Package" },
        { key: "price", label: "Price" },
        { key: "access", label: "Access" },
        { key: "status", label: "Status" },
        { key: "sales", label: "Sales" },
        { key: "actions", label: "Actions", align: "right" },
      ]}
      isEmpty={filtered.length === 0}
      empty={
        <div className="text-center">
          <PackageIcon className="mx-auto mb-3 h-12 w-12 text-muted-foreground/40" />
          <h3 className="mb-1 text-lg font-semibold">No packages</h3>
          <p className="text-[15px] text-muted-foreground">{term ? "No packages match your search." : "Create a package to start selling courses."}</p>
        </div>
      }
      page={page}
      pageSize={pageSize}
      total={total}
      onPageChange={setPage}
      onPageSizeChange={setPageSize}
    >
      {pageItems.map((p) => {
        const status = !p.isActive
          ? { label: "Off", className: "border-slate-200 bg-slate-100 text-slate-700" }
          : p.onSale
            ? { label: "On sale", className: "border-green-200 bg-green-100 text-green-800" }
            : { label: "Scheduled / ended", className: "border-amber-200 bg-amber-100 text-amber-800" };
        return (
          <TableRow key={p.id} className="hover:bg-muted/70">
            <TableCell className="py-3.5 pl-5">
              <p className="text-[15px] font-semibold text-[#2D3748]">{p.name}</p>
              <p className="line-clamp-1 text-xs text-muted-foreground">
                /checkout/{p.slug} · {p.courseId ? courseName(p.courseId) : "No course"}
              </p>
            </TableCell>
            <TableCell className="whitespace-nowrap text-[15px]">
              <b>{inr(p.price)}</b>
              {p.originalPrice && <s className="ml-2 text-xs text-muted-foreground">{inr(p.originalPrice)}</s>}
            </TableCell>
            <TableCell className="whitespace-nowrap text-[15px]">
              {p.accessDays ? `${p.accessDays} days` : "Lifetime"}
              {(p.videoHours || p.courseDurationDays) && (
                <div className="text-xs text-muted-foreground">
                  {[p.videoHours && `${p.videoHours} hrs videos`, p.courseDurationDays && `${p.courseDurationDays}-day course`].filter(Boolean).join(" · ")}
                </div>
              )}
            </TableCell>
            <TableCell>
              <Badge className={cn("rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide", status.className)}>
                {status.label}
              </Badge>
            </TableCell>
            <TableCell className="whitespace-nowrap text-[15px]">
              {p.paidOrders} paid
              <p className="text-xs text-muted-foreground">{inr(p.revenue)}</p>
            </TableCell>
            <TableCell className="pr-5 text-right">
              <div className="flex justify-end gap-1">
                <Button size="icon" variant="ghost" title="Copy checkout link" onClick={() => copyLink(p.slug)}>
                  <Copy className="h-4 w-4" />
                </Button>
                <Button size="icon" variant="ghost" title="Open checkout page" asChild>
                  <a href={`/checkout/${p.slug}`} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </Button>
                <Button size="icon" variant="ghost" title="Edit" onClick={() => onEdit(p)}>
                  <Pencil className="h-4 w-4" />
                </Button>
              </div>
            </TableCell>
          </TableRow>
        );
      })}
    </DataTable>
  );
}

const YEARS = [2025, 2026, 2027, 2028, 2029, 2030];

function OrdersTab({ search }: { search: string }) {
  const [status, setStatus] = useState<string>("all");
  const [year, setYear] = useState<string>(String(new Date().getFullYear())); // "all" or e.g. "2026"
  const [month, setMonth] = useState<string>("all"); // "all" or "01".."12", only used with a year
  const inPeriod = (o: AdminOrder) => {
    const key = monthKey(o.paidAt ?? o.createdAt); // "2026-12"
    if (year === "all") return true;
    return key.startsWith(`${year}-`) && (month === "all" || key.endsWith(`-${month}`));
  };
  const { data = [], isLoading } = useQuery<AdminOrder[]>({ queryKey: ["/api/admin/orders"] });
  const term = search.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      data.filter(
        (o) =>
          (status === "all" || o.status === status) &&
          inPeriod(o) &&
          (!term ||
            `${o.firstName} ${o.lastName}`.toLowerCase().includes(term) ||
            o.email.toLowerCase().includes(term) ||
            o.mobileNumber.includes(term) ||
            o.packageName.toLowerCase().includes(term) ||
            (o.razorpayPaymentId ?? "").toLowerCase().includes(term)),
      ),
    [data, status, year, month, term],
  );
  const { page, pageSize, total, pageItems, setPage, setPageSize } = useClientPagination(filtered, 10);
  const paid = data.filter((o) => o.status === "paid" && inPeriod(o));
  const periodLabel = year === "all" ? "All years" : month === "all" ? year : monthLabel(`${year}-${month}`);
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);

  // Exports every row that matches the current filters and search, not only the visible page.
  const handleExport = async (format: ExportFormat) => {
    if (filtered.length === 0) {
      toast({ title: "Nothing to export", description: "No transactions match the current filters.", variant: "destructive" });
      return;
    }
    const period = year === "all" ? "all-years" : month === "all" ? year : `${year}-${month}`;
    const fileBase = `transactions-${period}${status === "all" ? "" : `-${status}`}`;
    setExporting(true);
    try {
      await exportTransactions(filtered, format, fileBase);
      toast({ title: "Export ready", description: `${filtered.length} transaction${filtered.length === 1 ? "" : "s"} saved as ${format === "csv" ? "CSV" : "Excel"}.` });
    } catch {
      toast({ title: "Export failed", description: "Could not create the file. Please try again.", variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };

  if (isLoading) return <Loader2 className="mx-auto my-10 h-8 w-8 animate-spin text-primary" />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {periodLabel && <>{periodLabel}: </>}
          <b className="text-foreground">{paid.length}</b> paid · <b className="text-foreground">{inr(paid.reduce((s, o) => s + o.amount, 0))}</b> collected
        </p>
        <div className="flex flex-wrap gap-2">
        <Select
          value={year}
          onValueChange={(v) => {
            setYear(v);
            if (v === "all") setMonth("all");
          }}
        >
          <SelectTrigger className="w-[130px]" aria-label="Year">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All years</SelectItem>
            {YEARS.map((y) => (
              <SelectItem key={y} value={String(y)}>
                {y}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={month} onValueChange={setMonth} disabled={year === "all"}>
          <SelectTrigger className="w-[150px]" aria-label="Month" title={year === "all" ? "Pick a year to filter by month" : undefined}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All months</SelectItem>
            {MONTH_NAMES.map((name, i) => (
              <SelectItem key={name} value={String(i + 1).padStart(2, "0")}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[180px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="paid">Paid</SelectItem>
            <SelectItem value="failed">Failed</SelectItem>
            <SelectItem value="created">Not completed</SelectItem>
            <SelectItem value="refunded">Refunded</SelectItem>
            <SelectItem value="registered">Registered, not paid</SelectItem>
          </SelectContent>
        </Select>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" disabled={exporting} title="Download the transactions that match the filters">
              {exporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
              Export
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => handleExport("xlsx")}>Excel (.xlsx)</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => handleExport("csv")}>CSV (.csv)</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        </div>
      </div>
      <DataTable
        title="Transactions"
        columns={[
          { key: "buyer", label: "Buyer" },
          { key: "package", label: "Package" },
          { key: "amount", label: "Amount" },
          { key: "status", label: "Status" },
          { key: "date", label: "Date" },
          { key: "access", label: "Access until" },
        ]}
        isEmpty={filtered.length === 0}
        empty={
          <div className="text-center">
            <Receipt className="mx-auto mb-3 h-12 w-12 text-muted-foreground/40" />
            <h3 className="mb-1 text-lg font-semibold">No transactions</h3>
            <p className="text-[15px] text-muted-foreground">{term || status !== "all" || month !== "all" ? "No transactions match these filters." : data.length && year !== "all" ? `No transactions in ${year}.` : "Transactions appear here when someone checks out."}</p>
          </div>
        }
        page={page}
        pageSize={pageSize}
        total={total}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
      >
        {pageItems.map((o) => {
          const s = ORDER_STATUS[o.status] ?? ORDER_STATUS.created;
          return (
            <TableRow key={o.id} className="hover:bg-muted/70">
              <TableCell className="py-3.5 pl-5">
                <a href={`/admin/students/${o.buyerId}`} className="text-[15px] font-semibold text-[#2D3748] hover:underline">
                  {o.firstName} {o.lastName}
                </a>
                <p className="text-xs text-muted-foreground">
                  {o.email} · {o.mobileNumber}
                </p>
              </TableCell>
              <TableCell className="text-[15px]">
                {o.packageName || "—"}
                {o.status !== "registered" && <p className="text-xs text-muted-foreground">Order #{o.id}</p>}
              </TableCell>
              <TableCell className="text-[15px]">
                {o.status === "registered" ? "—" : inr(o.amount)}
                {o.paymentMethod && <p className="text-xs capitalize text-muted-foreground">{o.paymentMethod}</p>}
              </TableCell>
              <TableCell>
                <Badge className={cn("rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide", s.className)}>{s.label}</Badge>
                {o.status === "failed" && o.failureReason && <p className="mt-1 max-w-[200px] text-xs text-muted-foreground">{o.failureReason}</p>}
                {o.razorpayPaymentId && <p className="mt-1 font-mono text-[11px] text-muted-foreground">{o.razorpayPaymentId}</p>}
              </TableCell>
              <TableCell className="text-sm">{fmtDate(o.paidAt ?? o.createdAt)}</TableCell>
              <TableCell className="text-sm">{o.status === "paid" ? (o.accessExpiresAt ? fmtDate(o.accessExpiresAt) : "Lifetime") : "—"}</TableCell>
            </TableRow>
          );
        })}
      </DataTable>
    </div>
  );
}

export default function AdminPackagesPage() {
  const [tab, setTab] = useState("packages");
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<AdminPackage | null>(null);
  const { data: courses = [] } = useQuery<Course[]>({ queryKey: ["/api/courses"] });

  const openNew = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  return (
    <DashboardLayout>
      <Header
        title="Packages & Transactions"
        actions={
          <ListToolbar
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder={tab === "packages" ? "Search packages..." : "Search buyer, email, phone, payment ID..."}
            action={
              tab === "packages" ? (
                <Button onClick={openNew} className="rounded-full">
                  <Plus className="mr-1 h-4 w-4" /> New package
                </Button>
              ) : undefined
            }
          />
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="packages">Packages</TabsTrigger>
          <TabsTrigger value="orders">Transactions</TabsTrigger>
        </TabsList>
        <TabsContent value="packages">
          <PackagesTab
            search={search}
            courses={courses}
            onEdit={(p) => {
              setEditing(p);
              setDialogOpen(true);
            }}
          />
        </TabsContent>
        <TabsContent value="orders">
          <OrdersTab search={search} />
        </TabsContent>
      </Tabs>
      <PackageDialog open={dialogOpen} onOpenChange={setDialogOpen} editing={editing} courses={courses} />
    </DashboardLayout>
  );
}
