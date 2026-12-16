import { NextRequest, NextResponse } from "next/server";
import {
  publicFindPendingTechCandidateByEmail,
  systemGetPhase5Doc,
  systemUpdatePhase5Doc,
} from "@/src/modules/ops/legacy-phase5.service";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const email = req.nextUrl.searchParams.get("email")?.trim();
    const candidateId = req.nextUrl.searchParams.get("candidateId")?.trim();

    if (email) {
      const candidate = await publicFindPendingTechCandidateByEmail(email);
      return NextResponse.json({ candidate });
    }

    if (candidateId) {
      const candidate = await systemGetPhase5Doc("techCandidates", candidateId);
      if (!candidate) {
        return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
      }
      const round = candidate.techRoundId
        ? await systemGetPhase5Doc("techRounds", String(candidate.techRoundId))
        : null;
      const sanitizedRound = round
        ? {
            ...round,
            questions: Array.isArray(round.questions)
              ? round.questions.map(({ idealAnswer: _omit, ...q }: any) => q)
              : [],
          }
        : null;
      return NextResponse.json({ candidate, round: sanitizedRound });
    }

    return NextResponse.json({ error: "email or candidateId is required" }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to load exam data" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const candidateId = String(body?.candidateId || "").trim();
    if (!candidateId) {
      return NextResponse.json({ error: "candidateId is required" }, { status: 400 });
    }
    const existing = await systemGetPhase5Doc("techCandidates", candidateId);
    if (!existing) {
      return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
    }

    const patch: Record<string, unknown> = {};
    if (body?.status === "in_progress" && existing.status === "pending") {
      patch.status = "in_progress";
    }
    if (body?.status === "completed") {
      patch.status = "completed";
      patch.answers = body?.answers && typeof body.answers === "object" ? body.answers : {};
      patch.completedAt = body?.completedAt || new Date().toISOString();
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "No valid exam update fields provided" }, { status: 400 });
    }

    const item = await systemUpdatePhase5Doc("techCandidates", candidateId, patch);
    return NextResponse.json({ id: item.id, item });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to update exam" }, { status: 500 });
  }
}
