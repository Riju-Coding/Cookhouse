import {
  LayoutDashboard,
  Package,
  Tags,
  Building2,
  Percent,
  Users,
  Layers,
  Grid3X3,
  Settings,
  FileText,
  Building,
  FileSignature,
  Calendar,
  MonitorUp,
  BrainCircuit,
  MapPin,
  Ticket,
  Code,
  Activity,
  Upload,
  Sparkles,
  ClipboardList,
  ChefHat,
  Truck,
  Mail,
  Contact,
  type LucideIcon,
} from "lucide-react";

export type UiMode = "new" | "classic";

export type InhouseEcosystem =
  | "command"
  | "vendor_erp"
  | "client_portal"
  | "workplace"
  | "devops_pm"
  | "platform_bi";

export interface AdminNavItem {
  name: string;
  href: string;
  icon: LucideIcon;
  category: string;
  ecosystem: InhouseEcosystem;
  engine: "INHOUSE_V2" | "FIRESTORE_LIVE";
}

export const ECOSYSTEM_TABS: Array<{ key: "all" | InhouseEcosystem; label: string; description: string }> = [
  { key: "all", label: "All Apps", description: "Unified INhouseFM Enterprise Directory" },
  { key: "vendor_erp", label: "Vendor ERP", description: "3-Way Ingredients, Recipes, FEFO Stock, KOT & GST" },
  { key: "client_portal", label: "Client & Meals", description: "Buildings, 5-Tier Menus, Subsidies, QR & Wallet" },
  { key: "workplace", label: "Workplace HR/ITSM", description: "HRMS, Isolated Payroll, Helpdesk & SLAs" },
  { key: "devops_pm", label: "Projects & DevOps", description: "Kanban, Timesheets, ITAM/GRC & Release CAB" },
  { key: "platform_bi", label: "Core, Flow & BI", description: "Tenant IAM, Flow Studio, Analytics & SecOps" },
];

export const ADMIN_CATEGORIES = [
  { key: "main", label: "Main", icon: LayoutDashboard },
  { key: "ingredients", label: "Ingredients Management", icon: Package },
  { key: "master", label: "Master Data", icon: Settings },
  { key: "meals", label: "Meal Management", icon: FileText },
  { key: "services", label: "Services Management", icon: Settings },
  { key: "organization", label: "Organization", icon: Building2 },
  { key: "menu-management", label: "Menu Management", icon: Building2 },
  { key: "vendors", label: "Vendors Management", icon: Building2 },
  { key: "attendance", label: "Attendance", icon: MapPin },
  { key: "tasks", label: "Tasks", icon: Code },
  { key: "system-admin", label: "System Administration", icon: Settings },
];

export const ADMIN_NAVIGATION: AdminNavItem[] = [
  { name: "Dashboard", href: "/admin", icon: LayoutDashboard, category: "main", ecosystem: "command", engine: "INHOUSE_V2" },
  { name: "INhouseFM Core OS", href: "/admin/inhouse-core", icon: Sparkles, category: "system-admin", ecosystem: "platform_bi", engine: "INHOUSE_V2" },
  { name: "INhouseFM Vendor ERP", href: "/admin/inhouse-vendor-erp", icon: ChefHat, category: "vendors", ecosystem: "vendor_erp", engine: "INHOUSE_V2" },
  { name: "INhouseFM Client Portal", href: "/admin/inhouse-client-portal", icon: Ticket, category: "organization", ecosystem: "client_portal", engine: "INHOUSE_V2" },
  { name: "INhouseFM Workplace (HR/ITSM)", href: "/admin/inhouse-workplace", icon: ClipboardList, category: "tasks", ecosystem: "workplace", engine: "INHOUSE_V2" },
  { name: "INhouseFM People & Roles", href: "/admin/inhouse-people", icon: Users, category: "system-admin", ecosystem: "workplace", engine: "INHOUSE_V2" },
  { name: "INhouseFM DevOps & Projects", href: "/admin/inhouse-devops-pm", icon: Code, category: "tasks", ecosystem: "devops_pm", engine: "INHOUSE_V2" },
  { name: "People 360", href: "/admin/people", icon: Contact, category: "system-admin", ecosystem: "workplace", engine: "INHOUSE_V2" },
  { name: "Mail Center", href: "/admin/mail-settings", icon: Mail, category: "system-admin", ecosystem: "platform_bi", engine: "INHOUSE_V2" },
  { name: "INhouseFM Automation & BI", href: "/admin/inhouse-automation-bi", icon: Sparkles, category: "system-admin", ecosystem: "platform_bi", engine: "INHOUSE_V2" },
  { name: "Team Management", href: "/admin/team-management", icon: Users, category: "main", ecosystem: "workplace", engine: "FIRESTORE_LIVE" },
  { name: "Ingredients", href: "/admin/ingredients", icon: Package, category: "ingredients", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Stock Management", href: "/admin/stock-management", icon: ClipboardList, category: "ingredients", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "GP", href: "/admin/gp", icon: Layers, category: "ingredients", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "SubGp", href: "/admin/subgp", icon: Grid3X3, category: "ingredients", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Import Excel", href: "/admin/import", icon: Upload, category: "ingredients", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Templates", href: "/admin/templates", icon: Tags, category: "master", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Brands", href: "/admin/brands", icon: Building2, category: "master", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Sub Brands", href: "/admin/sub-brands", icon: Building2, category: "master", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Types", href: "/admin/types", icon: FileText, category: "master", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Defaults", href: "/admin/defaults", icon: Settings, category: "master", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Tax Templates", href: "/admin/tax-templates", icon: Percent, category: "master", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Suppliers", href: "/admin/suppliers", icon: Users, category: "master", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Categories", href: "/admin/categories", icon: Tags, category: "master", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Meal Plans", href: "/admin/meal-plans", icon: FileText, category: "meals", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Sub Meal Plans", href: "/admin/sub-meal-plans", icon: Grid3X3, category: "meals", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Menu Items", href: "/admin/menu-items", icon: FileText, category: "meals", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Recipe Master", href: "/admin/recipes", icon: ChefHat, category: "meals", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Daily Food Dispatch", href: "/admin/dispatch", icon: Truck, category: "menu-management", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Services", href: "/admin/services", icon: Settings, category: "services", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Sub Services", href: "/admin/sub-services", icon: Grid3X3, category: "services", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Companies", href: "/admin/companies", icon: Building2, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Buildings", href: "/admin/buildings", icon: FileSignature, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Compliances", href: "/admin/compliances", icon: FileText, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "KAM Notebook", href: "/admin/kam-notebook", icon: FileText, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Tickets & Rewards", href: "/admin/ticketing", icon: Ticket, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Public QR Links", href: "/admin/qr-links", icon: Ticket, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Developer Board", href: "/admin/developer-board", icon: Code, category: "organization", ecosystem: "devops_pm", engine: "FIRESTORE_LIVE" },
  { name: "Combined Menu Creation", href: "/admin/combined-menu", icon: Building2, category: "menu-management", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Combined Menu Management", href: "/admin/combined-menu-management", icon: Building2, category: "menu-management", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Menu Tracker", href: "/admin/updations", icon: Building2, category: "menu-management", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Company Wise Menu", href: "/admin/company-menus", icon: FileSignature, category: "menu-management", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Excel Company Menu Upload", href: "/admin/company-menus/excel-upload", icon: Upload, category: "menu-management", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Presentation", href: "/admin/presentation", icon: MonitorUp, category: "menu-management", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Corporate Deck (PDF)", href: "/admin/corporate-deck", icon: FileText, category: "menu-management", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Menu Planning Rules", href: "/admin/menu-planning-rules", icon: Settings, category: "menu-management", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "AI Training Module", href: "/admin/ai-training", icon: BrainCircuit, category: "system-admin", ecosystem: "platform_bi", engine: "FIRESTORE_LIVE" },
  { name: "Corporate Calendar", href: "/admin/corporate-calendar", icon: Calendar, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Structure Assignment", href: "/admin/structure-assignment", icon: Calendar, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Structure Management", href: "/admin/structure-management", icon: Settings, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Meal Plan Structure", href: "/admin/meal-plan-structure", icon: FileText, category: "organization", ecosystem: "client_portal", engine: "FIRESTORE_LIVE" },
  { name: "Vendors Management", href: "/admin/vendors", icon: FileText, category: "vendors", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Vendor HO SOPs", href: "/admin/vendor-ho-templates", icon: Sparkles, category: "vendors", ecosystem: "vendor_erp", engine: "FIRESTORE_LIVE" },
  { name: "Approvals Inbox", href: "/admin/approvals", icon: FileSignature, category: "vendors", ecosystem: "workplace", engine: "FIRESTORE_LIVE" },
  { name: "Attendance Management", href: "/admin/attendance", icon: MapPin, category: "attendance", ecosystem: "workplace", engine: "FIRESTORE_LIVE" },
  { name: "Admin Activity", href: "/admin/attendance-dashboard", icon: Activity, category: "attendance", ecosystem: "workplace", engine: "FIRESTORE_LIVE" },
  { name: "Task Manager", href: "/admin/task-manager", icon: Code, category: "tasks", ecosystem: "devops_pm", engine: "FIRESTORE_LIVE" },
  { name: "Access Management", href: "/admin/access-management", icon: Settings, category: "system-admin", ecosystem: "platform_bi", engine: "FIRESTORE_LIVE" },
  { name: "Roles", href: "/admin/roles", icon: Users, category: "system-admin", ecosystem: "platform_bi", engine: "FIRESTORE_LIVE" },
  { name: "Permissions", href: "/admin/permissions", icon: Settings, category: "system-admin", ecosystem: "platform_bi", engine: "FIRESTORE_LIVE" },
  { name: "Users", href: "/admin/users", icon: Users, category: "system-admin", ecosystem: "platform_bi", engine: "FIRESTORE_LIVE" },
];

export const UI_MODE_STORAGE_KEY = "inhousefm_ui_mode";

export function parseUiMode(value: string | null | undefined): UiMode {
  return value === "classic" ? "classic" : "new";
}
