import { notFound } from "next/navigation";
import { InternAccountControls } from "@/components/InternAccountControls";
import { LocalTime } from "@/components/LocalTime";
import { feedbackOwnerSession } from "@/lib/feedbackOwner";
import { FINDING_LABELS, SHIFT_MIN_MINUTES, isFinding, timeServed } from "@/lib/internShift";
import { isMissingTable } from "@/lib/internShiftServer";
import { prisma } from "@/lib/prisma";

export const metadata = { title: "Interns" };

const MAX_ACCOUNTS = 200;
const MAX_SHIFTS = 50;

async function load() {
  const [users, shifts] = await Promise.all([
    prisma.user.findMany({ orderBy: { createdAt: "desc" }, take: MAX_ACCOUNTS, select: { id: true, email: true, name: true, internAccount: { select: { userId: true } } } }),
    prisma.internShift.findMany({ orderBy: { startedAt: "desc" }, take: MAX_SHIFTS }),
  ]);
  const reports = await prisma.feedbackDetail.findMany({ where: { shiftId: { in: shifts.map((s) => s.id) } }, select: { shiftId: true, finding: true } });
  return { users, shifts, reports };
}

/** The admin's intern page: which accounts are interns', and each shift with its time in the app and what was reported. A 404 for anyone else. */
export default async function InternsPage() {
  if (!(await feedbackOwnerSession())) notFound();
  const data = await load().catch((err) => {
    if (isMissingTable(err)) return null;
    throw err;
  });

  return (
    <div className="p-4 sm:p-6 flex flex-col gap-6 max-w-3xl">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl heading">Interns</h1>
        <p className="text-sm text-muted">
          A complete shift is at least {SHIFT_MIN_MINUTES} minutes with the app open on screen, plus a report.
        </p>
      </div>
      {!data ? (
        <div className="card p-4 flex flex-col gap-2 text-sm" role="status">
          <p className="font-semibold">The intern tables don&apos;t exist yet.</p>
          <p className="text-muted">Create them once, from the project folder:</p>
          <code className="block rounded-lg bg-surface-hover px-3 py-2 text-xs break-all">npx prisma db execute --file prisma/intern-feedback.sql</code>
        </div>
      ) : (
        <>
          <section className="flex flex-col gap-2" aria-labelledby="shifts-heading">
            <h2 id="shifts-heading" className="text-sm font-semibold text-muted">
              Shifts
            </h2>
            {data.shifts.length === 0 && <p className="text-sm text-muted">Nobody has clocked in yet.</p>}
            <ul className="flex flex-col gap-2">
              {data.shifts.map((s) => {
                const found = data.reports.filter((r) => r.shiftId === s.id).flatMap((r) => (isFinding(r.finding) ? [FINDING_LABELS[r.finding]] : []));
                const complete = timeServed(s.activeSec) && found.length > 0;
                return (
                  <li key={s.id} className="card p-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    <span className="font-semibold">{s.name}</span>
                    <LocalTime iso={s.startedAt.toISOString()} className="text-xs text-muted" />
                    <span>{Math.floor(s.activeSec / 60)} min in the app</span>
                    <span className="text-muted">{found.length > 0 ? found.join(", ") : "No report"}</span>
                    <span className={`ml-auto text-xs font-semibold ${complete ? "text-accent-purple" : "text-accent-pink"}`}>{complete ? "Complete" : s.openKey ? "On the clock" : "Incomplete"}</span>
                  </li>
                );
              })}
            </ul>
          </section>
          <section className="flex flex-col gap-2" aria-labelledby="accounts-heading">
            <h2 id="accounts-heading" className="text-sm font-semibold text-muted">
              Which accounts are interns&apos;
            </h2>
            <p className="text-xs text-muted">A ticked account gets the clock in/out switch, and its feedback starts the fix bot. An account has one shift at a time, so give each intern their own.</p>
            <ul className="flex flex-col divide-y divide-border/10">
              {data.users.map((u) => (
                <li key={u.id} className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0 break-all">{u.name ? `${u.name} (${u.email})` : u.email}</span>
                  <InternAccountControls userId={u.id} label={u.name || u.email} intern={u.internAccount !== null} onShift={data.shifts.some((s) => s.openKey === u.id)} />
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
