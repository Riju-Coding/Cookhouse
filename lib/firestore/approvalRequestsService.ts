import { Timestamp } from "firebase/firestore"
import { phase3AddDoc, phase3GetDoc, phase3GetDocs, phase3UpdateDoc } from "@/lib/legacy-phase3-client"
import { CellChange } from "@/lib/types"

export type ApprovalTargetType = 
  | "MEAL_PLAN_STRUCTURE" 
  | "STRUCTURAL_ASSIGNMENT" 
  | "MENU_UPDATION"

export type ApprovalStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED"

export interface ApprovalRequest {
  id?: string;
  targetType: ApprovalTargetType;
  targetId: string; // ID of the specific entity being modified
  
  // Routing & Ownership
  companyId: string;
  buildingId?: string; 
  vendorId?: string; 
  
  // Request Metadata
  requestedByUserId: string;
  requestedByUserName: string;
  requestedAt: any; // Firestore Timestamp
  
  // Workflow Status
  status: ApprovalStatus;
  vendorRemarks?: string;
  resolvedByUserId?: string;
  resolvedAt?: any; // Firestore Timestamp

  // -------------------------------------------------------------------
  // POLYMORPHIC PAYLOADS: Only ONE of these will be populated per request
  // -------------------------------------------------------------------
  
  mealPlanStructurePayload?: {
    originalAssignmentId: string | null; 
    proposedWeekStructure: any; 
  };

  structuralAssignmentPayload?: {
    originalAssignmentId: string | null;
    proposedWeekStructure: any; 
  };

  menuUpdationPayload?: {
    menuId: string;
    menuStartDate: string;
    menuEndDate: string;
    changedCells: CellChange[];
  };
}

export const approvalRequestsService = {
  /**
   * Submit a new approval request
   */
  add: async (data: Omit<ApprovalRequest, 'id' | 'requestedAt' | 'status'>) => {
    const id = await phase3AddDoc('approval_requests', {
      ...data,
      status: 'PENDING' as ApprovalStatus,
      requestedAt: new Date().toISOString(),
    })
    return { id } as any
  },

  /**
   * Update the status of a request (Approve/Reject)
   */
  updateStatus: async (id: string, status: ApprovalStatus, resolvedByUserId: string, vendorRemarks?: string) => {
    const req = await phase3GetDoc<ApprovalRequest>('approval_requests', id)
    if (!req) throw new Error("Request not found")

    if (status === 'APPROVED') {
      if (req.targetType === 'MEAL_PLAN_STRUCTURE' && req.mealPlanStructurePayload) {
        const { originalAssignmentId, proposedWeekStructure } = req.mealPlanStructurePayload
        if (originalAssignmentId) {
          await phase3UpdateDoc("mealPlanStructureAssignments", originalAssignmentId, {
            weekStructure: proposedWeekStructure,
          })
        } else {
          const [compSnap, buildSnap] = await Promise.all([
            phase3GetDoc<any>("companies", req.companyId),
            req.buildingId ? phase3GetDoc<any>("buildings", req.buildingId) : Promise.resolve(null),
          ])
          await phase3AddDoc("mealPlanStructureAssignments", {
            companyId: req.companyId,
            buildingId: req.buildingId,
            companyName: compSnap?.name || '',
            buildingName: buildSnap?.name || '',
            weekStructure: proposedWeekStructure,
            status: "active",
          })
        }
      } else if (req.targetType === 'STRUCTURAL_ASSIGNMENT' && req.structuralAssignmentPayload) {
        const { originalAssignmentId, proposedWeekStructure } = req.structuralAssignmentPayload
        if (originalAssignmentId) {
          await phase3UpdateDoc("structureAssignments", originalAssignmentId, {
            weekStructure: proposedWeekStructure,
          })
        } else {
          const [compSnap, buildSnap] = await Promise.all([
            phase3GetDoc<any>("companies", req.companyId),
            req.buildingId ? phase3GetDoc<any>("buildings", req.buildingId) : Promise.resolve(null),
          ])
          await phase3AddDoc("structureAssignments", {
            companyId: req.companyId,
            buildingId: req.buildingId,
            companyName: compSnap?.name || '',
            buildingName: buildSnap?.name || '',
            weekStructure: proposedWeekStructure,
            status: "active",
          })
        }
      }
    }

    const payload: any = {
      status,
      resolvedByUserId,
      resolvedAt: new Date().toISOString(),
    }
    if (vendorRemarks) {
      payload.vendorRemarks = vendorRemarks
    }
    return phase3UpdateDoc('approval_requests', id, payload)
  },

  /**
   * Fetch a single request by ID
   */
  getById: async (id: string): Promise<ApprovalRequest | null> => {
    return phase3GetDoc<ApprovalRequest>('approval_requests', id)
  },

  /**
   * Fetch all pending requests for a specific vendor (optionally filtered by companyIds they are assigned to)
   */
  getPendingForVendor: async (vendorId: string, assignedCompanyIds?: string[]): Promise<ApprovalRequest[]> => {
    let results: ApprovalRequest[] = [];
    if (assignedCompanyIds && assignedCompanyIds.length > 0) {
      results = await phase3GetDocs<ApprovalRequest>('approval_requests', [
        { field: "companyId", operator: "in", value: assignedCompanyIds },
        { field: "status", operator: "==", value: "PENDING" },
      ]);
    } else {
      results = await phase3GetDocs<ApprovalRequest>('approval_requests', [
        { field: "vendorId", operator: "==", value: vendorId },
        { field: "status", operator: "==", value: "PENDING" },
      ]);
    }

    results.sort((a, b) => {
      const timeA = a.requestedAt?.toMillis ? a.requestedAt.toMillis() : (a.requestedAt ? new Date(a.requestedAt).getTime() : 0);
      const timeB = b.requestedAt?.toMillis ? b.requestedAt.toMillis() : (b.requestedAt ? new Date(b.requestedAt).getTime() : 0);
      return timeB - timeA;
    });

    return results
  },

  getAllPending: async (): Promise<ApprovalRequest[]> => {
    const results = await phase3GetDocs<ApprovalRequest>(
      'approval_requests',
      [{ field: "status", operator: "==", value: "PENDING" }]
    );
    return results.sort((a, b) => {
      const timeA = a.requestedAt?.toMillis ? a.requestedAt.toMillis() : (a.requestedAt ? new Date(a.requestedAt).getTime() : 0);
      const timeB = b.requestedAt?.toMillis ? b.requestedAt.toMillis() : (b.requestedAt ? new Date(b.requestedAt).getTime() : 0);
      return timeB - timeA;
    });
  },

  /**
   * Fetch all pending requests made by a specific company
   */
  getPendingForCompany: async (companyId: string, targetType?: ApprovalTargetType): Promise<ApprovalRequest[]> => {
    let results = await phase3GetDocs<ApprovalRequest>('approval_requests', [
      { field: "companyId", operator: "==", value: companyId },
      { field: "status", operator: "==", value: "PENDING" },
    ])

    if (targetType) {
      results = results.filter(req => req.targetType === targetType)
    }

    return results.sort((a, b) => {
      const timeA = a.requestedAt?.toMillis ? a.requestedAt.toMillis() : (a.requestedAt ? new Date(a.requestedAt).getTime() : 0);
      const timeB = b.requestedAt?.toMillis ? b.requestedAt.toMillis() : (b.requestedAt ? new Date(b.requestedAt).getTime() : 0);
      return timeB - timeA;
    })
  },
  
  /**
   * Check if a specific entity has pending changes
   */
  hasPendingChanges: async (targetId: string, targetType: ApprovalTargetType): Promise<boolean> => {
    const results = await phase3GetDocs<ApprovalRequest>('approval_requests', [
      { field: "targetId", operator: "==", value: targetId },
      { field: "targetType", operator: "==", value: targetType },
      { field: "status", operator: "==", value: "PENDING" },
    ])
    return results.length > 0
  }
}
