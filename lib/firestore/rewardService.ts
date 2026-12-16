import { collection, addDoc, Timestamp, doc, getDoc, setDoc, updateDoc, increment } from 'firebase/firestore'
import { db } from '../firebase'
import { bestEffortMirror, legacyIamFetch } from '@/lib/legacy-iam-client'
import { phase5GetDocs, toFirestoreTimestamp } from '@/lib/legacy-phase5-client'

export type BadgeType = 'Gold Star' | 'Fast Solver' | 'Client Favorite' | 'Team Player'

export interface RewardTransaction {
  id: string
  kamId: string
  kamName: string
  managerId: string
  managerName: string
  ticketId?: string
  points: number
  badgeType?: BadgeType
  message: string
  timestamp: Timestamp
}

export interface UserStats {
  kamId: string
  kamName: string
  totalPoints: number
  badges: Record<string, number>
}

const REWARDS_COLLECTION = 'rewards'
const USER_STATS_COLLECTION = 'user_reward_stats'

export const rewardService = {
  async grantReward(data: Omit<RewardTransaction, 'id' | 'timestamp'>): Promise<string> {
    const res = await legacyIamFetch<{ rewardId: string }>('/api/v1/phase5/legacy/rewards/grant', {
      method: 'POST',
      body: JSON.stringify(data),
    })

    await bestEffortMirror(async () => {
      const now = Timestamp.now()
      await addDoc(collection(db, REWARDS_COLLECTION), { ...data, timestamp: now })
      const statsRef = doc(db, USER_STATS_COLLECTION, data.kamId)
      const statsDoc = await getDoc(statsRef)
      if (statsDoc.exists()) {
        const updates: any = { totalPoints: increment(data.points) }
        if (data.badgeType) updates[`badges.${data.badgeType}`] = increment(1)
        await updateDoc(statsRef, updates)
      } else {
        const initialBadges: Record<string, number> = {}
        if (data.badgeType) initialBadges[data.badgeType] = 1
        await setDoc(statsRef, {
          kamId: data.kamId,
          kamName: data.kamName,
          totalPoints: data.points,
          badges: initialBadges,
        })
      }
    })

    return res.rewardId
  },

  async getLeaderboard(limitCount = 10): Promise<UserStats[]> {
    const items = await phase5GetDocs<UserStats>(
      USER_STATS_COLLECTION,
      undefined,
      { field: 'totalPoints', dir: 'desc' },
      { limit: limitCount }
    )
    return items.slice(0, limitCount)
  },

  async getKamRewards(kamId: string): Promise<RewardTransaction[]> {
    const items = await phase5GetDocs<any>(
      REWARDS_COLLECTION,
      [{ field: 'kamId', operator: '==', value: kamId }],
      { field: 'timestamp', dir: 'desc' }
    )
    return items.map((r) => ({
      ...r,
      timestamp: toFirestoreTimestamp(r.timestamp),
    }))
  },
}
