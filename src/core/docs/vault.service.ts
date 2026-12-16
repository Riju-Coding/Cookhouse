import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import { getEnv } from "@/src/core/config/env";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ForbiddenError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MiB

function createS3Client(): S3Client | null {
  const env = getEnv();
  if (!env.INHOUSE_S3_ACCESS_KEY || !env.INHOUSE_S3_SECRET_KEY) return null;
  return new S3Client({
    region: env.INHOUSE_S3_REGION,
    ...(env.INHOUSE_S3_ENDPOINT ? { endpoint: env.INHOUSE_S3_ENDPOINT, forcePathStyle: true } : {}),
    credentials: {
      accessKeyId: env.INHOUSE_S3_ACCESS_KEY,
      secretAccessKey: env.INHOUSE_S3_SECRET_KEY,
    },
  });
}

export const CreateDocumentUploadSchema = z.object({
  moduleDomain: z.string().regex(/^[a-z0-9_-]{2,32}$/),
  originalName: z.string().min(1).max(200),
  mimeType: z.string(),
  byteSize: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  sensitivity: z.enum(["STANDARD", "CONFIDENTIAL", "HR_RESTRICTED"]).default("STANDARD"),
});

export async function createPresignedUpload(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateDocumentUploadSchema>
) {
  authorize(ctx, "docs.vault:write", { tenantId: ctx.tenantId, sensitivity: rawInput.sensitivity });
  const input = CreateDocumentUploadSchema.parse(rawInput);

  if (!ALLOWED_MIME_TYPES.has(input.mimeType)) {
    throw new ValidationError(`Unsupported MIME type '${input.mimeType}' for secure vault upload.`);
  }

  const docId = uuidv7();
  // Strictly prefix object key by verified server tenantId (never client paths)
  const objectKey = `${ctx.tenantId}/${input.moduleDomain}/${docId}`;

  await withTenantTx(ctx, async (tx) => {
    await tx.query(
      `INSERT INTO core_platform.documents (
         id, tenant_id, uploaded_by, module_domain, object_key, original_name, mime_type, byte_size, scan_status, sensitivity
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING_SCAN', $9)`,
      [
        docId,
        ctx.tenantId,
        ctx.userId,
        input.moduleDomain,
        objectKey,
        input.originalName,
        input.mimeType,
        input.byteSize,
        input.sensitivity,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "docs.upload_registered",
      resourceType: "document",
      resourceId: docId,
      diff: { moduleDomain: input.moduleDomain, mimeType: input.mimeType, byteSize: input.byteSize },
    });
  });

  const s3 = createS3Client();
  const env = getEnv();
  let uploadUrl: string | null = null;
  if (s3) {
    uploadUrl = await getSignedUrl(
      s3,
      new PutObjectCommand({
        Bucket: env.INHOUSE_S3_BUCKET,
        Key: objectKey,
        ContentType: input.mimeType,
        ContentLength: input.byteSize,
      }),
      { expiresIn: 180 }
    );
  }

  return {
    documentId: docId,
    objectKey,
    scanStatus: "PENDING_SCAN" as const,
    uploadUrl,
    expiresInSec: 180,
  };
}

export async function markDocumentScanResult(
  ctx: TenantContext,
  documentId: string,
  scanStatus: "CLEAN" | "QUARANTINED",
  sha256Hex?: string
) {
  authorize(ctx, "docs.vault:write", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      `UPDATE core_platform.documents
       SET scan_status = $2, sha256_hex = COALESCE($3, sha256_hex)
       WHERE id = $1 AND tenant_id = $4
       RETURNING id, scan_status`,
      [documentId, scanStatus, sha256Hex ?? null, ctx.tenantId]
    );
    if (res.rowCount === 0) throw new NotFoundError("Document not found.");
    return res.rows[0];
  });
}

export async function getAuthorizedDownloadUrl(ctx: TenantContext, documentId: string) {
  authorize(ctx, "docs.vault:read", { tenantId: ctx.tenantId });

  const doc = await withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{
      id: string;
      object_key: string;
      original_name: string;
      scan_status: string;
      sensitivity: "STANDARD" | "CONFIDENTIAL" | "HR_RESTRICTED";
    }>(
      "SELECT id, object_key, original_name, scan_status, sensitivity FROM core_platform.documents WHERE id = $1",
      [documentId]
    );
    return res.rows[0] ?? null;
  });

  if (!doc) throw new NotFoundError("Document not found.");
  authorize(ctx, "docs.vault:read", { tenantId: ctx.tenantId, sensitivity: doc.sensitivity });

  if (doc.scan_status !== "CLEAN") {
    throw new ForbiddenError(`Document is not downloadable (scan status: ${doc.scan_status}).`);
  }

  const s3 = createS3Client();
  const env = getEnv();
  const downloadUrl = s3
    ? await getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: env.INHOUSE_S3_BUCKET,
          Key: doc.object_key,
          ResponseContentDisposition: `attachment; filename="${doc.original_name.replace(/"/g, "")}"`,
        }),
        { expiresIn: 60 }
      )
    : `s3://${env.INHOUSE_S3_BUCKET}/${doc.object_key}?presigned=60s`;

  return { documentId: doc.id, originalName: doc.original_name, downloadUrl, expiresInSec: 60 };
}
