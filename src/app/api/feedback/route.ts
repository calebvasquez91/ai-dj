import { NextResponse, after } from "next/server";
import { auth } from "@/auth";
import { apiHandler, jsonError, unauthorized } from "@/lib/apiRoute";
import { formatFeedbackEmail, parseFeedbackBody } from "@/lib/feedback";
import { startFix } from "@/lib/feedbackBot";
import { MAX_BODY_WITH_IMAGES, parseImages, type StoredImage } from "@/lib/feedbackImages";
import { deleteFeedbackImages, saveFeedbackImages } from "@/lib/feedbackImagesServer";
import { isFinding, isInternName, mainFinding, reportProblem } from "@/lib/internShift";
import { isInternAccount, loadClock, openShift } from "@/lib/internShiftServer";
import { sendFeedbackMail } from "@/lib/mailer";
import { prisma } from "@/lib/prisma";
import { createRateLimiter } from "@/lib/rateLimit";

/** The email is sent after the response goes out; give the whole invocation room for a slow SMTP server. */
export const maxDuration = 30;

/** Someone sending feedback five times in an hour has said what they wanted; this stops a loop from filling the inbox. In memory, per server instance. */
const limiter = createRateLimiter({ max: 5, windowMs: 60 * 60 * 1000 });
/** An intern on the clock has to send a report to clock out, so the limit above must not be what stops them. */
const internLimiter = createRateLimiter({ max: 30, windowMs: 60 * 60 * 1000 });
const MAX_USER_AGENT_CHARS = 300;

/**
 * Most notification emails sent in a day, however many accounts they come from. Sign-up is open, so the per-person limit
 * alone would let a script of fresh accounts flood the owner's inbox and use up Gmail's daily sending limit (which would
 * block the owner's own mail). Over the cap, feedback is still saved; it just isn't emailed. Counted from the table when
 * it exists, and per server instance in memory as well.
 */
export const FEEDBACK_MAX_EMAILS_PER_DAY = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
const emailLimiter = createRateLimiter({ max: FEEDBACK_MAX_EMAILS_PER_DAY, windowMs: DAY_MS });

async function underDailyEmailCap(): Promise<boolean> {
  try {
    const sent = await prisma.feedback.count({ where: { emailedAt: { gte: new Date(Date.now() - DAY_MS) } } });
    if (sent >= FEEDBACK_MAX_EMAILS_PER_DAY) return false;
  } catch {
    // no table yet (or the database is down): the in-memory count below still applies
  }
  return emailLimiter.take("all");
}

/** The deployed build (the short commit Vercel sets), so a comment can be tied to what the person was running. */
function appVersion(): string {
  return process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || "local";
}

/**
 * POST /api/feedback { rating: 1-5, comment?: string, page?: "/path", images?: data URLs, finding?: "issue" | "improvement" | "none", intern?: name }
 *
 * From an intern who is clocked in (`intern`: the name, as interns can share an account) it is a report: it needs a finding and a comment, is filed under the name they clocked in with, and closes
 * their shift if the 30 minutes are done. An intern's report of something to fix or improve also starts the fix bot.
 *
 * Keeps a copy in the database and emails the owner. With the copy saved the person is answered at once and the email
 * goes out afterwards (a slow mail server never holds the pop-up up). If the copy can't be saved (for instance the table
 * doesn't exist yet) the email is the only record, so it is awaited and the person only sees an error if it fails too.
 */
async function handlePOST(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  const userId = session.user?.id;
  if (!userId) return unauthorized();
  const intern = await isInternAccount(userId).catch(() => false);

  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY_WITH_IMAGES) return jsonError(413, "That's too long to send.");
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // falls through to the 400 below
  }
  const claimed = (body as { intern?: unknown } | null)?.intern;
  const name = intern && isInternName(claimed) ? claimed : null;
  const shift = await openShift(userId, name);
  if (!(shift ? internLimiter.take(`${userId}:${name}`) : limiter.take(userId))) return jsonError(429, "You've sent a lot of feedback just now. Thank you, please try again later.");
  const parsed = parseFeedbackBody(body);
  if (!parsed.ok) return jsonError(400, parsed.error);
  const { rating, comment, page } = parsed.value;
  const { images: rawImages, finding: rawFinding } = body as { images?: unknown; finding?: unknown };
  const images = parseImages(rawImages);
  if (!images.ok) return jsonError(400, images.error);
  if (shift) {
    const problem = reportProblem(rawFinding, comment);
    if (problem) return jsonError(400, problem);
  }
  const finding = shift && isFinding(rawFinding) ? rawFinding : null;

  const userAgent = request.headers.get("user-agent")?.slice(0, MAX_USER_AGENT_CHARS) ?? null;
  const createdAt = new Date();

  let stored: StoredImage[] = [];
  if (images.images.length > 0) {
    try {
      stored = await saveFeedbackImages(images.images);
    } catch (err) {
      console.error("[feedback] could not save the screenshots:", err);
      return jsonError(502, "Your screenshots couldn't be uploaded. Try again, or remove them and send just the text.");
    }
  }

  const row = { userId, rating, comment, page, appVersion: appVersion(), userAgent, createdAt };
  const detail = shift || stored.length > 0 ? { internName: shift?.name ?? null, finding, imagesJson: stored.length > 0 ? JSON.stringify(stored) : null } : null;
  let savedId: string | null = null;
  try {
    const create = prisma.feedback.create({ data: detail ? { ...row, detail: { create: detail } } : row });
    // Together, so a report is never saved without counting for the shift, or the other way round.
    const [saved] = shift && finding ? await prisma.$transaction([create, prisma.internShift.update({ where: { id: shift.id }, data: { finding: mainFinding(shift.finding, finding) } })]) : [await create];
    savedId = saved.id;
  } catch (err) {
    console.error("[feedback] could not save a copy:", err);
    if (detail) {
      // The report or its screenshots would be lost (an email carries neither), so say so instead of pretending.
      await deleteFeedbackImages(stored);
      return jsonError(500, "Couldn't send your feedback. Please try again in a bit.");
    }
  }

  const email = formatFeedbackEmail({
    rating,
    comment,
    userEmail: session.user?.email ?? null,
    userName: session.user?.name ?? null,
    page,
    appVersion: appVersion(),
    userAgent,
    at: createdAt,
  });
  /** Emails the owner (within the daily cap) and notes that it did; never throws. */
  const notifyOwner = async (): Promise<boolean> => {
    try {
      if (!(await underDailyEmailCap())) {
        console.warn("[feedback] daily email cap reached: saved without emailing");
        return false;
      }
      const emailed = await sendFeedbackMail(email);
      if (emailed && savedId) {
        await prisma.feedback.update({ where: { id: savedId }, data: { emailedAt: new Date() } }).catch(() => {
          // the email was sent; failing to note that is not worth a fuss
        });
      }
      return emailed;
    } catch (err) {
      console.error("[feedback] notifying the owner failed:", err);
      return false;
    }
  };

  if (savedId) {
    const id = savedId;
    after(notifyOwner);
    // Something to act on: words or a picture, and not a report that all is well.
    if (intern && finding !== "none" && (comment || stored.length > 0)) after(() => startFix(id, "auto").catch((err) => console.error("[feedback] could not start the bot:", err)));
    if (shift) await loadClock(userId, name).catch((err) => console.error("[feedback] could not update the shift:", err)); // closes it when its time is served
    return NextResponse.json({ ok: true }, { status: 201 });
  }
  if (!(await notifyOwner())) return jsonError(500, "Couldn't send your feedback. Please try again in a bit.");
  return NextResponse.json({ ok: true }, { status: 201 });
}

/**
 * GET /api/feedback: when this account last sent feedback ({ lastSentAt: ISO time | null }), so the pop-up isn't shown
 * again on a second device. Never an error to the caller: with no table (or a database problem) it says "none".
 */
async function handleGET() {
  const session = await auth();
  if (!session) return unauthorized();
  const userId = session.user?.id;
  if (!userId) return unauthorized();
  let lastSentAt: string | null = null;
  try {
    const latest = await prisma.feedback.findFirst({ where: { userId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    lastSentAt = latest?.createdAt.toISOString() ?? null;
  } catch {
    // no table yet: treat as no feedback sent
  }
  return NextResponse.json({ lastSentAt }, { headers: { "Cache-Control": "no-store" } });
}

export const POST = apiHandler(handlePOST);
export const GET = apiHandler(handleGET);
