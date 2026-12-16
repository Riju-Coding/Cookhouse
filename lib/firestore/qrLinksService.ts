import { type Timestamp } from 'firebase/firestore'
import { phase3AddDoc, phase3DeleteDoc, phase3GetDoc, phase3GetDocs, phase3UpdateDoc } from '../legacy-phase3-client'

export interface QRLinkCustomization {
  headerText?: string;
  showHeader?: boolean;
  showCompanyName?: boolean;
  showBuildingName?: boolean;
  showTrackTicket?: boolean;
  issueCategories?: string[]; 
  allCategories?: string[];
  submitButtonText?: string;
  feedbackFormHeaderText?: string;
  feedbackFormSubHeaderText?: string;
  showReportingIssueAt?: boolean;
  reportingIssueAtText?: string;
  showFeedbackFormHeader?: boolean;
  showFeedbackFormSubHeader?: boolean;
  showPriority?: boolean;
  showRemarks?: boolean;
  isRemarksMandatory?: boolean;
  showPhotos?: boolean;
  isPhotosMandatory?: boolean;
  showIssueCategory?: boolean;
  issueCategoryLabel?: string;
  issueCategoryPlaceholder?: string;
}

export interface QRLink {
  id: string
  companyId: string
  companyName: string
  buildingId: string
  buildingName: string
  cafeId: string
  cafeName: string
  createdAt: Timestamp
  createdBy: string
  createdByName: string
  requireName?: boolean // true if shown
  isNameMandatory?: boolean // true if mandatory, false if optional
  requireEmail?: boolean // true if shown
  isEmailMandatory?: boolean // true if mandatory, false if optional
  requireEmployeeId?: boolean // true if shown
  isEmployeeIdMandatory?: boolean // true if mandatory, false if optional
  showRemarks?: boolean
  isRemarksMandatory?: boolean
  showPhotos?: boolean
  isPhotosMandatory?: boolean
  customization?: QRLinkCustomization
}

export const qrLinksService = {
  async create(data: Omit<QRLink, 'id' | 'createdAt'>): Promise<string> {
    return phase3AddDoc('qr_links', data)
  },

  async getAll(): Promise<QRLink[]> {
    return phase3GetDocs<QRLink>('qr_links', undefined, { field: 'createdAt', dir: 'desc' })
  },

  async getById(id: string): Promise<QRLink | null> {
    return phase3GetDoc<QRLink>('qr_links', id)
  },

  async update(id: string, data: Partial<QRLink>): Promise<void> {
    return phase3UpdateDoc('qr_links', id, data)
  },

  async delete(id: string): Promise<void> {
    return phase3DeleteDoc('qr_links', id)
  }
}
