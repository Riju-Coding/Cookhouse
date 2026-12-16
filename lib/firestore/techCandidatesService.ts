import { TechCandidate } from "@/lib/types"
import {
  phase5AddDoc,
  phase5DeleteDoc,
  phase5GetDoc,
  phase5GetDocs,
  phase5UpdateDoc,
} from "@/lib/legacy-phase5-client"

const COLLECTION_NAME = "techCandidates"

export const techCandidatesService = {
  getAll: async (): Promise<TechCandidate[]> => {
    return phase5GetDocs<TechCandidate>(COLLECTION_NAME, undefined, { field: "createdAt", dir: "desc" })
  },

  getByEmail: async (email: string): Promise<TechCandidate | null> => {
    const clean = email.trim().toLowerCase()
    try {
      const items = await phase5GetDocs<TechCandidate>(COLLECTION_NAME, [
        { field: "status", operator: "==", value: "pending" },
      ])
      return items.find((c) => String(c.email || "").trim().toLowerCase() === clean) ?? null
    } catch {
      if (typeof window !== "undefined") {
        const res = await fetch(`/api/v1/phase5/public/exam?email=${encodeURIComponent(clean)}`)
        if (res.ok) {
          const json = await res.json()
          return (json.candidate as TechCandidate) ?? null
        }
      }
      return null
    }
  },

  getById: async (id: string): Promise<TechCandidate | null> => {
    try {
      return await phase5GetDoc<TechCandidate>(COLLECTION_NAME, id)
    } catch {
      if (typeof window !== "undefined") {
        const res = await fetch(`/api/v1/phase5/public/exam?candidateId=${encodeURIComponent(id)}`)
        if (res.ok) {
          const json = await res.json()
          return (json.candidate as TechCandidate) ?? null
        }
      }
      return null
    }
  },

  create: async (data: Omit<TechCandidate, "id">): Promise<TechCandidate> => {
    const id = await phase5AddDoc(COLLECTION_NAME, {
      ...data,
      email: String(data.email || "").trim().toLowerCase(),
      createdAt: (data as any).createdAt || new Date().toISOString(),
    })
    return { ...data, id }
  },

  update: async (id: string, data: Partial<TechCandidate>): Promise<void> => {
    try {
      await phase5UpdateDoc(COLLECTION_NAME, id, data as Record<string, any>)
    } catch {
      if (typeof window !== "undefined") {
        const res = await fetch("/api/v1/phase5/public/exam", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ candidateId: id, ...data }),
        })
        if (!res.ok) throw new Error("Failed to update candidate exam")
      }
    }
  },

  delete: async (id: string): Promise<void> => {
    await phase5DeleteDoc(COLLECTION_NAME, id)
  },
}
