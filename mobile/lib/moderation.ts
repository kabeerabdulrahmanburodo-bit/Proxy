import { supabase } from "./supabase";

export type ModerationDecision = "remove" | "dismiss";

export type ModerationQueueItem = {
  id: string;
  video_id: string;
  reason: string;
  details: string | null;
  status: string;
  created_at: string;
  video: {
    id: string;
    user_id: string;
    caption: string | null;
    visibility: "public" | "followers" | "private";
    created_at: string;
    creator: { id: string; username: string; avatar_url: string | null } | null;
    playback_url: string | null;
  };
};

export type ModerationQueuePage = {
  items: ModerationQueueItem[];
  nextOffset: number;
  hasMore: boolean;
};

export async function getModerationAccess(): Promise<boolean> {
  const { data, error } = await supabase.functions.invoke("moderate-videos", {
    body: { action: "access" },
  });
  if (error) throw error;
  return data?.isModerator === true;
}

export async function getVideoModerationQueue(offset = 0, limit = 20): Promise<ModerationQueuePage> {
  const { data, error } = await supabase.functions.invoke("moderate-videos", {
    body: { action: "list", offset, limit },
  });
  if (error) throw error;
  if (!data || !Array.isArray(data.items)) {
    throw new Error("The moderation queue returned an invalid response.");
  }
  return data as ModerationQueuePage;
}

export async function resolveVideoReport(
  reportId: string,
  decision: ModerationDecision,
  note?: string,
): Promise<void> {
  const { data, error } = await supabase.functions.invoke("moderate-videos", {
    body: { action: "resolve", reportId, decision, note: note ?? null },
  });
  if (error) throw error;
  if (data?.ok !== true) throw new Error("The report could not be resolved.");
}
