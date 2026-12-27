// GET /api/covers/<hash>/<600|120>: a cover picture, for signed-in accounts only. The stored copies are named by the hash of the picture, so the response
// never changes and is cached for a year. The browser only ever sees this path, never the storage address.
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler, notFound, unauthorized } from "@/lib/apiRoute";
import { isCoverHash } from "@/lib/enrich/cover";
import { readCover } from "@/lib/enrich/coverStore";

async function handleGET(_request: Request, { params }: { params: Promise<{ hash: string; size: string }> }) {
  const session = await auth();
  if (!session) return unauthorized();
  const { hash, size } = await params;
  if (!isCoverHash(hash) || (size !== "600" && size !== "120")) return notFound();
  const row = await prisma.trackCover.findFirst({ where: { hash }, select: { url600: true, url120: true } }).catch(() => null);
  if (!row) return notFound();
  const bytes = await readCover(size === "600" ? row.url600 : row.url120);
  if (!bytes) return notFound();
  return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
}

export const GET = apiHandler(handleGET);
