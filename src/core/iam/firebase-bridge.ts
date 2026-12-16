import { logger } from "@/src/core/observability/logger";

export interface VerifiedFirebaseClaims {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  phoneNumber?: string;
  name?: string;
}

export type FirebaseTokenVerifier = (idToken: string) => Promise<VerifiedFirebaseClaims>;

let testOverrideVerifier: FirebaseTokenVerifier | null = null;

export function setFirebaseVerifierForTest(fn: FirebaseTokenVerifier | null): void {
  testOverrideVerifier = fn;
}

export async function getFirebaseAdminApp() {
  const adminApp = await import("firebase-admin/app");

  if (adminApp.getApps().length === 0) {
    const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID;
    const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const privateKey = process.env.FIREBASE_PRIVATE_KEY;

    if (serviceAccountJson) {
      const creds = JSON.parse(serviceAccountJson);
      adminApp.initializeApp({ credential: adminApp.cert(creds), projectId });
    } else if (projectId && clientEmail && privateKey && privateKey.includes("BEGIN PRIVATE KEY")) {
      adminApp.initializeApp({
        credential: adminApp.cert({
          projectId,
          clientEmail,
          privateKey: privateKey.replace(/\\n/g, "\n"),
        }),
        projectId,
      });
    } else if (projectId) {
      adminApp.initializeApp({ credential: adminApp.applicationDefault(), projectId });
    } else {
      logger.warn("Firebase Admin initialized without explicit project credentials; token verification requires ADC or service account JSON.");
      adminApp.initializeApp();
    }
  }

  return adminApp.getApps()[0];
}

/**
 * Server-only Firebase ID Token verifier using `firebase-admin`.
 * Replaces insecure browser-only `auth.currentUser` checks for INhouseFM.
 */
export async function verifyFirebaseIdTokenServer(idToken: string): Promise<VerifiedFirebaseClaims> {
  if (testOverrideVerifier) {
    return testOverrideVerifier(idToken);
  }

  await getFirebaseAdminApp();
  const adminAuth = await import("firebase-admin/auth");

  const decoded = await adminAuth.getAuth().verifyIdToken(idToken, true);
  return {
    uid: decoded.uid,
    email: decoded.email,
    emailVerified: decoded.email_verified,
    phoneNumber: decoded.phone_number,
    name: typeof decoded.name === "string" ? decoded.name : undefined,
  };
}
