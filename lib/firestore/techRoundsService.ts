import { TechRound } from "@/lib/types"
import {
  phase5AddDoc,
  phase5DeleteDoc,
  phase5GetDoc,
  phase5GetDocs,
  phase5UpdateDoc,
} from "@/lib/legacy-phase5-client"

const COLLECTION_NAME = "techRounds"

export const techRoundsService = {
  getAll: async (): Promise<TechRound[]> => {
    return phase5GetDocs<TechRound>(COLLECTION_NAME, undefined, { field: "createdAt", dir: "desc" })
  },

  getById: async (id: string): Promise<TechRound | null> => {
    try {
      return await phase5GetDoc<TechRound>(COLLECTION_NAME, id)
    } catch {
      return null
    }
  },

  create: async (data: Omit<TechRound, "id">): Promise<TechRound> => {
    const id = await phase5AddDoc(COLLECTION_NAME, {
      ...data,
      createdAt: (data as any).createdAt || new Date().toISOString(),
    })
    return { ...data, id }
  },

  update: async (id: string, data: Partial<TechRound>): Promise<void> => {
    await phase5UpdateDoc(COLLECTION_NAME, id, data as Record<string, any>)
  },

  delete: async (id: string): Promise<void> => {
    await phase5DeleteDoc(COLLECTION_NAME, id)
  },
}
