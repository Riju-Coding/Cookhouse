import { ResetPasswordForm } from "@/components/auth/reset-password-form"

export const dynamic = "force-dynamic"

export default function ResetPasswordPage({ searchParams }: { searchParams: { token?: string | string[]; welcome?: string | string[] } }) {
  const token = typeof searchParams.token === "string" ? searchParams.token : ""
  return <ResetPasswordForm token={token} welcome={searchParams.welcome === "1"} />
}
