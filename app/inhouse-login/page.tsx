import { redirect } from "next/navigation"

/** One sign-in entry point: the old INhouseFM login now lives at /login. */
export default function InhouseLoginRedirect() {
  redirect("/login")
}
