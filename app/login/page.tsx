import { LoginForm } from "@/components/auth/login-form"

export default function LoginPage({ searchParams }: { searchParams: { reset?: string } }) {
  return <LoginForm notice={searchParams.reset === "1" ? "password-reset" : undefined} />
}
