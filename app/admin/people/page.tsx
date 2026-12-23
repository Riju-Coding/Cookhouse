"use client"

import { Suspense } from "react"
import { AdminLayout } from "@/components/admin/admin-layout"
import { WorkspaceSkeleton } from "@/components/admin/workspace"
import { People360 } from "@/components/people/people-360"

export default function People360Page() {
  return (
    <AdminLayout>
      <Suspense fallback={<WorkspaceSkeleton />}>
        <People360 />
      </Suspense>
    </AdminLayout>
  )
}
