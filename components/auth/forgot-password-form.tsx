"use client"

import type React from "react"
import { useState } from "react"
import Link from "next/link"
import { MailCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Alert, AlertDescription } from "@/components/ui/alert"

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("")
  const [sent, setSent] = useState(false)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    setLoading(true)
    try {
      const res = await fetch("/api/v1/auth/forgot-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      })
      if (res.status === 429) {
        setError("Too many requests. Wait a while and try again.")
        return
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({} as Record<string, any>))
        setError(data.detail || "Could not send the email. Try again.")
        return
      }
      setSent(true)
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
          <CardTitle className="text-2xl font-bold text-center">Forgot password</CardTitle>
          <CardDescription className="text-center">
            {sent ? "Check your email" : "We'll email you a link to choose a new password"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {sent ? (
            <div className="space-y-4">
              <Alert>
                <MailCheck className="h-4 w-4" />
                <AlertDescription>
                  If <strong>{email.trim()}</strong> has an account, a reset link is on its way. It works once and
                  expires in 30 minutes. Check the spam folder if it doesn&apos;t arrive in a few minutes.
                </AlertDescription>
              </Alert>
              <Button asChild className="w-full">
                <Link href="/login">Back to sign in</Link>
              </Button>
              <button
                type="button"
                onClick={() => setSent(false)}
                className="w-full text-sm text-gray-500 hover:text-gray-800"
              >
                Use a different email
              </button>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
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
                  autoFocus
                />
              </div>
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <Button type="submit" className="w-full" disabled={loading || !email.trim()}>
                {loading ? "Sending..." : "Send reset link"}
              </Button>
              <Link href="/login" className="block text-center text-sm text-gray-500 hover:text-gray-800">
                Back to sign in
              </Link>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
