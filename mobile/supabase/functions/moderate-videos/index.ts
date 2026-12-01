import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";
import { getSafeVideoObjectPath, parseModerationRequest } from "./domain.ts";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "content-type": "application/json; charset=utf-8" },
  });
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authorization = request.headers.get("authorization") ?? "";
  const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);
  if (!tokenMatch || tokenMatch[1].length > 8192) {
    return json({ error: "Sign in with a moderator account." }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: "Server-side Supabase configuration is incomplete." }, 500);
  }

  try {
    // JWT verification is performed here because the function config disables
    // gateway verification for consistent SDK behavior across deployments.
    // Never trust a user ID supplied in the request body or app metadata.
    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(tokenMatch[1]);
    if (authError || !authData.user) {
      return json({ error: "Your session is invalid or expired. Sign in again." }, 401);
    }

    const rawBody = await request.text();
    if (rawBody.length > 16384) return json({ error: "Moderation request is too large." }, 413);
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return json({ error: "The moderation request is not valid JSON." }, 400);
    }

    let command: ReturnType<typeof parseModerationRequest>;
    try {
      command = parseModerationRequest(payload);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Invalid moderation request." }, 400);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: membership, error: membershipError } = await admin
      .from("video_moderators")
      .select("user_id")
      .eq("user_id", authData.user.id)
      .eq("active", true)
      .maybeSingle();

    if (membershipError) {
      console.error("Moderator membership lookup failed:", membershipError.message.slice(0, 200));
      return json({ error: "Moderator access could not be verified." }, 503);
    }
    if (command.action === "access") {
      return json({ isModerator: Boolean(membership) });
    }
    if (!membership) return json({ error: "Moderator access is required." }, 403);

    if (command.action === "resolve") {
      const { data, error } = await admin.rpc("resolve_video_report", {
        p_report_id: command.reportId,
        p_moderator_id: authData.user.id,
        p_decision: command.decision,
        p_note: command.note,
      });
      if (error) {
        console.warn("Video report resolution was rejected:", error.message.slice(0, 200));
        return json({ error: "This report changed or could not be resolved. Refresh the queue and try again." }, 409);
      }
      return json({ ok: true, result: data });
    }

    const { data: reports, error: reportError } = await admin
      .from("video_reports")
      .select("id,video_id,reason,details,status,created_at")
      .eq("status", "pending")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(command.offset, command.offset + command.limit - 1);

    if (reportError) {
      console.error("Moderation queue query failed:", reportError.message.slice(0, 200));
      return json({ error: "The moderation queue is temporarily unavailable." }, 503);
    }

    const reportRows = (reports ?? []) as Array<{
      id: string;
      video_id: string;
      reason: string;
      details: string | null;
      status: string;
      created_at: string;
    }>;
    if (reportRows.length === 0) {
      return json({ items: [], nextOffset: command.offset, hasMore: false });
    }

    const videoIds = Array.from(new Set(reportRows.map(report => report.video_id)));
    const { data: videos, error: videoError } = await admin
      .from("videos")
      .select("id,user_id,caption,video_url,visibility,created_at")
      .in("id", videoIds);
    if (videoError) {
      console.error("Moderation video lookup failed:", videoError.message.slice(0, 200));
      return json({ error: "Reported video metadata is temporarily unavailable." }, 503);
    }

    const videoRows = (videos ?? []) as Array<{
      id: string;
      user_id: string;
      caption: string | null;
      video_url: string;
      visibility: "public" | "followers" | "private";
      created_at: string;
    }>;
    const videoById = new Map(videoRows.map(video => [video.id, video]));
    const creatorIds = Array.from(new Set(videoRows.map(video => video.user_id)));
    const { data: profiles, error: profileError } = creatorIds.length > 0
      ? await admin.from("profiles").select("id,username,avatar_url").in("id", creatorIds)
      : { data: [], error: null };

    if (profileError) {
      console.error("Moderation creator lookup failed:", profileError.message.slice(0, 200));
      return json({ error: "Reported creator metadata is temporarily unavailable." }, 503);
    }

    const profileRows = (profiles ?? []) as Array<{
      id: string;
      username: string;
      avatar_url: string | null;
    }>;
    const profileById = new Map(profileRows.map(profile => [profile.id, profile]));
    const items: Array<Record<string, unknown>> = [];

    for (const report of reportRows) {
      const video = videoById.get(report.video_id);
      if (!video) continue;

      let playbackUrl: string | null = null;
      const objectPath = getSafeVideoObjectPath(video.video_url, video.user_id);
      if (objectPath) {
        const { data: signed, error: signingError } = await admin
          .storage.from("videos")
          .createSignedUrl(objectPath, 300);
        if (signingError) {
          console.warn("A moderation preview could not be signed:", signingError.message.slice(0, 160));
        } else {
          playbackUrl = signed?.signedUrl ?? null;
        }
      }

      items.push({
        id: report.id,
        video_id: report.video_id,
        reason: report.reason,
        details: report.details,
        status: report.status,
        created_at: report.created_at,
        video: {
          id: video.id,
          user_id: video.user_id,
          caption: video.caption,
          visibility: video.visibility,
          created_at: video.created_at,
          creator: profileById.get(video.user_id) ?? null,
          playback_url: playbackUrl,
        },
      });
    }

    return json({
      items,
      nextOffset: command.offset + reportRows.length,
      hasMore: reportRows.length === command.limit,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 240) : "Unknown moderation error";
    console.error("Video moderation request failed:", message);
    return json({ error: "Video moderation request failed." }, 500);
  }
});
