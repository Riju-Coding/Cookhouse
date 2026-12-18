"use client"

import { AdminLayout } from "@/components/admin/admin-layout"
import { MailSettings } from "@/components/admin/mail-settings"

export default function MailSettingsPage() {
  return (
    <AdminLayout>
      <MailSettings />
    </AdminLayout>
  )
}
