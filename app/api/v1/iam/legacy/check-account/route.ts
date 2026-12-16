import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { verifyFirebaseIdTokenServer } from "@/src/core/iam/firebase-bridge";
import {
  checkLegacyAccountByEmail,
  linkLegacyFirebaseRegistration,
  type LegacyUserType,
} from "@/src/core/iam/legacy-iam.service";
import { ForbiddenError, UnauthorizedError } from "@/src/core/errors/problem";

const CheckSchema = z.object({
  email: z.string().email(),
  userType: z.enum(["super_admin", "vendor_staff", "company_user", "employee"]).optional(),
});

const LinkSchema = z.object({
  userId: z.string().min(1),
  name: z.string().optional(),
});

export const POST = withApiHandler({ requireAuth: false, rateLimitPerMin: 30 }, async ({ req }) => {
  const body = CheckSchema.parse(await req.json());
  const result = await checkLegacyAccountByEmail(body.email, body.userType as LegacyUserType | undefined);
  return NextResponse.json(result);
});

export const PUT = withApiHandler({ requireAuth: false, rateLimitPerMin: 20 }, async ({ req }) => {
  const authHeader = req.headers.get("authorization");
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  if (!token) throw new UnauthorizedError("Firebase ID token required to complete registration.");
  const claims = await verifyFirebaseIdTokenServer(token);
  if (!claims.uid) throw new ForbiddenError("Invalid Firebase registration token.");

  const body = LinkSchema.parse(await req.json());
  const result = await linkLegacyFirebaseRegistration({
    userId: body.userId,
    firebaseUid: claims.uid,
    name: body.name,
  });
  return NextResponse.json(result);
});
