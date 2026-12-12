export type ModerationDecision = "remove" | "dismiss";
export type ModerationRequest =
  | { action: "access" }
  | { action: "list"; limit: number; offset: number }
  | { action: "resolve"; reportId: string; decision: ModerationDecision; note: string | null };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseModerationRequest(value: unknown): ModerationRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("A moderation request is required.");
  }

  const payload = value as Record<string, unknown>;
  if (payload.action === "access") return { action: "access" };

  if (payload.action === "list") {
    const requestedLimit = payload.limit === undefined ? 20 : payload.limit;
    const requestedOffset = payload.offset === undefined ? 0 : payload.offset;
    if (
      typeof requestedLimit !== "number" ||
      !Number.isInteger(requestedLimit) ||
      typeof requestedOffset !== "number" ||
      !Number.isInteger(requestedOffset)
    ) {
      throw new Error("Queue pagination must use whole numbers.");
    }
    if (requestedLimit < 1 || requestedOffset < 0) {
      throw new Error("Queue pagination values are invalid.");
    }
    return {
      action: "list",
      limit: Math.min(50, requestedLimit),
      offset: Math.min(10000, requestedOffset),
    };
  }

  if (payload.action === "resolve") {
    if (typeof payload.reportId !== "string" || !UUID_PATTERN.test(payload.reportId)) {
      throw new Error("A valid report ID is required.");
    }
    if (payload.decision !== "remove" && payload.decision !== "dismiss") {
      throw new Error("Choose a valid moderation decision.");
    }
    const note = typeof payload.note === "string" ? payload.note.trim() : "";
    if (note.length > 500) throw new Error("Moderation notes must be 500 characters or fewer.");
    return {
      action: "resolve",
      reportId: payload.reportId,
      decision: payload.decision,
      note: note || null,
    };
  }

  throw new Error("Unknown moderation action.");
}

export function getSafeVideoObjectPath(path: unknown, ownerId: string): string | null {
  if (
    typeof path !== "string" ||
    !ownerId ||
    path.length < ownerId.length + 2 ||
    path.length > 1024 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("?") ||
    path.includes("#") ||
    /%(2f|5c|2e)/i.test(path) ||
    /[\u0000-\u001f\u007f]/.test(path)
  ) return null;

  const segments = path.split("/");
  if (
    segments.length < 2 ||
    segments[0] !== ownerId ||
    segments.some(segment => !segment || segment === "." || segment === "..")
  ) return null;

  return path;
}
