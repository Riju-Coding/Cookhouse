"use client"

import type React from "react"
import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Eye, EyeOff, KeyRound, ShieldCheck } from "lucide-react"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { useAuth, type SignInResult } from "@/hooks/use-auth"
import { describePasswordProblems, PASSWORD_MIN_LENGTH } from "@/src/core/security/password-policy"

type Step = "credentials" | "mfa" | "change-password"

function PasswordInput({
  id,
  value,
  onChange,
  autoComplete,
}: {
  id: string
  value: string
  onChange: (v: string) => void
  autoComplete: string
}) {
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <Input
        id={id}
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        required
      />
      <button
        type="button"
        onClick={() => setShow(!show)}
        aria-label={show ? "Hide password" : "Show password"}
        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
      >
        {show ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  )
}

export function LoginForm({ notice }: { notice?: "password-reset" } = {}) {
  const [step, setStep] = useState<Step>("credentials")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [totpCode, setTotpCode] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [pendingChange, setPendingChange] = useState(false)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const { signIn, changePassword } = useAuth()
  const router = useRouter()

  const handleResult = (result: SignInResult) => {
    if (result.success) {
      router.push("/admin")
      return
    }
    if (result.next === "MFA_REQUIRED") {
      setStep("mfa")
      return
    }
    if (result.next === "PASSWORD_CHANGE_REQUIRED") {
      setPendingChange(true)
      setStep("change-password")
      return
    }
    setError(result.error || "Sign in failed.")
  }

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    setLoading(true)
    try {
      if (pendingChange) {
        handleResult(await changePassword(email, password, newPassword, totpCode))
      } else {
        handleResult(await signIn(email, password, totpCode || undefined))
      }
    } finally {
      setLoading(false)
    }
  }

  const newPasswordProblems = newPassword ? describePasswordProblems(newPassword, { email }) : []
  const mismatch = confirmPassword.length > 0 && confirmPassword !== newPassword

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    if (newPasswordProblems.length > 0 || newPassword !== confirmPassword) {
      setError(newPasswordProblems[0] || "The two new passwords do not match.")
      return
    }
    setLoading(true)
    try {
      handleResult(await changePassword(email, password, newPassword, totpCode || undefined))
    } finally {
      setLoading(false)
    }
  }

  const startOver = () => {
    setStep("credentials")
    setPassword("")
    setTotpCode("")
    setNewPassword("")
    setConfirmPassword("")
    setPendingChange(false)
    setError("")
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1">
          <CardTitle className="text-2xl font-bold text-center">Cookhouse Admin</CardTitle>
          <CardDescription className="text-center">
            {step === "credentials" && "Sign in to access the admin panel"}
            {step === "mfa" && "Enter the 6-digit code from your authenticator app"}
            {step === "change-password" && "Set a new password to continue"}
          </CardDescription>
        </CardHeader>

        <CardContent>
          {step === "credentials" && (
            <form onSubmit={handleSignIn} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="name@cookhouse.in"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="username"
                  required
                />
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password">Password</Label>
                  <Link href="/forgot-password" className="text-xs text-gray-500 hover:text-gray-800 hover:underline">
                    Forgot password?
                  </Link>
                </div>
                <PasswordInput id="password" value={password} onChange={setPassword} autoComplete="current-password" />
              </div>
              {notice === "password-reset" && !error && (
                <Alert>
                  <KeyRound className="h-4 w-4" />
                  <AlertDescription>Your password was changed. Sign in with the new one.</AlertDescription>
                </Alert>
              )}
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <Button type="submit" className="w-full" disabled={loading}>
                {loading ? "Signing in..." : "Sign In"}
              </Button>
            </form>
          )}

          {step === "mfa" && (
            <form onSubmit={handleSignIn} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="totp" className="flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4" /> Verification code
                </Label>
                <Input
                  id="totp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
                  required
                  autoFocus
                />
              </div>
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <Button type="submit" className="w-full" disabled={loading || totpCode.length !== 6}>
                {loading ? "Verifying..." : "Verify"}
              </Button>
              <button type="button" onClick={startOver} className="w-full text-sm text-gray-500 hover:text-gray-800">
                Use a different account
              </button>
            </form>
          )}

          {step === "change-password" && (
            <form onSubmit={handleChangePassword} className="space-y-4">
              <Alert>
                <KeyRound className="h-4 w-4" />
                <AlertDescription>
                  Your password was set by an administrator. Choose your own password before continuing.
                </AlertDescription>
              </Alert>
              <div className="space-y-2">
                <Label htmlFor="new-password">New password</Label>
                <PasswordInput id="new-password" value={newPassword} onChange={setNewPassword} autoComplete="new-password" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirm new password</Label>
                <PasswordInput
                  id="confirm-password"
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  autoComplete="new-password"
                />
              </div>
              <ul className="space-y-1 text-xs text-gray-500">
                <li>• At least {PASSWORD_MIN_LENGTH} characters</li>
                <li>• At least three of: lowercase, uppercase, numbers, symbols</li>
                <li>• Not your email name or a common word</li>
              </ul>
              {newPasswordProblems.length > 0 && (
                <p className="text-xs text-amber-700">{newPasswordProblems[0]}</p>
              )}
              {mismatch && <p className="text-xs text-amber-700">The two passwords do not match.</p>}
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <Button
                type="submit"
                className="w-full"
                disabled={loading || newPasswordProblems.length > 0 || !confirmPassword || mismatch}
              >
                {loading ? "Saving..." : "Set password and sign in"}
              </Button>
              <button type="button" onClick={startOver} className="w-full text-sm text-gray-500 hover:text-gray-800">
                Cancel
              </button>
            </form>
          )}

          {step === "credentials" && (
            <div className="mt-6 space-y-3">
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-white px-2 text-gray-400">Other Portals</span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => router.push("/company/login")}
                  className="text-sm text-center py-2 px-3 rounded-md border border-gray-200 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 transition-colors"
                >
                  🏢 Company Login
                </button>
                <button
                  onClick={() => router.push("/vendor/login")}
                  className="text-sm text-center py-2 px-3 rounded-md border border-gray-200 hover:bg-orange-50 hover:border-orange-200 hover:text-orange-700 transition-colors"
                >
                  👨‍🍳 Vendor Login
                </button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
