import { apiHandler, jsonError } from "@/lib/apiRoute";
import { feedbackImageResponse } from "@/lib/feedbackImagesServer";
import { feedbackOwnerSession } from "@/lib/feedbackOwner";

/** GET: one screenshot of a submission, for the owner's inbox. A 404 for anyone else. */
async function handleGET(_request: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  if (!(await feedbackOwnerSession())) return jsonError(404, "Not found.");
  const { id, n } = await params;
  return feedbackImageResponse(id, n);
}

export const GET = apiHandler(handleGET);
