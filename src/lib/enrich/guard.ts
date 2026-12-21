/**
 * The one check every enrichment route makes first: signed in, and the admin. A signed-out caller gets 401; a signed-in account that is not
 * the admin gets 403 and nothing is read or written. The server decides: the buttons being hidden in the page is not the protection.
 */
import type { Session } from "next-auth";
import { auth } from "@/auth";
import { jsonError, unauthorized } from "@/lib/apiRoute";
import { isAdmin } from "@/lib/feedbackAdmin";

export async function requireAdmin(): Promise<{ session: Session; userId: string } | { response: Response }> {
  const session = await auth();
  if (!session?.user?.id) return { response: unauthorized() };
  if (!isAdmin(session.user.id)) return { response: jsonError(403, "Only the admin can run metadata enrichment.") };
  return { session, userId: session.user.id };
}

/** For a call from the scheduler: the Bearer CRON_SECRET header (compared without leaking timing). With no secret set, nothing counts as the scheduler. */
import { timingSafeEqual } from "node:crypto";
export function isScheduler(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
