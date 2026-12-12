import { getSafeVideoObjectPath, parseModerationRequest } from "./domain.ts";

Deno.test("accepts a moderator access check", () => {
  const result = parseModerationRequest({ action: "access" });
  if (result.action !== "access") throw new Error("Expected access action");
});

Deno.test("clamps queue pages to bounded values", () => {
  const result = parseModerationRequest({ action: "list", limit: 100, offset: 20000 });
  if (result.action !== "list" || result.limit !== 50 || result.offset !== 10000) {
    throw new Error("Queue page bounds were not enforced");
  }
});

Deno.test("uses safe defaults for a queue page", () => {
  const result = parseModerationRequest({ action: "list" });
  if (result.action !== "list" || result.limit !== 20 || result.offset !== 0) {
    throw new Error("Expected a 20-row first page");
  }
});

Deno.test("rejects malformed pagination and unknown actions", () => {
  for (const value of [
    { action: "list", limit: 1.5, offset: 0 },
    { action: "list", limit: 20, offset: -1 },
    { action: "unknown" },
    null,
  ]) {
    let rejected = false;
    try {
      parseModerationRequest(value);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error("Expected invalid moderation request to be rejected");
  }
});

Deno.test("validates report decisions and bounds moderator notes", () => {
  const valid = parseModerationRequest({
    action: "resolve",
    reportId: "10000000-0000-4000-8000-000000000001",
    decision: "dismiss",
    note: "  Reviewed  ",
  });
  if (valid.action !== "resolve" || valid.note !== "Reviewed") {
    throw new Error("Expected normalized moderator decision");
  }

  for (const value of [
    { action: "resolve", reportId: "not-a-uuid", decision: "remove" },
    { action: "resolve", reportId: "10000000-0000-4000-8000-000000000001", decision: "restore" },
    { action: "resolve", reportId: "10000000-0000-4000-8000-000000000001", decision: "remove", note: "x".repeat(501) },
  ]) {
    let rejected = false;
    try {
      parseModerationRequest(value);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error("Expected invalid resolution to be rejected");
  }
});

Deno.test("accepts only owner-scoped Storage object paths", () => {
  const owner = "00000000-0000-0000-0000-000000000001";
  const valid = owner + "/video-uploads/clip.mp4";
  if (getSafeVideoObjectPath(valid, owner) !== valid) {
    throw new Error("Expected owner-scoped object path");
  }
  for (const path of [
    "https://cdn.example/clip.mp4",
    "00000000-0000-0000-0000-000000000002/clip.mp4",
    "/" + owner + "/clip.mp4",
    owner + "/../other/clip.mp4",
    owner + "/%2e%2e/clip.mp4",
    owner + "//clip.mp4",
    owner + "\\clip.mp4",
  ]) {
    if (getSafeVideoObjectPath(path, owner) !== null) {
      throw new Error("Expected unsafe video path to be rejected: " + path);
    }
  }
});
