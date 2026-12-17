"use client"

import React, { useState, useEffect, useMemo } from "react"
import { db } from "@/lib/firebase"
import { collection, getDocs } from "firebase/firestore"
import { usersService, type User } from "@/lib/firestore/usersService"
import { rolesService } from "@/lib/firestore/rolesService"
import { cafeteriasService } from "@/lib/firestore/cafeteriasService"
import { globalShiftsService, type GlobalShift } from "@/lib/firestore/globalShiftsService"
import { complianceTemplatesService, type ComplianceTemplate } from "@/lib/firestore/complianceTemplatesService"
import { qrLinksService, type QRLink } from "@/lib/firestore/qrLinksService"
import { toast } from "@/hooks/use-toast"
import dynamic from "next/dynamic"
import { ComplianceBuilder } from "@/components/compliances/ComplianceBuilder"
import { useAuth } from "@/hooks/use-auth"
import { QRCodeSVG } from "qrcode.react"

// Icons
import { UserPlus, Users, Pencil, Trash2, Search, Filter, Mail, Phone, MapPin, Building, Lock, CheckCircle, Clock, Plus, Ban, FileText, Store, FileCheck, QrCode, Ticket as TicketIcon, Link as LinkIcon, Download, ExternalLink, Sparkles } from "lucide-react"

// UI Components
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { OrganizationHierarchyView } from "@/components/users/OrganizationHierarchyView"
import { KAMHierarchyView } from "@/components/users/KAMHierarchyView"
import { HierarchicalUsersView } from "@/components/users/HierarchicalUsersView"

// ── Dynamic imports for Google Maps (avoid SSR) ──────────────────────────────
const GoogleMapPicker = dynamic(() => import("@/components/google-map-picker"), {
  ssr: false,
  loading: () => <div className="h-64 w-full bg-gray-100 animate-pulse rounded-md flex items-center justify-center text-gray-400">Loading Map...</div>
})

const initialUserState: Omit<User, "id" | "createdAt" | "updatedAt"> = {
  name: "",
  email: "",
  phone: "",
  // No default: the admin must pick the user type (it used to silently default to Super Admin).
  userType: '' as User['userType'],
  roleId: "",
  roleKey: "",
  vendorId: "",
  companyIds: [],
  canApproveRequests: false,
  canRequestChanges: false,
  allowHoAttendance: false,
  canViewTickets: false,
  canResolveTickets: false,
  requirePhotoForTicketResolution: false,
  canManageQRLinks: false,
  canAccessVendorSOP: false,
  canAccessTemperature: false,
  canAccessFefo: false,
  canSetSiteLocation: false,
  buildingIds: [],
  cafeteriaIds: [],
  assignedShifts: [],
  managerId: "",
  status: 'active',
  departments: [],
  receiveFeedbackEmails: false,
}

export default function UserManagementPage() {
  const { userProfile, isSuperAdmin, hasPermission } = useAuth()
  const [data, setData] = useState<User[]>([])
  
  const [roles, setRoles] = useState<any[]>([])
  const [vendors, setVendors] = useState<any[]>([])
  const [companies, setCompanies] = useState<any[]>([])
  const [buildings, setBuildings] = useState<any[]>([])
  const [cafeterias, setCafeterias] = useState<any[]>([])
  const [globalShifts, setGlobalShifts] = useState<GlobalShift[]>([])
  const [complianceTemplates, setComplianceTemplates] = useState<ComplianceTemplate[]>([])
  const [qrLinks, setQrLinks] = useState<QRLink[]>([])
  const [isQrModalOpen, setIsQrModalOpen] = useState(false)
  const [selectedUserForQr, setSelectedUserForQr] = useState<User | null>(null)
  const [filterTab, setFilterTab] = useState("all")

  // Departments derived from QR links categories + standard categories
  const allDepartments: string[] = useMemo(() => {
    const deptSet = new Set<string>(["Cleaning and Hygiene", "Food Quality", "Food Shortage", "Staff"])
    for (const link of qrLinks) {
      const issueCats = link.customization?.issueCategories || []
      for (const cat of issueCats) {
        if (cat) deptSet.add(cat)
      }
      const allCats = link.customization?.allCategories || []
      for (const cat of allCats) {
        if (cat) deptSet.add(cat)
      }
    }
    return Array.from(deptSet)
  }, [qrLinks])
  
  const [loading, setLoading] = useState(true)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [formData, setFormData] = useState(initialUserState)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  // Compliance Modal State
  const [isComplianceModalOpen, setIsComplianceModalOpen] = useState(false)
  const [complianceModalTemplateId, setComplianceModalTemplateId] = useState<string>("new")
  const [complianceModalCafeId, setComplianceModalCafeId] = useState<string>("")
  const [complianceModalBuildingId, setComplianceModalBuildingId] = useState<string>("")
  const [complianceModalCompanyId, setComplianceModalCompanyId] = useState<string>("")

  useEffect(() => {
    if (userProfile) {
      fetchInitialData()
    }
  }, [userProfile?.id, isSuperAdmin])

  const fetchInitialData = async () => {
    try {
      setLoading(true)
      const [usersRes, rolesRes, vendorsSnap, companiesSnap, buildingsSnap, cafeteriasSnap, globalShiftsRes, templatesRes, qrLinksRes] = await Promise.all([
        usersService.getAll(),
        rolesService.getAll(),
        getDocs(collection(db, 'vendors')),
        getDocs(collection(db, 'companies')),
        getDocs(collection(db, 'buildings')),
        getDocs(collection(db, 'cafetarias')), // Ensure this matches your DB collection name
        globalShiftsService.getAll(),
        complianceTemplatesService.getAll(),
        qrLinksService.getAll().catch(() => [])
      ])

      let allUsers = usersRes;
      let allCompanies = companiesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      let allVendors = vendorsSnap.docs.map(d => ({ id: d.id, ...d.data() }));

      if (!isSuperAdmin && userProfile) {
        if (userProfile.userType === 'company_user') {
          const myCompanyIds = userProfile.companyIds || [];
          allUsers = allUsers.filter(u => 
            (u.companyIds || []).some(cid => myCompanyIds.includes(cid)) || 
            (u.userType === 'vendor_staff' && (u.companyIds || []).some(cid => myCompanyIds.includes(cid)))
          );
          allCompanies = allCompanies.filter(c => myCompanyIds.includes(c.id));
        } else if (userProfile.userType === 'vendor_staff') {
          const myVendorId = userProfile.vendorId;
          const myCompanyIds = userProfile.companyIds || [];
          allUsers = allUsers.filter(u => 
            u.vendorId === myVendorId || 
            (u.userType === 'company_user' && (u.companyIds || []).some(cid => myCompanyIds.includes(cid)))
          );
          allVendors = allVendors.filter(v => v.id === myVendorId);
          allCompanies = allCompanies.filter(c => myCompanyIds.includes(c.id));
        }
      }

      setData(allUsers)
      setRoles(rolesRes)
      setVendors(allVendors)
      setCompanies(allCompanies)
      setBuildings(buildingsSnap.docs.map(d => ({ id: d.id, ...d.data() })))
      setCafeterias(cafeteriasSnap.docs.map(d => ({ id: d.id, ...d.data() })))
      setGlobalShifts(globalShiftsRes)
      setComplianceTemplates(templatesRes)
      setQrLinks(qrLinksRes || [])
    } catch (error) {
      console.error(error)
      toast({ title: "Error", description: "Failed to load data", variant: "destructive" })
    } finally {
      setLoading(false)
    }
  }

  const availableManagers = useMemo(() => {
    return data.filter(u => u.id !== editingId);
  }, [data, editingId]);

  const userMatchingQrLinks = useMemo(() => {
    if (!selectedUserForQr) return [];
    const compIds = selectedUserForQr.companyIds || [];
    const cafeIds = selectedUserForQr.cafeteriaIds || [];
    const bldgIds = selectedUserForQr.buildingIds || [];

    return qrLinks.filter(l => {
      if (cafeIds.length > 0 && cafeIds.includes(l.cafeId)) return true;
      if (bldgIds.length > 0 && bldgIds.includes(l.buildingId)) return true;
      if (compIds.length > 0 && compIds.includes(l.companyId)) return true;
      if (selectedUserForQr.userType === 'super_admin' && compIds.length === 0) return true;
      return false;
    });
  }, [qrLinks, selectedUserForQr]);

  const handleOpenUserQrLinks = (user: User) => {
    setSelectedUserForQr(user);
    setIsQrModalOpen(true);
  };

  const downloadUserQR = (link: QRLink) => {
    const svg = document.getElementById(`user-qr-${link.id}`);
    if (!svg) return;
    const svgData = new XMLSerializer().serializeToString(svg);
    const scaledSvgData = svgData
      .replace(/width="140"/, 'width="800"')
      .replace(/height="140"/, 'height="800"');
      
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const img = new Image();
    
    img.onload = () => {
      const qrSize = 800; 
      const padding = 60;
      const headerHeight = 220; 
      
      canvas.width = qrSize + (padding * 2); 
      canvas.height = qrSize + headerHeight + (padding * 2);
      
      if (!ctx) return;
      
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      
      ctx.textAlign = "center";
      const centerX = canvas.width / 2;
      
      ctx.fillStyle = "#0f172a"; 
      ctx.font = "bold 52px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
      ctx.fillText(link.cafeName || "Facility Dining Area", centerX, padding + 65);
      
      ctx.fillStyle = "#64748b";
      ctx.font = "500 30px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
      ctx.fillText(`${link.companyName} • ${link.buildingName}`, centerX, padding + 125);
      
      ctx.drawImage(img, padding, padding + headerHeight, qrSize, qrSize);
      
      const pngFile = canvas.toDataURL("image/png");
      const downloadLink = document.createElement("a");
      downloadLink.download = `QR-${(link.cafeName || 'Facility').replace(/[^a-zA-Z0-9]/g, "_")}.png`;
      downloadLink.href = pngFile;
      downloadLink.click();
    };
    
    img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(scaledSvgData)))}`;
  };

  const [searchQuery, setSearchQuery] = useState("")
  const [selectedCompanyId, setSelectedCompanyId] = useState("all")

  const filteredData = useMemo(() => {
    let result = data;
    
    if (filterTab !== "all") {
      result = result.filter(u => u.userType === filterTab);
    }
    
    if (selectedCompanyId !== "all") {
      result = result.filter(u => u.companyIds?.includes(selectedCompanyId));
    }
    
    if (searchQuery.trim() !== "") {
      const q = searchQuery.toLowerCase();
      result = result.filter(u => 
        u.name.toLowerCase().includes(q) || 
        u.email.toLowerCase().includes(q) ||
        (u.phone && u.phone.includes(q))
      );
    }
    
    return result;
  }, [data, filterTab, searchQuery, selectedCompanyId]);

  const handleRoleChange = (roleId: string) => {
    const selectedRole = roles.find(r => r.id === roleId);
    setFormData(prev => ({
      ...prev,
      roleId,
      roleKey: selectedRole?.key || "",
    }))
  }

  // --- HIERARCHICAL TOGGLE LOGIC ---
  const toggleCompany = (companyId: string, checked: boolean) => {
    setFormData(prev => {
      if (checked) {
        return { ...prev, companyIds: [...(prev.companyIds || []), companyId] }
      } else {
        // If unchecking a company, we MUST uncheck all its buildings and cafeterias to prevent orphaned data
        const relatedBuildingIds = buildings.filter(b => b.companyId === companyId).map(b => b.id);
        const relatedCafeteriaIds = cafeterias.filter(c => relatedBuildingIds.includes(c.buildingId)).map(c => c.id);
        
        return { 
          ...prev, 
          companyIds: (prev.companyIds || []).filter(id => id !== companyId),
          buildingIds: (prev.buildingIds || []).filter(id => !relatedBuildingIds.includes(id)),
          cafeteriaIds: (prev.cafeteriaIds || []).filter(id => !relatedCafeteriaIds.includes(id)),
          assignedShifts: (prev.assignedShifts || []).filter(s => !relatedCafeteriaIds.includes(s.cafeteriaId))
        }
      }
    })
  }

  const toggleBuilding = (buildingId: string, checked: boolean) => {
    setFormData(prev => {
      if (checked) {
        return { ...prev, buildingIds: [...(prev.buildingIds || []), buildingId] }
      } else {
        // If unchecking a building, we MUST uncheck all its cafeterias
        const relatedCafeteriaIds = cafeterias.filter(c => c.buildingId === buildingId).map(c => c.id);
        return { 
          ...prev, 
          buildingIds: (prev.buildingIds || []).filter(id => id !== buildingId),
          cafeteriaIds: (prev.cafeteriaIds || []).filter(id => !relatedCafeteriaIds.includes(id)),
          assignedShifts: (prev.assignedShifts || []).filter(s => !relatedCafeteriaIds.includes(s.cafeteriaId))
        }
      }
    })
  }

  const toggleCafeteria = (cafeteriaId: string, checked: boolean) => {
    setFormData(prev => {
      if (checked) return { ...prev, cafeteriaIds: [...(prev.cafeteriaIds || []), cafeteriaId] }
      return { 
        ...prev, 
        cafeteriaIds: (prev.cafeteriaIds || []).filter(id => id !== cafeteriaId),
        assignedShifts: (prev.assignedShifts || []).filter(s => s.cafeteriaId !== cafeteriaId)
      }
    })
  }

  const handleSelectAllAssignments = () => {
    setFormData(prev => ({
      ...prev,
      companyIds: companies.map(c => c.id),
      buildingIds: buildings.map(b => b.id),
      cafeteriaIds: cafeterias.map(c => c.id)
    }));
  }

  const handleDeselectAllAssignments = () => {
    setFormData(prev => ({
      ...prev,
      companyIds: [],
      buildingIds: [],
      cafeteriaIds: [],
      assignedShifts: prev.assignedShifts?.filter(s => s.cafeteriaId === 'global') || []
    }));
  }

  const handleQuickCreateCafe = async (companyId: string, buildingId: string) => {
    const cafeName = prompt("Enter the name for the new Cafeteria (e.g. Main Cafe):")
    if (!cafeName?.trim()) return

    try {
      setIsSaving(true)
      const newCafeDocRef = await cafeteriasService.add({
        name: cafeName.trim(),
        companyId,
        buildingId,
        vendorId: "",
        status: "active"
      })

      const actualNewCafeId = newCafeDocRef.id;

      // Add to local state so it renders immediately
      const newCafe = {
        id: actualNewCafeId,
        name: cafeName.trim(),
        companyId,
        buildingId,
        vendorId: "",
        status: "active"
      }
      setCafeterias(prev => [...prev, newCafe])

      // Automatically select it for the user
      setFormData(prev => ({
        ...prev,
        cafeteriaIds: [...(prev.cafeteriaIds || []), actualNewCafeId]
      }))

      toast({ title: "Success", description: "Cafeteria created and selected automatically!" })
    } catch (e) {
      console.error(e)
      toast({ title: "Error", description: "Failed to create cafeteria", variant: "destructive" })
    } finally {
      setIsSaving(false)
    }
  }

  const handleQuickCreateShift = async (cafeId: string) => {
    const shiftName = prompt("Enter Shift Name (e.g. Standard 9-5):")
    if (!shiftName?.trim()) return
    const startTime = prompt("Enter Start Time (HH:MM):", "09:00")
    if (!startTime) return
    const endTime = prompt("Enter End Time (HH:MM):", "18:00")
    if (!endTime) return

    try {
      setIsSaving(true)
      const cafe = cafeterias.find(c => c.id === cafeId)
      if (!cafe) return

      // Safeguard for live browser state that might still have an object instead of a string
      const safeCafeId = typeof cafeId === 'string' ? cafeId : (cafeId as any).id || cafeId;

      const newShift = {
        id: `shift_${Date.now()}`,
        name: shiftName.trim(),
        startTime,
        endTime,
        breaks: []
      }

      const updatedShifts = [...(cafe.shifts || []), newShift]
      
      await cafeteriasService.update(safeCafeId, { shifts: updatedShifts })

      // Update local state
      setCafeterias(prev => prev.map(c => 
        c.id === cafeId ? { ...c, shifts: updatedShifts } : c
      ))

      // Auto assign the shift to the user
      setFormData(prev => ({
        ...prev,
        assignedShifts: [...(prev.assignedShifts || []), {
          cafeteriaId: cafeId,
          shiftId: newShift.id,
          workDays: ["Mon", "Tue", "Wed", "Thu", "Fri"],
          workType: "On-site"
        }]
      }))

      toast({ title: "Success", description: "Shift created and assigned automatically!" })
    } catch (e) {
      console.error(e)
      toast({ title: "Error", description: "Failed to create shift", variant: "destructive" })
    } finally {
      setIsSaving(false)
    }
  }

  const handleQuickEditShift = async (cafeId: string, shift: any) => {
    const shiftName = prompt("Edit Shift Name:", shift.name)
    if (!shiftName?.trim()) return
    const startTime = prompt("Edit Start Time (HH:MM):", shift.startTime)
    if (!startTime) return
    const endTime = prompt("Edit End Time (HH:MM):", shift.endTime)
    if (!endTime) return

    try {
      setIsSaving(true)
      const cafe = cafeterias.find(c => c.id === cafeId)
      if (!cafe) return

      // Safeguard for live browser state that might still have an object instead of a string
      const safeCafeId = typeof cafeId === 'string' ? cafeId : (cafeId as any).id || cafeId;

      const updatedShifts = (cafe.shifts || []).map((s: any) => 
        s.id === shift.id 
          ? { ...s, name: shiftName.trim(), startTime, endTime } 
          : s
      )
      
      await cafeteriasService.update(safeCafeId, { shifts: updatedShifts })

      // Update local state
      setCafeterias(prev => prev.map(c => 
        c.id === cafeId ? { ...c, shifts: updatedShifts } : c
      ))

      toast({ title: "Success", description: "Shift updated successfully!" })
    } catch (e) {
      console.error(e)
      toast({ title: "Error", description: "Failed to update shift", variant: "destructive" })
    } finally {
      setIsSaving(false)
    }
  }

  const handleCreateGlobalShift = async () => {
    const shiftName = prompt("Enter Shift Name (e.g. Standard 9-5):");
    if (!shiftName) return;
    const startTime = prompt("Enter Start Time (HH:MM):", "09:00");
    if (!startTime) return;
    const endTime = prompt("Enter End Time (HH:MM):", "18:00");
    if (!endTime) return;

    try {
      const docRef = await globalShiftsService.add({
        name: shiftName,
        startTime,
        endTime
      });
      const newShift = { id: docRef.id, name: shiftName, startTime, endTime };
      setGlobalShifts(prev => [...prev, newShift]);
      toast({ title: "Success", description: "Global shift created successfully" });
    } catch (err) {
      toast({ title: "Error", description: "Failed to create global shift", variant: "destructive" });
    }
  }

  const toggleShift = (cafeteriaId: string, shiftId: string, checked: boolean) => {
    setFormData(prev => {
      const current = prev.assignedShifts || [];
      if (checked) {
        return { 
          ...prev, 
          assignedShifts: [...current, { 
            cafeteriaId, 
            shiftId,
            workDays: ["Mon", "Tue", "Wed", "Thu", "Fri"], // Default to weekdays
            workType: "On-site"
          }] 
        }
      } else {
        return { ...prev, assignedShifts: current.filter(s => !(s.cafeteriaId === cafeteriaId && s.shiftId === shiftId)) }
      }
    })
  }

  const updateShiftDetails = (cafeteriaId: string, shiftId: string, updates: Partial<NonNullable<typeof formData.assignedShifts>[0]>) => {
    setFormData(prev => {
      const current = prev.assignedShifts || [];
      return {
        ...prev,
        assignedShifts: current.map(s => {
          if (s.cafeteriaId === cafeteriaId && s.shiftId === shiftId) {
            return { ...s, ...updates };
          }
          return s;
        })
      };
    });
  }
  // --------------------------------

  const handleOpenAdd = () => {
    setEditingId(null)
    setFormData(initialUserState)
    setIsModalOpen(true)
  }

  const handleEdit = (user: User) => {
    setEditingId(user.id)
    setFormData({
      name: user.name,
      email: user.email,
      phone: user.phone || "",
      userType: user.userType,
      roleId: user.roleId,
      roleKey: user.roleKey,
      vendorId: user.vendorId || "none",
      companyIds: user.companyIds || [],
      buildingIds: user.buildingIds || [],
      cafeteriaIds: user.cafeteriaIds || [],
      officeLocation: user.officeLocation || undefined,
      assignedShifts: user.assignedShifts || [],
      managerId: user.managerId || "none",
      status: user.status || 'active',
      canApproveRequests: !!user.canApproveRequests,
      canRequestChanges: !!user.canRequestChanges,
      allowHoAttendance: !!user.allowHoAttendance,
      canViewTickets: !!user.canViewTickets,
      canResolveTickets: !!user.canResolveTickets,
      requirePhotoForTicketResolution: !!user.requirePhotoForTicketResolution,
      canManageQRLinks: !!user.canManageQRLinks,
      canAccessVendorSOP: !!user.canAccessVendorSOP,
      canAccessTemperature: !!user.canAccessTemperature,
      canAccessFefo: !!user.canAccessFefo,
      canSetSiteLocation: !!user.canSetSiteLocation,
      departments: user.departments || [],
      receiveFeedbackEmails: !!user.receiveFeedbackEmails,
    })
    setIsModalOpen(true)
  }

  const handleSave = async () => {
    if (!formData.name || !formData.email || !formData.roleId || !formData.userType) {
      toast({ title: "Validation Error", description: "Name, Email, User Type and Role are required.", variant: "destructive" })
      return
    }

    try {
      setIsSaving(true)
      
      const payloadToSave: any = {
        ...formData,
        vendorId: formData.vendorId === "none" ? "" : formData.vendorId,
        managerId: formData.managerId === "none" ? "" : formData.managerId,
      }

      // Firestore throws errors if any field is explicitly 'undefined'.
      Object.keys(payloadToSave).forEach(key => {
        if (payloadToSave[key] === undefined) {
          delete payloadToSave[key];
        }
      });

      if (editingId) {
        await usersService.update(editingId, payloadToSave)
        toast({ title: "Success", description: "User updated successfully" })
      } else {
        await usersService.add(payloadToSave)
        toast({ title: "Success", description: "User created successfully" })
      }
      setIsModalOpen(false)
      const updatedUsers = await usersService.getAll()
      setData(updatedUsers)
    } catch (error) {
      console.error("Failed to save user:", error)
      toast({ title: "Error", description: "Operation failed", variant: "destructive" })
    } finally {
      setIsSaving(false)
    }
  }

  const handleToggleStatus = async (user: User) => {
    const newStatus = user.status === 'active' ? 'inactive' : 'active';
    try {
      await usersService.update(user.id, { status: newStatus });
      toast({ title: "Success", description: `User ${newStatus === 'active' ? 'enabled' : 'disabled'}` });
      const updatedUsers = await usersService.getAll();
      setData(updatedUsers);
    } catch (error) {
      toast({ title: "Error", description: "Failed to update status", variant: "destructive" });
    }
  }

  const handleToggleSiteLocationAccess = async (user: User) => {
    const newStatus = !user.canSetSiteLocation;
    try {
      await usersService.update(user.id, { canSetSiteLocation: newStatus });
      setData(prev => prev.map(u => u.id === user.id ? { ...u, canSetSiteLocation: newStatus } : u));
      toast({
        title: newStatus ? "📍 Site Location Access Granted" : "🔒 Site Location Access Revoked",
        description: newStatus 
          ? `Temporary GPS calibration permission enabled for ${user.name}. They can now set site location in CatterCom Attendance.`
          : `Site location permission disabled for ${user.name}.`,
      });
    } catch (error: any) {
      toast({
        title: "Update Failed",
        description: error.message || "Failed to toggle location permission",
        variant: "destructive"
      });
    }
  }

  const handleDelete = async (id: string) => {
    if (!confirm("Are you sure you want to delete this user?")) return
    try {
      await usersService.delete(id)
      toast({ title: "Success", description: "User deleted" })
      setData(data.filter(item => item.id !== id))
    } catch (error) {
      toast({ title: "Error", description: "Delete failed", variant: "destructive" })
    }
  }

  const getVendorName = (id: string) => vendors.find(v => v.id === id)?.name || <span className="text-gray-400">—</span>;
  const getManagerName = (id: string) => data.find(u => u.id === id)?.name || <span className="text-gray-400">—</span>;

  return (
    <div className="space-y-6 p-2">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Users className="h-6 w-6 text-blue-600" /> User Management
          </h1>
          <p className="text-gray-600">Manage system users, assign roles, and assign locations.</p>
        </div>
        {(isSuperAdmin || hasPermission('CAN_EDIT_USERS') || userProfile?.userType === 'company_user' || userProfile?.userType === 'vendor_staff') && (
          <Button onClick={handleOpenAdd}>
            <Plus className="mr-2 h-4 w-4" /> Create User
          </Button>
        )}
      </div>

      <Tabs defaultValue="hierarchy_view" className="w-full">
        <div className="mb-4">
          <TabsList>
            <TabsTrigger value="hierarchy_view">Hierarchical View</TabsTrigger>
            <TabsTrigger value="list">Flat List</TabsTrigger>
            <TabsTrigger value="hierarchy">Organization Overview</TabsTrigger>
            <TabsTrigger value="kam_hierarchy">KAM Overview</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="hierarchy_view" className="mt-0">
          <HierarchicalUsersView 
            users={filteredData} 
            companies={companies} 
            vendors={vendors} 
            buildings={buildings} 
            cafeterias={cafeterias} 
          />
        </TabsContent>

        <TabsContent value="list" className="mt-0">
          <div className="rounded-md border bg-white shadow-sm overflow-hidden flex flex-col h-full">
            <div className="border-b p-2 flex flex-wrap items-center justify-between gap-3">
              <Tabs defaultValue="all" onValueChange={(v) => setFilterTab(v)}>
                <TabsList>
                  <TabsTrigger value="all">All Users</TabsTrigger>
                  {isSuperAdmin && <TabsTrigger value="employee">Employees</TabsTrigger>}
                  <TabsTrigger value="company_user">Company Users</TabsTrigger>
                  <TabsTrigger value="vendor_staff">Vendor Staff</TabsTrigger>
                  {isSuperAdmin && <TabsTrigger value="super_admin">Super Admins</TabsTrigger>}
                </TabsList>
              </Tabs>
              <div className="flex items-center gap-2 flex-1 max-w-md">
                <div className="relative flex-1">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-500" />
                  <Input 
                    placeholder="Search by name, email, or phone..." 
                    className="pl-9 bg-gray-50/50"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
                <div className="w-[200px]">
                  <Select value={selectedCompanyId} onValueChange={setSelectedCompanyId}>
                    <SelectTrigger>
                      <SelectValue placeholder="All Companies" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Companies</SelectItem>
                      {companies.map(c => (
                        <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
            <Table>
          <TableHeader className="bg-gray-50">
            <TableRow>
              <TableHead>User Info</TableHead>
              <TableHead>Role & Type</TableHead>
              <TableHead>Vendor</TableHead>
              <TableHead>Reporting To</TableHead>
              <TableHead>Assignments & Shifts</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={7} className="h-24 text-center">Loading Users...</TableCell></TableRow>
            ) : filteredData.map((user) => (
              <TableRow key={user.id} className={user.status === 'inactive' ? 'bg-gray-50 text-gray-500' : ''}>
                <TableCell>
                  <div className="font-semibold">{user.name}</div>
                  <div className="text-xs text-gray-500">{user.email}</div>
                  {user.phone && <div className="text-[10px] text-gray-400 mt-0.5">{user.phone}</div>}
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 uppercase text-[10px]">
                      {user.roleKey}
                    </Badge>
                    <span className="text-[10px] text-gray-500 uppercase">{user.userType?.replace('_', ' ')}</span>
                    <div className="flex flex-wrap gap-1 mt-0.5">
                      {user.canViewTickets && <Badge variant="outline" className="text-[9px] py-0 px-1 bg-indigo-50 text-indigo-700 border-indigo-200 font-medium">🎫 Tickets</Badge>}
                      {user.canResolveTickets && <Badge variant="outline" className="text-[9px] py-0 px-1 bg-emerald-50 text-emerald-700 border-emerald-200 font-medium">✓ Resolve</Badge>}
                      {user.requirePhotoForTicketResolution && <Badge variant="outline" className="text-[9px] py-0 px-1 bg-amber-50 text-amber-700 border-amber-200 font-medium">📸 Photo Proof</Badge>}
                      {user.canManageQRLinks && <Badge variant="outline" className="text-[9px] py-0 px-1 bg-purple-50 text-purple-700 border-purple-200 font-medium">QR Link</Badge>}
                      {user.canAccessVendorSOP && <Badge variant="outline" className="text-[9px] py-0 px-1 bg-sky-50 text-sky-700 border-sky-200 font-medium">✨ Vendor SOP</Badge>}
                      {user.canAccessTemperature && <Badge variant="outline" className="text-[9px] py-0 px-1 bg-rose-50 text-rose-700 border-rose-200 font-medium">🌡️ Temp</Badge>}
                      {user.canAccessFefo && <Badge variant="outline" className="text-[9px] py-0 px-1 bg-amber-50 text-amber-700 border-amber-200 font-medium">📦 FIFO/FEFO</Badge>}
                      {user.canSetSiteLocation && <Badge variant="outline" className="text-[9px] py-0 px-1 bg-emerald-50 text-emerald-800 border-emerald-300 font-bold">📍 Set Location (Temp)</Badge>}
                    </div>
                    {/* Assigned Departments & Email Alerts */}
                    {(user.departments && user.departments.length > 0) ? (
                      <div className="flex flex-wrap items-center gap-1 mt-1 pt-1 border-t border-slate-100">
                        <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Dept:</span>
                        {user.departments.map(dept => (
                          <Badge key={dept} variant="outline" className="text-[9px] py-0 px-1 bg-purple-50 text-purple-700 border-purple-200 font-semibold">
                            🏷️ {dept}
                          </Badge>
                        ))}
                        {user.receiveFeedbackEmails && (
                          <Badge variant="outline" className="text-[9px] py-0 px-1 bg-emerald-50 text-emerald-700 border-emerald-200 font-bold">
                            ✉️ Email Alerts
                          </Badge>
                        )}
                      </div>
                    ) : (
                      user.receiveFeedbackEmails ? (
                        <div className="flex items-center gap-1 mt-1 pt-1 border-t border-slate-100">
                          <Badge variant="outline" className="text-[9px] py-0 px-1 bg-emerald-50 text-emerald-700 border-emerald-200 font-bold">
                            ✉️ All Depts Alerts
                          </Badge>
                        </div>
                      ) : null
                    )}
                  </div>
                </TableCell>
                <TableCell className="text-sm">{getVendorName(user.vendorId)}</TableCell>
                <TableCell className="text-sm font-medium text-gray-600">
                  {user.managerId ? getManagerName(user.managerId) : "—"}
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    {user.companyIds?.length > 0 && <span className="text-[10px] font-semibold text-blue-600 bg-blue-50 px-2 py-0.5 rounded w-fit">{user.companyIds.length} Companies</span>}
                    {user.buildingIds?.length > 0 && <span className="text-[10px] font-semibold text-purple-600 bg-purple-50 px-2 py-0.5 rounded w-fit">{user.buildingIds.length} Buildings</span>}
                    {user.cafeteriaIds?.length > 0 && <span className="text-[10px] font-semibold text-orange-600 bg-orange-50 px-2 py-0.5 rounded w-fit">{user.cafeteriaIds.length} Cafeterias</span>}
                    {(user.assignedShifts?.length || 0) > 0 && <span className="text-[10px] font-semibold text-teal-600 bg-teal-50 px-2 py-0.5 rounded w-fit">{user.assignedShifts?.length} Shifts</span>}
                    {(!user.companyIds?.length && !user.buildingIds?.length && !user.cafeteriaIds?.length && !(user.assignedShifts?.length || 0)) && <span className="text-xs text-gray-400">—</span>}
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant={user.status === 'active' ? 'default' : 'secondary'}>
                    {user.status || 'active'}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-1.5">
                    {/* Temporary Button: Allow User/Supervisor to Set Site Location */}
                    <Button 
                      variant="ghost" 
                      title={user.canSetSiteLocation ? "Temporary Site Location: ENABLED (Click to revoke)" : "Temporary Site Location: DISABLED (Click to enable so this user/supervisor can set site location in attendance)"} 
                      className={`h-8 px-2 flex items-center gap-1 text-xs rounded-md border transition-all ${
                        user.canSetSiteLocation 
                          ? "bg-amber-100/90 text-amber-900 border-amber-300 hover:bg-amber-200 font-semibold" 
                          : "text-gray-400 border-dashed border-gray-200 hover:text-amber-700 hover:border-amber-200 hover:bg-amber-50"
                      }`} 
                      onClick={() => handleToggleSiteLocationAccess(user)}
                    >
                      <MapPin className={`h-3.5 w-3.5 ${user.canSetSiteLocation ? "text-amber-700 fill-amber-500" : "text-gray-400"}`} />
                      <span className="hidden xl:inline text-[10px]">
                        {user.canSetSiteLocation ? "Site GPS On" : "Allow GPS"}
                      </span>
                    </Button>
                    <Button 
                      variant="ghost" 
                      title="View Assigned Facility QR Codes" 
                      className="h-8 w-8 p-0 text-purple-600 hover:text-purple-800 hover:bg-purple-50" 
                      onClick={() => handleOpenUserQrLinks(user)}
                    >
                      <QrCode className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" className="h-8 w-8 p-0 text-blue-600 hover:text-blue-800 hover:bg-blue-50" onClick={() => handleEdit(user)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" className={`h-8 w-8 p-0 ${user.status === 'active' ? 'text-orange-600 hover:text-orange-800 hover:bg-orange-50' : 'text-green-600 hover:text-green-800 hover:bg-green-50'}`} onClick={() => handleToggleStatus(user)}>
                      {user.status === 'active' ? <Ban className="h-4 w-4" /> : <CheckCircle className="h-4 w-4" />}
                    </Button>
                    <Button variant="ghost" className="h-8 w-8 p-0 text-red-600 hover:text-red-800 hover:bg-red-50" onClick={() => handleDelete(user.id)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            </TableBody>
          </Table>
        </div>
        </TabsContent>

        <TabsContent value="hierarchy" className="mt-0">
          <OrganizationHierarchyView 
            users={data} 
            companies={companies} 
            cafeterias={cafeterias} 
            vendors={vendors} 
          />
        </TabsContent>

        <TabsContent value="kam_hierarchy" className="mt-0">
          <KAMHierarchyView 
            users={data} 
            roles={roles}
            companies={companies} 
            buildings={buildings}
            cafeterias={cafeterias} 
            vendors={vendors} 
          />
        </TabsContent>
      </Tabs>

      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit User" : "Create New User"}</DialogTitle>
          </DialogHeader>
          
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 py-4 overflow-y-auto pr-2">
            
            {/* --- SECTION 1: BASIC IDENTITY --- */}
            <div className="col-span-1 md:col-span-2 border-b pb-2">
              <h3 className="text-lg font-semibold text-gray-800">1. Basic Identity</h3>
            </div>
            <div className="space-y-2">
              <Label>Full Name *</Label>
              <Input value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} placeholder="Rahul Sharma" />
            </div>
            <div className="space-y-2">
              <Label>Email Address *</Label>
              <Input type="email" value={formData.email} onChange={e => setFormData({...formData, email: e.target.value})} placeholder="rahul@example.com" />
            </div>
            <div className="space-y-2">
              <Label>Phone Number</Label>
              <Input value={formData.phone} onChange={e => setFormData({...formData, phone: e.target.value})} placeholder="9876543210" />
            </div>
            <div className="space-y-2">
               <Label>User Status</Label>
               <div className="flex items-center space-x-2 h-10 border rounded px-3 bg-gray-50">
                 <Switch
                   checked={formData.status === 'active'}
                   onCheckedChange={(checked) => setFormData({...formData, status: checked ? 'active' : 'inactive'})}
                 />
                 <span className="text-sm font-medium">{formData.status === 'active' ? 'Active' : 'Inactive'}</span>
               </div>
            </div>

            {/* --- SECTION 2: SYSTEM ROLE --- */}
            <div className="col-span-1 md:col-span-2 border-b pb-2 mt-2">
              <h3 className="text-lg font-semibold text-gray-800">2. System Role</h3>
            </div>
            <div className="space-y-2">
              <Label>User Type *</Label>
              <Select value={formData.userType || undefined} onValueChange={(val: any) => setFormData({...formData, userType: val})}>
                <SelectTrigger>
                  <SelectValue placeholder="Select user type" />
                </SelectTrigger>
                <SelectContent>
                  {isSuperAdmin && <SelectItem value="super_admin">Super Admin</SelectItem>}
                  <SelectItem value="vendor_staff">Vendor Staff</SelectItem>
                  <SelectItem value="company_user">Company User</SelectItem>
                  {isSuperAdmin && <SelectItem value="employee">Employee</SelectItem>}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Role *</Label>
              <Select value={formData.roleId} onValueChange={handleRoleChange}>
                <SelectTrigger><SelectValue placeholder="Select a Role" /></SelectTrigger>
                <SelectContent>
                  {roles.map(r => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            {/* --- SECTION 3: ASSIGNMENTS --- */}
            <div className="col-span-1 md:col-span-2 border-b pb-2 mt-2">
              <h3 className="text-lg font-semibold text-gray-800">3. Assignments</h3>
            </div>

            {/* --- COMPANY ASSIGNMENT (For Company Admin / User) --- */}
            {formData.userType === 'company_user' && (
              <div className="space-y-2">
                <Label>Assigned Company *</Label>
                <Select 
                  value={formData.companyIds?.[0] || "none"} 
                  onValueChange={(val) => {
                    if (val === "none") setFormData({...formData, companyIds: []})
                    else setFormData({...formData, companyIds: [val]})
                  }}
                >
                  <SelectTrigger><SelectValue placeholder="Select Company" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none" className="text-gray-400">Select a Company</SelectItem>
                    {companies.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* --- VENDOR ASSIGNMENT --- */}
            <div className="space-y-2">
              <Label>
                {formData.userType === 'company_user' 
                  ? "Assigned Vendor (Optional, restricts view to this vendor)" 
                  : "Vendor (Employer) *"}
              </Label>
              <Select value={formData.vendorId} onValueChange={(val) => setFormData({...formData, vendorId: val})}>
                <SelectTrigger><SelectValue placeholder="Select Vendor" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" className="text-gray-400">No Vendor</SelectItem>
                  {vendors.map(v => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label>Reports To (Manager)</Label>
              <Select value={formData.managerId} onValueChange={(val) => setFormData({...formData, managerId: val})}>
                <SelectTrigger><SelectValue placeholder="Select Manager" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" className="text-gray-400">No Manager</SelectItem>
                  {availableManagers.map(m => (
                    <SelectItem key={m.id} value={m.id}>{m.name} ({m.roleKey})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* --- NESTED LOCATIONS ASSIGNMENT --- */}
            {formData.userType !== 'employee' && formData.userType !== 'company_user' ? (
            <div className="col-span-2 space-y-3 mt-4 border rounded-lg p-4 bg-gray-50/50">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <Label className="text-blue-700 font-semibold text-base">Location & Shift Assignments</Label>
                    <p className="text-xs text-gray-500">Select a company, building, and cafeteria to assign working shifts to this user.</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={handleSelectAllAssignments} className="h-7 text-xs">
                      Select All
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={handleDeselectAllAssignments} className="h-7 text-xs">
                      Clear All
                    </Button>
                  </div>
                </div>
              </div>
              
              <div className="space-y-3 border border-gray-200 bg-white rounded-md p-3 max-h-64 overflow-y-auto">
                {companies.length === 0 && <p className="text-sm text-gray-500">No companies found.</p>}
                
                {companies.map(company => {
                  const isCompanyChecked = (formData.companyIds || []).includes(company.id);
                  const companyBuildings = buildings.filter(b => b.companyId === company.id);

                  return (
                    <div key={company.id} className="space-y-2">
                      {/* COMPANY LEVEL */}
                      <div className="flex items-center space-x-2 font-medium">
                        <Checkbox 
                          id={`comp-${company.id}`} 
                          checked={isCompanyChecked} 
                          onCheckedChange={(c) => toggleCompany(company.id, !!c)} 
                        />
                        <Label htmlFor={`comp-${company.id}`} className="cursor-pointer">{company.name}</Label>
                      </div>

                      {/* BUILDINGS LEVEL (Only show if Company is checked) */}
                      {isCompanyChecked && companyBuildings.length > 0 && (
                        <div className="ml-6 space-y-2 border-l-2 border-gray-100 pl-3">
                          {companyBuildings.map(building => {
                            const isBuildingChecked = (formData.buildingIds || []).includes(building.id);
                            const buildingCafeterias = cafeterias.filter(c => c.buildingId === building.id);

                            return (
                              <div key={building.id} className="space-y-2">
                                <div className="flex items-center space-x-2 text-sm text-gray-700">
                                  <Checkbox 
                                    id={`build-${building.id}`} 
                                    checked={isBuildingChecked} 
                                    onCheckedChange={(c) => toggleBuilding(building.id, !!c)} 
                                  />
                                  <Label htmlFor={`build-${building.id}`} className="cursor-pointer flex items-center gap-1">
                                    <Building className="h-3 w-3 text-purple-400" /> {building.name}
                                  </Label>
                                </div>

                                {/* CAFETERIAS LEVEL (Only show if Building is checked) */}
                                {isBuildingChecked && buildingCafeterias.length > 0 && (
                                  <div className="ml-6 space-y-2">
                                    {buildingCafeterias.map(cafe => {
                                      const isCafeChecked = (formData.cafeteriaIds || []).includes(cafe.id);
                                      return (
                                      <div key={cafe.id} className="space-y-1">
                                        <div className="flex items-center space-x-2 text-sm text-gray-600 bg-gray-50 p-1 rounded w-fit pr-3 border border-gray-100">
                                          <Checkbox 
                                            id={`cafe-${cafe.id}`} 
                                            checked={isCafeChecked} 
                                            onCheckedChange={(c) => toggleCafeteria(cafe.id, !!c)} 
                                          />
                                          <Label htmlFor={`cafe-${cafe.id}`} className="cursor-pointer flex items-center gap-1">
                                            <Store className="h-3 w-3 text-orange-400" /> {cafe.name}
                                          </Label>
                                        </div>
                                        
                                        {/* SHIFTS LEVEL */}
                                        {isCafeChecked && cafe.shifts && cafe.shifts.length > 0 && (
                                          <div className="ml-6 space-y-2 py-2">
                                            {cafe.shifts.map((shift: any) => {
                                              const assignment = (formData.assignedShifts || []).find(s => s.cafeteriaId === cafe.id && s.shiftId === shift.id);
                                              const isShiftChecked = !!assignment;
                                              
                                              return (
                                                <div key={shift.id} className="p-2 border rounded-md bg-white space-y-2">
                                                  <div className="flex items-center space-x-2 text-sm font-medium text-gray-700">
                                                    <Checkbox 
                                                      id={`shift-${cafe.id}-${shift.id}`} 
                                                      checked={isShiftChecked}
                                                      onCheckedChange={(c) => toggleShift(cafe.id, shift.id, !!c)}
                                                    />
                                                    <Label htmlFor={`shift-${cafe.id}-${shift.id}`} className="cursor-pointer">
                                                      {shift.name} ({shift.startTime}-{shift.endTime})
                                                    </Label>
                                                    <Button 
                                                      type="button" 
                                                      variant="ghost" 
                                                      size="icon" 
                                                      className="h-5 w-5 text-gray-400 hover:text-blue-600"
                                                      onClick={() => handleQuickEditShift(cafe.id, shift)}
                                                    >
                                                      <Pencil className="h-3 w-3" />
                                                    </Button>
                                                  </div>
                                                  
                                                  {isShiftChecked && assignment && (
                                                    <div className="ml-6 pl-4 border-l-2 border-indigo-100 space-y-3 pt-1 pb-1">
                                                      <div className="space-y-1.5">
                                                        <Label className="text-xs text-gray-500">Work Days</Label>
                                                        <div className="flex flex-wrap gap-1.5">
                                                          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(day => (
                                                            <Badge 
                                                              key={day}
                                                              variant={assignment.workDays?.includes(day) ? "default" : "outline"}
                                                              className={`cursor-pointer text-[10px] ${assignment.workDays?.includes(day) ? 'bg-indigo-600' : 'text-gray-400'}`}
                                                              onClick={() => {
                                                                const currentDays = assignment.workDays || [];
                                                                const newDays = currentDays.includes(day) 
                                                                  ? currentDays.filter(d => d !== day)
                                                                  : [...currentDays, day];
                                                                updateShiftDetails(cafe.id, shift.id, { workDays: newDays });
                                                              }}
                                                            >
                                                              {day}
                                                            </Badge>
                                                          ))}
                                                        </div>
                                                      </div>
                                                      
                                                      <div className="space-y-1.5">
                                                        <Label className="text-xs text-gray-500">Work Structure</Label>
                                                        <select 
                                                          className="w-full text-xs border rounded p-1.5 bg-gray-50 text-gray-700 outline-none"
                                                          value={assignment.workType || "On-site"}
                                                          onChange={(e) => updateShiftDetails(cafe.id, shift.id, { workType: e.target.value as any })}
                                                        >
                                                          <option value="On-site">On-site</option>
                                                          <option value="Hybrid">Hybrid</option>
                                                          <option value="Remote">Remote</option>
                                                        </select>
                                                      </div>
                                                    </div>
                                                  )}
                                                </div>
                                              )
                                            })}
                                          </div>
                                        )}

                                        {isCafeChecked && (!cafe.shifts || cafe.shifts.length === 0) && (
                                          <div className="ml-6 space-y-2 py-2">
                                            <div className="p-3 bg-gray-50 border border-dashed rounded text-sm text-gray-500 flex flex-col items-start gap-2">
                                              <p>No shifts exist in this cafeteria yet.</p>
                                              <Button 
                                                type="button" 
                                                variant="outline" 
                                                size="sm" 
                                                onClick={() => handleQuickCreateShift(cafe.id)}
                                                disabled={isSaving}
                                              >
                                                <Plus className="h-3 w-3 mr-1" /> Create a Shift Here
                                              </Button>
                                            </div>
                                          </div>
                                        )}

                                        {/* COMPLIANCE FORMS SECTION */}
                                        {isCafeChecked && (() => {
                                          const cafeCompliances = complianceTemplates.filter(t => 
                                            (t.cafetariaId && t.cafetariaId === cafe.id) ||
                                            (!t.cafetariaId && t.buildingId && t.buildingId === building.id) ||
                                            (!t.cafetariaId && !t.buildingId && t.companyId && t.companyId === company.id)
                                          )
                                          return (
                                            <div className="ml-6 mt-4 mb-2 p-4 bg-purple-50/50 border border-purple-100 rounded-lg flex flex-col gap-3">
                                              <h4 className="text-sm font-bold flex items-center gap-2 text-purple-900">
                                                <FileCheck className="h-4 w-4 text-purple-600" /> Compliance Forms
                                              </h4>
                                              {cafeCompliances.length > 0 ? (
                                                <div className="flex flex-col gap-2">
                                                  {cafeCompliances.map(t => (
                                                    <div key={t.id} className="flex justify-between items-center bg-white p-2.5 border border-purple-100 rounded shadow-sm">
                                                      <span className="text-sm font-medium text-gray-800">{t.name}</span>
                                                      <Button size="sm" variant="outline" className="border-purple-200 text-purple-700 hover:bg-purple-50" onClick={() => {
                                                        setComplianceModalTemplateId(t.id)
                                                        setComplianceModalCafeId(cafe.id)
                                                        setComplianceModalBuildingId(building.id)
                                                        setComplianceModalCompanyId(company.id)
                                                        setIsComplianceModalOpen(true)
                                                      }}>Edit Form</Button>
                                                    </div>
                                                  ))}
                                                  <Button size="sm" variant="ghost" className="self-start text-purple-600 hover:text-purple-800 hover:bg-purple-100/50 mt-1" onClick={() => {
                                                    setComplianceModalTemplateId("new")
                                                    setComplianceModalCafeId(cafe.id)
                                                    setComplianceModalBuildingId(building.id)
                                                    setComplianceModalCompanyId(company.id)
                                                    setIsComplianceModalOpen(true)
                                                  }}>+ Create Another Form</Button>
                                                </div>
                                              ) : (
                                                <div className="flex flex-col items-start gap-3 bg-white p-3 rounded border border-dashed border-purple-200">
                                                  <p className="text-xs text-gray-500">No compliance forms exist for this cafeteria yet.</p>
                                                  <Button size="sm" variant="outline" className="border-purple-200 text-purple-700 hover:bg-purple-50" onClick={() => {
                                                    setComplianceModalTemplateId("new")
                                                    setComplianceModalCafeId(cafe.id)
                                                    setComplianceModalBuildingId(building.id)
                                                    setComplianceModalCompanyId(company.id)
                                                    setIsComplianceModalOpen(true)
                                                  }}>
                                                    <Plus className="h-3 w-3 mr-1" /> Create Compliance Form
                                                  </Button>
                                                </div>
                                              )}
                                            </div>
                                          )
                                        })()}

                                      </div>
                                    )})}
                                  </div>
                                )}
                                
                                {isBuildingChecked && buildingCafeterias.length === 0 && (
                                  <div className="ml-6 space-y-2">
                                    <div className="p-3 bg-gray-50 border border-dashed rounded text-sm text-gray-500 flex flex-col items-start gap-2">
                                      <p>No cafeterias exist in this building yet.</p>
                                      <Button 
                                        type="button" 
                                        variant="outline" 
                                        size="sm" 
                                        onClick={() => handleQuickCreateCafe(company.id, building.id)}
                                        disabled={isSaving}
                                      >
                                        <Plus className="h-3 w-3 mr-1" /> Create a Cafe Here
                                      </Button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
            ) : (
            <div className="col-span-2 space-y-6 mt-4 border rounded-lg p-4 bg-gray-50/50">
              <div>
                <Label className="text-blue-700 font-semibold text-base">Office Location</Label>
                <p className="text-xs text-gray-500 mb-2">Search and pin the specific office location for this employee.</p>
                <div className="h-64 w-full rounded overflow-hidden border">
                  <GoogleMapPicker 
                    onLocationChange={(loc) => {
                      setFormData(prev => ({
                        ...prev,
                        officeLocation: {
                          address: loc.address,
                          latitude: loc.lat,
                          longitude: loc.lng,
                          radius: prev.officeLocation?.radius || 100
                        }
                      }))
                    }}
                    onRadiusChange={(radius) => {
                      setFormData(prev => ({
                        ...prev,
                        officeLocation: {
                          address: prev.officeLocation?.address || "",
                          latitude: prev.officeLocation?.latitude || 0,
                          longitude: prev.officeLocation?.longitude || 0,
                          radius
                        }
                      }))
                    }}
                    radius={formData.officeLocation?.radius || 100}
                    initialLat={formData.officeLocation?.latitude}
                    initialLng={formData.officeLocation?.longitude}
                    initialAddress={formData.officeLocation?.address}
                  />
                </div>
                {formData.officeLocation && (
                  <div className="mt-2 text-xs text-gray-600 bg-white p-2 border rounded">
                    <strong>Saved Location:</strong> {formData.officeLocation.address}
                  </div>
                )}
              </div>
              
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <Label className="text-blue-700 font-semibold text-base">Global Shift Assignments</Label>
                    <p className="text-xs text-gray-500">Assign standard shifts that apply to this employee regardless of specific cafeterias.</p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={handleCreateGlobalShift} className="h-7 text-xs">
                    <Plus className="h-3 w-3 mr-1" /> Create Shift
                  </Button>
                </div>
                
                <div className="space-y-3 border border-gray-200 bg-white rounded-md p-3 max-h-64 overflow-y-auto">
                  {globalShifts.length === 0 && <p className="text-sm text-gray-500">No global shifts created yet.</p>}
                  
                  <div className="space-y-2 py-2">
                    {globalShifts.map((shift: any) => {
                      const assignment = (formData.assignedShifts || []).find(s => s.cafeteriaId === 'global' && s.shiftId === shift.id);
                      const isShiftChecked = !!assignment;
                      
                      return (
                        <div key={shift.id} className="p-2 border rounded-md bg-white space-y-2">
                          <div className="flex items-center space-x-2 text-sm font-medium text-gray-700">
                            <Checkbox 
                              id={`global-shift-${shift.id}`} 
                              checked={isShiftChecked}
                              onCheckedChange={(c) => toggleShift('global', shift.id, !!c)}
                            />
                            <Label htmlFor={`global-shift-${shift.id}`} className="cursor-pointer">
                              {shift.name} ({shift.startTime}-{shift.endTime})
                            </Label>
                          </div>
                          
                          {isShiftChecked && assignment && (
                            <div className="ml-6 pl-4 border-l-2 border-indigo-100 space-y-3 pt-1 pb-1">
                              <div className="space-y-1.5">
                                <Label className="text-xs text-gray-500">Work Days</Label>
                                <div className="flex flex-wrap gap-1.5">
                                  {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(day => (
                                    <Badge 
                                      key={day}
                                      variant={assignment.workDays?.includes(day) ? "default" : "outline"}
                                      className={`cursor-pointer text-[10px] ${assignment.workDays?.includes(day) ? 'bg-indigo-600' : 'text-gray-400'}`}
                                      onClick={() => {
                                        const currentDays = assignment.workDays || [];
                                        const newDays = currentDays.includes(day) 
                                          ? currentDays.filter(d => d !== day)
                                          : [...currentDays, day];
                                        updateShiftDetails('global', shift.id, { workDays: newDays });
                                      }}
                                    >
                                      {day}
                                    </Badge>
                                  ))}
                                </div>
                              </div>
                              
                              <div className="space-y-1.5">
                                <Label className="text-xs text-gray-500">Work Structure</Label>
                                <select 
                                  className="w-full text-xs border rounded p-1.5 bg-gray-50 text-gray-700 outline-none"
                                  value={assignment.workType || "On-site"}
                                  onChange={(e) => updateShiftDetails('global', shift.id, { workType: e.target.value as any })}
                                >
                                  <option value="On-site">On-site</option>
                                  <option value="Hybrid">Hybrid</option>
                                  <option value="Remote">Remote</option>
                                </select>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>

              <div>
                <Label className="text-blue-700 font-semibold text-base mb-2 block">Assigned Breaks</Label>
                <p className="text-xs text-gray-500 mb-3">Assign standard daily breaks for this employee.</p>
                <div className="space-y-2 border border-gray-200 bg-white rounded-md p-3">
                  {[
                    { name: 'Lunch Break', durationMinutes: 60 },
                    { name: 'Tea Break', durationMinutes: 15 },
                    { name: 'Short Break', durationMinutes: 10 }
                  ].map((presetBreak) => {
                    const isChecked = formData.assignedBreaks?.some(b => b.name === presetBreak.name);
                    return (
                      <div key={presetBreak.name} className="flex items-center space-x-2 p-1">
                        <Checkbox 
                          id={`break-${presetBreak.name}`}
                          checked={isChecked}
                          onCheckedChange={(c) => {
                            setFormData(prev => {
                              const currentBreaks = prev.assignedBreaks || [];
                              if (c) {
                                return { ...prev, assignedBreaks: [...currentBreaks, presetBreak] };
                              } else {
                                return { ...prev, assignedBreaks: currentBreaks.filter(b => b.name !== presetBreak.name) };
                              }
                            });
                          }}
                        />
                        <Label htmlFor={`break-${presetBreak.name}`} className="cursor-pointer text-sm font-medium">
                          {presetBreak.name} <span className="text-gray-500 font-normal">({presetBreak.durationMinutes} mins)</span>
                        </Label>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
            )}

            {formData.userType === 'vendor_staff' && (
              <div className="col-span-2 space-y-4 mt-4 border rounded-lg p-4 bg-orange-50/30 border-orange-100">
                <div>
                  
                <div className="mb-4 p-4 bg-white border border-orange-200 rounded-md flex items-center justify-between">
                  <div>
                    <Label className="text-orange-900 font-medium">Can Approve Client Requests</Label>
                    <p className="text-xs text-gray-500">Allow this vendor staff to approve or reject Meal Plan and Menu changes requested by Companies.</p>
                  </div>
                  <Switch 
                    checked={!!formData.canApproveRequests}
                    onCheckedChange={(checked) => setFormData({ ...formData, canApproveRequests: checked })}
                  />
                </div>

                <div className="mb-4 p-4 bg-white border border-orange-200 rounded-md flex items-center justify-between">
                  <div>
                    <Label className="text-orange-900 font-medium">Can Approve Structure Updates</Label>
                    <p className="text-xs text-gray-500">Allow this vendor staff to approve or reject Meal Plan Structure changes requested by Companies.</p>
                  </div>
                  <Switch 
                    checked={!!formData.canApproveStructureRequests}
                    onCheckedChange={(checked) => setFormData({ ...formData, canApproveStructureRequests: checked })}
                  />
                </div>

                <div className="mb-6 p-4 bg-white border border-orange-200 rounded-md flex items-center justify-between">
                  <div>
                    <Label className="text-orange-900 font-medium">Can Request Menu Changes</Label>
                    <p className="text-xs text-gray-500">Allow this vendor staff to propose changes to live Company menus and submit them as Approval Requests.</p>
                  </div>
                  <Switch 
                    checked={!!formData.canRequestChanges}
                    onCheckedChange={(checked) => setFormData({ ...formData, canRequestChanges: checked })}
                  />
                </div>

                <div className="mb-6 p-4 bg-white border border-orange-200 rounded-md flex items-center justify-between">
                  <div>
                    <Label className="text-orange-900 font-medium">Can Request Meal Plan Assignment</Label>
                    <p className="text-xs text-gray-500">Allow this vendor staff to propose changes to the Meal Plan Assignments.</p>
                  </div>
                  <Switch 
                    checked={!!formData.canRequestMealPlanAssignment}
                    onCheckedChange={(checked) => setFormData({ ...formData, canRequestMealPlanAssignment: checked })}
                  />
                </div>

                <div className="mb-6 p-4 bg-white border border-orange-200 rounded-md flex items-center justify-between">
                  <div>
                    <Label className="text-orange-900 font-medium">Can Request Structure Updates</Label>
                    <p className="text-xs text-gray-500">Allow this vendor staff to propose changes to the Meal Plan Structure.</p>
                  </div>
                  <Switch 
                    checked={!!formData.canRequestStructureUpdates}
                    onCheckedChange={(checked) => setFormData({ ...formData, canRequestStructureUpdates: checked })}
                  />
                </div>

                <div className="mb-6 p-4 bg-white border border-orange-200 rounded-md flex items-center justify-between">
                  <div>
                    <Label className="text-orange-900 font-medium">Can Cut Structure Items</Label>
                    <p className="text-xs text-gray-500">Allow this vendor staff to request deletion/cut of existing structure items in request mode.</p>
                  </div>
                  <Switch 
                    checked={!!formData.canCutStructureItems}
                    onCheckedChange={(checked) => setFormData({ ...formData, canCutStructureItems: checked })}
                  />
                </div>

                <div className="mb-6 p-4 bg-white border border-blue-200 rounded-md flex items-center justify-between">
                  <div>
                    <Label className="text-blue-900 font-medium">Allow HO Attendance</Label>
                    <p className="text-xs text-gray-500">Allow this vendor staff to check in and out from the Vendor Head Office location.</p>
                  </div>
                  <Switch 
                    checked={!!formData.allowHoAttendance}
                    onCheckedChange={(checked) => setFormData({ ...formData, allowHoAttendance: checked })}
                  />
                </div>

                  <Label className="text-orange-700 font-semibold text-base block mb-1">Compliance Documents</Label>
                  <p className="text-xs text-gray-500 mb-4">Track Police Verification and Medical Certificates. Expiry warnings will show on the Company dashboard.</p>
                  
                  <div className="space-y-4">
                    {(formData.complianceDocuments || []).map((doc, idx) => (
                      <div key={idx} className="p-3 border bg-white rounded-md space-y-3 relative">
                        <Button 
                          variant="ghost" 
                          size="icon" 
                          className="h-6 w-6 absolute top-2 right-2 text-red-500 hover:bg-red-50"
                          onClick={() => {
                            const newDocs = [...(formData.complianceDocuments || [])];
                            newDocs.splice(idx, 1);
                            setFormData({ ...formData, complianceDocuments: newDocs });
                          }}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                        
                        <div className="grid grid-cols-2 gap-4 pr-6">
                          <div className="space-y-1.5">
                            <Label className="text-xs">Document Type</Label>
                            <select 
                              className="w-full text-sm border rounded p-2 bg-gray-50 outline-none"
                              value={doc.type}
                              onChange={(e) => {
                                const newDocs = [...(formData.complianceDocuments || [])];
                                newDocs[idx].type = e.target.value as any;
                                setFormData({ ...formData, complianceDocuments: newDocs });
                              }}
                            >
                              <option value="Police Verification">Police Verification</option>
                              <option value="Medical Certificate">Medical Certificate</option>
                              <option value="Other">Other</option>
                            </select>
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs">Status</Label>
                            <select 
                              className="w-full text-sm border rounded p-2 bg-gray-50 outline-none"
                              value={doc.status}
                              onChange={(e) => {
                                const newDocs = [...(formData.complianceDocuments || [])];
                                newDocs[idx].status = e.target.value as any;
                                setFormData({ ...formData, complianceDocuments: newDocs });
                              }}
                            >
                              <option value="valid">Valid</option>
                              <option value="pending">Pending Verification</option>
                              <option value="expired">Expired</option>
                            </select>
                          </div>
                          
                          <div className="space-y-1.5">
                            <Label className="text-xs">Issue Date</Label>
                            <Input 
                              type="date"
                              className="text-sm"
                              value={doc.issueDate ? new Date(doc.issueDate.seconds ? doc.issueDate.toDate() : doc.issueDate).toISOString().split('T')[0] : ''}
                              onChange={(e) => {
                                const newDocs = [...(formData.complianceDocuments || [])];
                                newDocs[idx].issueDate = new Date(e.target.value);
                                setFormData({ ...formData, complianceDocuments: newDocs });
                              }}
                            />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs">Expiry Date</Label>
                            <Input 
                              type="date"
                              className="text-sm"
                              value={doc.expiryDate ? new Date(doc.expiryDate.seconds ? doc.expiryDate.toDate() : doc.expiryDate).toISOString().split('T')[0] : ''}
                              onChange={(e) => {
                                const newDocs = [...(formData.complianceDocuments || [])];
                                newDocs[idx].expiryDate = new Date(e.target.value);
                                setFormData({ ...formData, complianceDocuments: newDocs });
                              }}
                            />
                          </div>
                          
                          <div className="col-span-2 space-y-1.5">
                            <Label className="text-xs">Document URL (Mock Upload)</Label>
                            <Input 
                              placeholder="https://..."
                              className="text-sm"
                              value={doc.url}
                              onChange={(e) => {
                                const newDocs = [...(formData.complianceDocuments || [])];
                                newDocs[idx].url = e.target.value;
                                setFormData({ ...formData, complianceDocuments: newDocs });
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  
                  <Button 
                    type="button" 
                    variant="outline" 
                    size="sm" 
                    className="mt-3 text-xs border-orange-200 text-orange-700 hover:bg-orange-50"
                    onClick={() => {
                      setFormData({
                        ...formData,
                        complianceDocuments: [
                          ...(formData.complianceDocuments || []),
                          { type: 'Police Verification', url: '', status: 'pending' }
                        ]
                      })
                    }}
                  >
                    + Add Document
                  </Button>
                </div>
              </div>
            )}

            {/* --- SECTION 4: FEEDBACK TICKETS & QR CODES GOVERNANCE --- */}
            <div className="col-span-1 md:col-span-2 border-b pb-2 mt-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-lg font-semibold text-gray-800 flex items-center gap-2">
                    <TicketIcon className="h-5 w-5 text-indigo-600" /> Feedback Tickets & QR Governance
                  </h3>
                  <p className="text-xs text-gray-500">Configure access to dining & facility feedback tickets, QR codes, and photo resolution requirements.</p>
                </div>
                {(formData.companyIds?.length > 0 || formData.cafeteriaIds?.length > 0) && (
                  <Button 
                    type="button" 
                    variant="outline" 
                    size="sm" 
                    onClick={() => {
                      setSelectedUserForQr({
                        id: editingId || 'temp',
                        name: formData.name || 'User',
                        companyIds: formData.companyIds,
                        cafeteriaIds: formData.cafeteriaIds,
                        buildingIds: formData.buildingIds
                      } as any);
                      setIsQrModalOpen(true);
                    }}
                    className="text-xs border-indigo-200 text-indigo-700 hover:bg-indigo-50 shrink-0"
                  >
                    <QrCode className="h-3.5 w-3.5 mr-1 text-indigo-600" /> View Facility QR Codes
                  </Button>
                )}
              </div>
            </div>

            <div className="col-span-1 md:col-span-2 space-y-3 bg-indigo-50/40 p-4 rounded-xl border border-indigo-100">
              <div className="p-3 bg-white border border-indigo-100 rounded-lg flex items-center justify-between shadow-sm">
                <div className="pr-4">
                  <Label className="text-indigo-950 font-semibold text-sm">Can View Feedback Tickets & QR Links</Label>
                  <p className="text-xs text-gray-500 mt-0.5">Allows this user to access the Tickets & QR Links tab in CatterCom mobile app and Admin panel to monitor diner feedback.</p>
                </div>
                <Switch 
                  checked={!!formData.canViewTickets}
                  onCheckedChange={(checked) => setFormData(prev => ({ ...prev, canViewTickets: checked }))}
                />
              </div>

              <div className="p-3 bg-white border border-indigo-100 rounded-lg flex items-center justify-between shadow-sm">
                <div className="pr-4">
                  <Label className="text-indigo-950 font-semibold text-sm">Can Resolve Feedback Tickets</Label>
                  <p className="text-xs text-gray-500 mt-0.5">Grants authority to change ticket status to 'In Progress', 'Resolved', or 'Closed'.</p>
                </div>
                <Switch 
                  checked={!!formData.canResolveTickets}
                  onCheckedChange={(checked) => setFormData(prev => ({ ...prev, canResolveTickets: checked }))}
                />
              </div>

              <div className="p-3 bg-white border border-amber-200 rounded-lg flex items-center justify-between shadow-sm bg-amber-50/20">
                <div className="pr-4">
                  <div className="flex items-center gap-2">
                    <Label className="text-amber-950 font-semibold text-sm">Require Photo Proof for Resolution</Label>
                    <Badge className="bg-amber-100 text-amber-800 text-[10px] font-semibold border-amber-200">Mandatory Proof</Badge>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">When enabled, the user MUST capture or attach before/after photo proof in CatterCom before a ticket can be marked as Resolved.</p>
                </div>
                <Switch 
                  checked={!!formData.requirePhotoForTicketResolution}
                  onCheckedChange={(checked) => setFormData(prev => ({ ...prev, requirePhotoForTicketResolution: checked }))}
                />
              </div>

              <div className="p-3 bg-white border border-indigo-100 rounded-lg flex items-center justify-between shadow-sm">
                <div className="pr-4">
                  <Label className="text-indigo-950 font-semibold text-sm">Can Manage & Generate QR Codes</Label>
                  <p className="text-xs text-gray-500 mt-0.5">Allows user to generate new QR feedback cards, customize questions/headers, and download printable QR signs.</p>
                </div>
                <Switch 
                  checked={!!formData.canManageQRLinks}
                  onCheckedChange={(checked) => setFormData(prev => ({ ...prev, canManageQRLinks: checked }))}
                />
              </div>
            </div>

            {/* Department Assignment & Automated Feedback Email Routing */}
            <div className="col-span-1 md:col-span-2 space-y-4 bg-purple-50/50 p-4 rounded-xl border border-purple-200 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-purple-100">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-purple-100 text-purple-700 flex items-center justify-center font-bold text-sm shrink-0">
                    🏷️
                  </div>
                  <div>
                    <Label className="text-purple-950 font-bold text-sm">Department Assignment (Feedback Categories)</Label>
                    <p className="text-xs text-purple-700/70">Users only receive feedback tickets & notifications for their assigned departments.</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setFormData(prev => ({ ...prev, departments: [...allDepartments] }))}
                    className="h-7 text-[11px] bg-white border-purple-200 text-purple-700 hover:bg-purple-100 font-semibold"
                  >
                    Select All
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setFormData(prev => ({ ...prev, departments: [] }))}
                    className="h-7 text-[11px] bg-white border-purple-200 text-purple-700 hover:bg-purple-100 font-semibold"
                  >
                    Clear All
                  </Button>
                </div>
              </div>

              {/* Department Checkbox Grid */}
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-purple-900">Select Applicable Departments:</Label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-white p-3 rounded-lg border border-purple-100 max-h-48 overflow-y-auto">
                  {allDepartments.map(dept => {
                    const isChecked = (formData.departments || []).includes(dept)
                    return (
                      <label
                        key={dept}
                        className={`flex items-center space-x-2 p-2 rounded-md border text-xs font-semibold cursor-pointer transition-all ${
                          isChecked
                            ? "bg-purple-50 border-purple-300 text-purple-900 shadow-xs"
                            : "bg-slate-50/50 border-slate-200 text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        <Checkbox
                          checked={isChecked}
                          onCheckedChange={checked => {
                            setFormData(prev => {
                              const curr = prev.departments || []
                              if (checked) {
                                return { ...prev, departments: [...curr, dept] }
                              } else {
                                return { ...prev, departments: curr.filter(d => d !== dept) }
                              }
                            })
                          }}
                        />
                        <span className="truncate">{dept}</span>
                      </label>
                    )
                  })}
                </div>
              </div>

              {/* Email Notification Switch */}
              <div className="p-3.5 bg-white border border-purple-200 rounded-lg flex items-center justify-between shadow-sm">
                <div className="pr-4">
                  <div className="flex items-center gap-2">
                    <Label className="text-purple-950 font-bold text-sm">Receive Email Alerts for Assigned Departments</Label>
                    <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px] font-bold">SMTP Gateway</Badge>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">
                    When diners submit feedback for this user's assigned departments, immediately shoot an automated email to <strong>{formData.email || "this user's email"}</strong>.
                  </p>
                </div>
                <Switch
                  checked={!!formData.receiveFeedbackEmails}
                  onCheckedChange={checked => setFormData(prev => ({ ...prev, receiveFeedbackEmails: checked }))}
                />
              </div>
            </div>

            {/* Specialized Compliance Models Permission Section */}
            <div className="col-span-1 md:col-span-2 space-y-3 bg-emerald-50/40 p-4 rounded-xl border border-emerald-100">
              <div className="flex items-center gap-2 mb-1">
                <Sparkles className="h-4 w-4 text-emerald-600" />
                <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-900">Operational Compliance Modules Permissions</h4>
              </div>

              {/* Vendor HO SOPs */}
              <div className="p-3 bg-white border border-emerald-100 rounded-lg flex items-center justify-between shadow-sm">
                <div className="pr-4">
                  <div className="flex items-center gap-2">
                    <Label className="text-emerald-950 font-semibold text-sm">Vendor HO SOPs & Audit Formats</Label>
                    <Badge className="bg-sky-50 text-sky-700 border-sky-200 text-[10px]">10 Formats</Badge>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">Allows this user to access, view, and audit the 10 Standard Vendor SOP compliance formats in CatterCom app and Admin panel.</p>
                </div>
                <Switch 
                  checked={!!formData.canAccessVendorSOP}
                  onCheckedChange={(checked) => setFormData(prev => ({ ...prev, canAccessVendorSOP: checked }))}
                />
              </div>

              {/* Temperature Monitoring */}
              <div className="p-3 bg-white border border-emerald-100 rounded-lg flex items-center justify-between shadow-sm">
                <div className="pr-4">
                  <div className="flex items-center gap-2">
                    <Label className="text-emerald-950 font-semibold text-sm">Temperature Monitoring (FSSAI)</Label>
                    <Badge className="bg-rose-50 text-rose-700 border-rose-200 text-[10px]">Probe Temp</Badge>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">Allows this user to view temperature records, probe logs, and perform kitchen readiness/dispatch audits in CatterCom app and Admin panel.</p>
                </div>
                <Switch 
                  checked={!!formData.canAccessTemperature}
                  onCheckedChange={(checked) => setFormData(prev => ({ ...prev, canAccessTemperature: checked }))}
                />
              </div>

              {/* FIFO / FEFO Stock Rotation */}
              <div className="p-3 bg-white border border-emerald-100 rounded-lg flex items-center justify-between shadow-sm">
                <div className="pr-4">
                  <div className="flex items-center gap-2">
                    <Label className="text-emerald-950 font-semibold text-sm">FIFO / FEFO Stock & Expiry Audit</Label>
                    <Badge className="bg-amber-50 text-amber-700 border-amber-200 text-[10px]">Stock Rotation</Badge>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">Allows this user to access pantry FIFO dry stock, dairy/perishable FEFO batch auditing, and expiry tracking in CatterCom app and Admin panel.</p>
                </div>
                <Switch 
                  checked={!!formData.canAccessFefo}
                  onCheckedChange={(checked) => setFormData(prev => ({ ...prev, canAccessFefo: checked }))}
                />
              </div>

              {/* Temporary Site Location Access */}
              <div className="p-3 bg-white border border-emerald-100 rounded-lg flex items-center justify-between shadow-sm">
                <div className="pr-4">
                  <div className="flex items-center gap-2">
                    <Label className="text-emerald-950 font-semibold text-sm">Allow Set Site Location (Temporary / Supervisor)</Label>
                    <Badge className="bg-amber-50 text-amber-700 border-amber-200 text-[10px]">📍 Attendance GPS</Badge>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">Allows this user (including supervisors) to configure and update the site/cafeteria GPS geofence location directly from the CatterCom mobile attendance screen.</p>
                </div>
                <Switch 
                  checked={!!formData.canSetSiteLocation}
                  onCheckedChange={(checked) => setFormData(prev => ({ ...prev, canSetSiteLocation: checked }))}
                />
              </div>
            </div>

          </div>
          
          <DialogFooter className="mt-4 pt-4 border-t">
            <Button variant="outline" onClick={() => setIsModalOpen(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={isSaving}>
              {isSaving ? "Saving..." : "Save User"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── USER ASSIGNED FACILITY QR CODES MODAL ───────────────────────── */}
      <Dialog open={isQrModalOpen} onOpenChange={setIsQrModalOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <QrCode className="h-5 w-5 text-indigo-600" />
              Assigned Facility QR Codes {selectedUserForQr ? `– ${selectedUserForQr.name}` : ""}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {userMatchingQrLinks.length === 0 ? (
              <div className="text-center py-10 border-2 border-dashed rounded-xl bg-gray-50">
                <QrCode className="h-12 w-12 text-gray-300 mx-auto mb-2" />
                <p className="text-sm font-medium text-gray-600">No generated QR links found for this user's assigned facilities.</p>
                <p className="text-xs text-gray-400 mt-1 max-w-sm mx-auto">
                  You can generate dining feedback QR links in the QR Links management module.
                </p>
                <Button 
                  className="mt-4 text-xs bg-indigo-600 hover:bg-indigo-700" 
                  size="sm"
                  onClick={() => window.open("/admin/qr-links", "_blank")}
                >
                  <ExternalLink className="h-3.5 w-3.5 mr-1" /> Open QR Links Manager
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {userMatchingQrLinks.map((link) => {
                  const origin = typeof window !== 'undefined' ? window.location.origin : '';
                  const reportUrl = `${origin}/report/${link.id}`;

                  return (
                    <div key={link.id} className="border border-slate-200 rounded-xl p-4 bg-white shadow-sm flex flex-col justify-between">
                      <div>
                        <div className="flex items-start justify-between">
                          <div>
                            <h4 className="font-bold text-sm text-slate-800">{link.cafeName || "Dining Area"}</h4>
                            <p className="text-xs text-slate-500">{link.companyName} • {link.buildingName}</p>
                          </div>
                          <Badge variant="outline" className="text-[10px] bg-indigo-50 text-indigo-700 border-indigo-200">Active</Badge>
                        </div>

                        <div className="flex justify-center py-4 bg-slate-50/50 rounded-lg my-3 border border-slate-100">
                          <QRCodeSVG
                            id={`user-qr-${link.id}`}
                            value={reportUrl}
                            size={140}
                            level="H"
                            includeMargin={true}
                          />
                        </div>
                      </div>

                      <div className="space-y-2 pt-2 border-t border-slate-100">
                        <div className="flex items-center gap-1.5">
                          <Input 
                            readOnly 
                            value={reportUrl} 
                            className="text-[11px] font-mono bg-slate-50 h-7 text-slate-500" 
                          />
                          <Button 
                            size="icon" 
                            variant="outline" 
                            className="h-7 w-7 shrink-0 text-slate-600 hover:text-indigo-600"
                            onClick={() => {
                              navigator.clipboard.writeText(reportUrl);
                              toast({ title: "Copied!", description: "Feedback URL copied to clipboard." });
                            }}
                            title="Copy link"
                          >
                            <LinkIcon className="h-3 w-3" />
                          </Button>
                        </div>

                        <Button 
                          className="w-full text-xs h-8 gap-1.5 bg-indigo-600 hover:bg-indigo-700" 
                          onClick={() => downloadUserQR(link)}
                        >
                          <Download className="h-3.5 w-3.5" /> Download Printable QR
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <DialogFooter className="border-t pt-3">
            <Button variant="outline" onClick={() => setIsQrModalOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={isComplianceModalOpen} onOpenChange={setIsComplianceModalOpen}>
        <DialogContent className="max-w-5xl max-h-[95vh] overflow-y-auto p-0 border-0 bg-transparent shadow-none">
          <div className="bg-white rounded-xl shadow-2xl overflow-hidden relative">
            <ComplianceBuilder 
              templateId={complianceModalTemplateId}
              initialCompanyId={complianceModalCompanyId}
              initialBuildingId={complianceModalBuildingId}
              initialCafetariaId={complianceModalCafeId}
              onSaved={() => {
                fetchInitialData() // refresh to get new compliance
                setIsComplianceModalOpen(false)
              }}
              onCancel={() => setIsComplianceModalOpen(false)}
            />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}