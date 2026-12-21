import Link from "next/link";
import { notFound } from "next/navigation";
import { feedbackOwnerSession } from "@/lib/feedbackOwner";
import { AdminEnrichView } from "@/components/AdminEnrichView";

export const metadata = { title: "Enrich metadata" };

/**
 * The admin's Enrich metadata screen: pick which songs, run a dry run, review what was found, apply it (or undo a whole run). Only the admin; for anyone
 * else the page does not exist. The check comes first, before anything is read (the screen's own requests are admin-only too).
 */
export default async function AdminEnrichPage() {
  if (!(await feedbackOwnerSession())) notFound();
  return (
    <div className="p-3 sm:p-6 flex flex-col gap-4 min-w-0 max-w-5xl">
      <div className="flex flex-col gap-1">
        <nav aria-label="Breadcrumb" className="text-xs text-muted">
          <Link href="/admin" className="hover:text-foreground">
            Admin
          </Link>{" "}
          / Enrich metadata
        </nav>
        <h1 className="text-2xl heading">Enrich metadata</h1>
        <p className="text-sm text-muted">
          Finds missing titles, artists, albums, years, tags and cover art. Nothing is written until you review it and apply it, and a run can be undone for 30 days. Genres are never touched.
        </p>
      </div>
      <AdminEnrichView />
    </div>
  );
}
