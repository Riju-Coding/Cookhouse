/**
 * Who may see (and email) whom in the Mail Center. Enforced on the server for every list,
 * preview and send; the screen only shows what this allows.
 *
 * - INhouseFM (platform) staff: everyone.
 * - Anyone: the people in their own organisation.
 * - Vendor staff: people at the client companies their vendor is assigned to. Staff who
 *   handle only some companies (their profile lists them) see only those companies.
 * - Client company staff: the vendor staff assigned to their company (vendor-wide staff,
 *   or staff whose company list includes it).
 * - Vendors and clients never see INhouseFM staff or other vendors' or clients' people.
 */
import type { OrgType } from "@/src/core/db/types";

export interface DirectoryMembership {
  orgId: string;
  orgName: string;
  orgType: OrgType;
  roles: string[];
  roleNames: string[];
  /** Client organisations this person handles (vendor staff); empty = all of their vendor's. */
  companyOrgIds: string[];
}

export interface DirectoryPerson {
  userId: string;
  email: string;
  name: string;
  status: string;
  lastLoginAt: string | null;
  memberships: DirectoryMembership[];
  /** Holds devops.release:test (can sign off testing rounds). */
  isTester: boolean;
}

export interface MailViewer {
  userId: string;
  orgId: string;
  orgType: OrgType;
  /** Client organisations the viewer handles (vendor staff); empty = all of their vendor's. */
  companyOrgIds: string[];
}

/** vendor org id → client org ids it is assigned to. */
export type VendorClientLinks = Map<string, Set<string>>;

export function isLinked(links: VendorClientLinks, vendorOrgId: string, clientOrgId: string): boolean {
  return links.get(vendorOrgId)?.has(clientOrgId) ?? false;
}

export function canSeeMembership(viewer: MailViewer, m: DirectoryMembership, links: VendorClientLinks): boolean {
  if (viewer.orgType === "PLATFORM_OPERATOR") return true;
  if (m.orgId === viewer.orgId) return true;
  if (viewer.orgType === "VENDOR" && m.orgType === "CLIENT") {
    return (
      isLinked(links, viewer.orgId, m.orgId) &&
      (viewer.companyOrgIds.length === 0 || viewer.companyOrgIds.includes(m.orgId))
    );
  }
  if (viewer.orgType === "CLIENT" && m.orgType === "VENDOR") {
    return isLinked(links, m.orgId, viewer.orgId) && (m.companyOrgIds.length === 0 || m.companyOrgIds.includes(viewer.orgId));
  }
  return false;
}

/** The people the viewer may see, each with only the memberships the viewer may see. */
export function visiblePeople(viewer: MailViewer, people: DirectoryPerson[], links: VendorClientLinks): DirectoryPerson[] {
  const out: DirectoryPerson[] = [];
  for (const p of people) {
    const memberships = p.memberships.filter((m) => canSeeMembership(viewer, m, links));
    if (memberships.length) out.push({ ...p, memberships });
  }
  return out;
}
