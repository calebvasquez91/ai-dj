import Link from "next/link";
import { notFound } from "next/navigation";
import { feedbackOwnerSession } from "@/lib/feedbackOwner";
import { AdminFxTable } from "@/components/AdminFxTable";

export const metadata = { title: "FX catalog" };

/**
 * The admin's FX catalog: every FX sound with its name, kind, length, BPM, key, tags, the playlists it is reserved for, its file and who added it, in one
 * searchable table where each can be played, edited or deleted. Only the admin; for anyone else the page does not exist. The check comes first, before
 * anything is read (the table loads its own rows from /api/admin/fx, which makes the same check).
 */
export default async function AdminFxPage() {
  if (!(await feedbackOwnerSession())) notFound();
  return (
    <div className="p-3 sm:p-6 flex flex-col gap-4 min-w-0">
      <div className="flex flex-col gap-1">
        <nav aria-label="Breadcrumb" className="text-xs text-muted">
          <Link href="/admin" className="hover:text-foreground">
            Admin
          </Link>{" "}
          / FX catalog
        </nav>
        <h1 className="text-2xl heading">QueDJ FX Admin</h1>
        <p className="text-sm text-muted">Every FX sound in the app. Play it, search it, fix its details, or delete it: changes are saved for every account.</p>
      </div>
      <AdminFxTable />
    </div>
  );
}
