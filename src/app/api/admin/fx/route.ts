// GET /api/admin/fx?q=&page=&pageSize=&sort=&dir=&category=&filter=&counts=1: one page of the FX catalog (app/(app)/admin/fx) with the search and chips applied.
// `counts=1` also returns the library-wide figures shown above the table (they do not depend on the search, so the page asks once and again after an
// edit, not on every keystroke). Admin only; for anyone else the route does not exist (404), the same as the page. Editing and deleting a sound go through
// /api/fx/[id], which makes its own admin check.
import { NextResponse } from "next/server";
import { apiHandler, jsonError } from "@/lib/apiRoute";
import { feedbackOwnerSession } from "@/lib/feedbackOwner";
import { prisma } from "@/lib/prisma";
import { FX_CATEGORY_LIST, FX_SELECT, fxOrderBy, fxWhere, lockedWhere, parseFxQuery, toFxRow, untaggedWhere } from "@/lib/adminFx";
import { fxSourceUrl } from "@/lib/fxApi";

async function loadCounts() {
  const [byCategory, locked, untagged] = await Promise.all([
    prisma.fxSound.groupBy({ by: ["category"], _count: { _all: true } }),
    prisma.fxSound.count({ where: lockedWhere }),
    prisma.fxSound.count({ where: untaggedWhere }),
  ]);
  const categories: Record<string, number> = Object.fromEntries(FX_CATEGORY_LIST.map((c) => [c, 0]));
  for (const row of byCategory) categories[row.category] = (categories[row.category] ?? 0) + row._count._all;
  const total = Object.values(categories).reduce((sum, n) => sum + n, 0);
  return { total, categories, locked, untagged };
}

async function handleGET(request: Request) {
  if (!(await feedbackOwnerSession())) return jsonError(404, "Not found.");
  const params = new URL(request.url).searchParams;
  const query = parseFxQuery(params);
  const where = fxWhere(query);

  const [total, counts] = await Promise.all([prisma.fxSound.count({ where }), params.get("counts") === "1" ? loadCounts() : Promise.resolve(null)]);
  // A page past the end (a search that narrowed the list while on page 5) shows the last page instead of nothing.
  const pages = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(query.page, pages);
  const sounds = await prisma.fxSound.findMany({
    where,
    orderBy: fxOrderBy(query.sort, query.dir),
    skip: (page - 1) * query.pageSize,
    take: query.pageSize,
    select: FX_SELECT,
  });

  return NextResponse.json({ rows: sounds.map((s) => toFxRow(s, fxSourceUrl(s))), total, page, pages, pageSize: query.pageSize, counts }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = apiHandler(handleGET);
