"use client"

import type React from "react"
import { useEffect, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Eye, EyeOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { describePasswordProblems, PASSWORD_MIN_LENGTH } from "@/src/core/security/password-policy"

function PasswordInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <Input
        id={id}
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="new-password"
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

export function ResetPasswordForm({ token, welcome = false }: { token: string; welcome?: boolean }) {
  const router = useRouter()
  const [newPassword, setNewPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [error, setError] = useState("")
  const [linkInvalid, setLinkInvalid] = useState(!token)
  const [loading, setLoading] = useState(false)

  // Keep the one-time secret out of the address bar, history and screenshots.
  useEffect(() => {
    if (token && typeof window !== "undefined" && window.location.search) {
      window.history.replaceState(null, "", window.location.pathname)
    }
  }, [token])

  const problems = newPassword ? describePasswordProblems(newPassword) : []
  const mismatch = confirmPassword.length > 0 && confirmPassword !== newPassword

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    if (problems.length > 0 || newPassword !== confirmPassword) {
      setError(problems[0] || "The two passwords do not match.")
      return
    }
    setLoading(true)
    try {
      const res = await fetch("/api/v1/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, newPassword }),
      })
      const data = await res.json().catch(() => ({} as Record<string, any>))
      if (res.ok) {
        router.replace("/login?reset=1")
        return
      }
      if (data.code === "RESET_LINK_INVALID") {
        setLinkInvalid(true)
        return
      }
      if (res.status === 429) {
        setError("Too many attempts. Wait a minute and try again.")
        return
      }
      setError(data.detail || "Could not set the password. Try again.")
    } catch {
      setError("Could not reach the server. Check your connection and try again.")
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1">
          <CardTitle className="text-2xl font-bold text-center">{welcome ? "Welcome! Choose your password" : "Choose a new password"}</CardTitle>
          <CardDescription className="text-center">
            {linkInvalid ? "This link can't be used" : "You'll sign in with it next"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {linkInvalid ? (
            <div className="space-y-4">
              <Alert variant="destructive">
                <AlertDescription>
                  {welcome
                    ? "This link is invalid, already used or expired. Welcome links work once, for 72 hours. Ask for a new link below with your email address."
                    : "This reset link is invalid, already used or expired. Links work once and only for 30 minutes, and only the newest one you asked for works."}
                </AlertDescription>
              </Alert>
              <Button asChild className="w-full">
                <Link href="/forgot-password">Send a new link</Link>
              </Button>
              <Link href="/login" className="block text-center text-sm text-gray-500 hover:text-gray-800">
                Back to sign in
              </Link>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="new-password">New password</Label>
                <PasswordInput id="new-password" value={newPassword} onChange={setNewPassword} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirm new password</Label>
                <PasswordInput id="confirm-password" value={confirmPassword} onChange={setConfirmPassword} />
              </div>
              <ul className="space-y-1 text-xs text-gray-500">
                <li>• At least {PASSWORD_MIN_LENGTH} characters</li>
                <li>• At least three of: lowercase, uppercase, numbers, symbols</li>
                <li>• Not your email name or a common word</li>
              </ul>
              {problems.length > 0 && <p className="text-xs text-amber-700">{problems[0]}</p>}
              {mismatch && <p className="text-xs text-amber-700">The two passwords do not match.</p>}
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <Button
                type="submit"
                className="w-full"
                disabled={loading || problems.length > 0 || !confirmPassword || mismatch}
              >
                {loading ? "Saving..." : "Set new password"}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
