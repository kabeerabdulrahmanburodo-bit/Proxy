import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, Alert, FlatList, Modal, Pressable, RefreshControl, Text, TextInput, View,
} from "react-native";
import { router } from "expo-router";
import { useVideoPlayer, VideoView } from "expo-video";
import {
  getModerationAccess, getVideoModerationQueue, resolveVideoReport,
} from "../lib/moderation";
import type { ModerationDecision, ModerationQueueItem } from "../lib/moderation";

const purple = "#a78bfa";
const white = "#fafafa";
const muted = "#a1a1aa";
const panel = "#18181b";

function VideoPreview({ uri, onClose }: { uri: string; onClose: () => void }) {
  const player = useVideoPlayer(uri, instance => { instance.loop = false; });
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: "#000", justifyContent: "center", padding: 16 }}>
        <VideoView
          player={player}
          style={{ width: "100%", height: "72%" }}
          contentFit="contain"
          nativeControls
        />
        <Pressable onPress={onClose} style={{ alignSelf: "center", marginTop: 20, padding: 14 }}>
          <Text style={{ color: white, fontWeight: "900" }}>CLOSE PREVIEW</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

function reasonLabel(reason: string) {
  return reason.replace(/_/g, " ").toUpperCase();
}

export default function ModerationScreen() {
  const [checkingAccess, setCheckingAccess] = useState(true);
  const [isModerator, setIsModerator] = useState(false);
  const [accessError, setAccessError] = useState("");
  const [items, setItems] = useState<ModerationQueueItem[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [initialLoading, setInitialLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [queueError, setQueueError] = useState("");
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ uri: string; title: string } | null>(null);
  const [pendingResolution, setPendingResolution] = useState<{ item: ModerationQueueItem; decision: ModerationDecision } | null>(null);
  const [moderationNote, setModerationNote] = useState("");
  const loadingRef = useRef(false);

  const loadPage = useCallback(async (start: number, mode: "initial" | "refresh" | "more") => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    if (mode === "initial") setInitialLoading(true);
    else if (mode === "refresh") setRefreshing(true);
    else setLoadingMore(true);
    setQueueError("");
    try {
      const page = await getVideoModerationQueue(start, 20);
      setItems(current => {
        if (mode !== "more") return page.items;
        const byId = new Map<string, ModerationQueueItem>(current.map(item => [item.id, item] as const));
        page.items.forEach(item => byId.set(item.id, item));
        return [...byId.values()];
      });
      setOffset(page.nextOffset);
      setHasMore(page.hasMore);
    } catch (error) {
      setQueueError(error instanceof Error ? error.message : "The moderation queue is unavailable.");
    } finally {
      loadingRef.current = false;
      setInitialLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const allowed = await getModerationAccess();
        if (!active) return;
        setIsModerator(allowed);
        if (allowed) await loadPage(0, "initial");
      } catch (error) {
        if (active) setAccessError(error instanceof Error ? error.message : "Moderator access could not be checked.");
      } finally {
        if (active) setCheckingAccess(false);
      }
    })();
    return () => { active = false; };
  }, [loadPage]);

  function confirmResolution(item: ModerationQueueItem, decision: ModerationDecision) {
    setModerationNote("");
    setPendingResolution({ item, decision });
  }

  async function resolve(item: ModerationQueueItem, decision: ModerationDecision, note?: string): Promise<boolean> {
    if (resolvingId) return false;
    setResolvingId(item.id);
    try {
      await resolveVideoReport(item.id, decision, note);
      setItems(current => current.filter(row => row.id !== item.id));
      return true;
    } catch (error) {
      Alert.alert(
        "Moderation action",
        error instanceof Error ? error.message : "The report could not be resolved. Refresh the queue and try again.",
      );
      return false;
    } finally {
      setResolvingId(null);
    }
  }

  const renderItem = ({ item }: { item: ModerationQueueItem }) => (
    <View style={{ backgroundColor: panel, borderRadius: 18, padding: 16, marginHorizontal: 16, marginBottom: 14, borderWidth: 1, borderColor: "#3f3f46" }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={{ color: "#fda4af", fontSize: 11, fontWeight: "900", letterSpacing: 1 }}>{reasonLabel(item.reason)}</Text>
        <Text style={{ color: muted, fontSize: 10 }}>{new Date(item.created_at).toLocaleString()}</Text>
      </View>
      <Text style={{ color: white, fontSize: 14, fontWeight: "900", marginTop: 12 }}>
        @{item.video.creator?.username ?? "unknown creator"}
      </Text>
      <Text style={{ color: muted, fontSize: 11, marginTop: 4 }}>
        Current audience: {item.video.visibility}
      </Text>
      <Text style={{ color: white, fontSize: 13, lineHeight: 19, marginTop: 10 }}>
        {item.video.caption?.trim() || "No caption"}
      </Text>
      {item.details ? (
        <View style={{ backgroundColor: "#27272a", borderRadius: 10, padding: 12, marginTop: 10 }}>
          <Text style={{ color: muted, fontSize: 10, fontWeight: "900", marginBottom: 5 }}>REPORT DETAILS</Text>
          <Text style={{ color: white, fontSize: 12, lineHeight: 18 }}>{item.details}</Text>
        </View>
      ) : null}
      {item.video.playback_url ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setPreview({ uri: item.video.playback_url as string, title: "@" + (item.video.creator?.username ?? "creator") })}
          style={{ backgroundColor: "#302844", borderRadius: 11, padding: 12, marginTop: 12, alignItems: "center" }}
        >
          <Text style={{ color: purple, fontSize: 11, fontWeight: "900" }}>PLAY PRIVATE MODERATION PREVIEW</Text>
        </Pressable>
      ) : (
        <Text style={{ color: muted, fontSize: 11, marginTop: 12 }}>
          A preview is unavailable. Check the video's Storage object path and private bucket configuration.
        </Text>
      )}
      <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
        <Pressable
          accessibilityRole="button"
          disabled={resolvingId !== null}
          onPress={() => confirmResolution(item, "dismiss")}
          style={{ flex: 1, borderRadius: 11, borderWidth: 1, borderColor: "#52525b", padding: 12, alignItems: "center", opacity: resolvingId === item.id ? 0.5 : 1 }}
        >
          <Text style={{ color: white, fontSize: 10, fontWeight: "900" }}>
            {resolvingId === item.id ? "SAVING…" : "DISMISS"}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={resolvingId !== null}
          onPress={() => confirmResolution(item, "remove")}
          style={{ flex: 1, borderRadius: 11, backgroundColor: "#7f1d1d", padding: 12, alignItems: "center", opacity: resolvingId === item.id ? 0.5 : 1 }}
        >
          <Text style={{ color: white, fontSize: 10, fontWeight: "900" }}>
            {resolvingId === item.id ? "SAVING…" : "REMOVE FROM FEED"}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: "#09090b", paddingTop: 54 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 18, paddingBottom: 16 }}>
        <Pressable accessibilityRole="button" onPress={() => router.back()} style={{ padding: 8, marginRight: 8 }}>
          <Text style={{ color: purple, fontSize: 20, fontWeight: "900" }}>‹</Text>
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={{ color: purple, fontSize: 19, fontWeight: "900", letterSpacing: 2 }}>VIDEO MODERATION</Text>
          <Text style={{ color: muted, fontSize: 10, marginTop: 3 }}>PRIVATE REPORT REVIEW QUEUE</Text>
        </View>
        <Pressable onPress={() => void loadPage(0, "refresh")} disabled={!isModerator || refreshing}>
          <Text style={{ color: purple, fontSize: 11, fontWeight: "900" }}>REFRESH</Text>
        </Pressable>
      </View>

      {checkingAccess ? (
        <ActivityIndicator color={purple} style={{ marginTop: 60 }} />
      ) : accessError ? (
        <View style={{ padding: 24 }}>
          <Text style={{ color: "#fda4af", textAlign: "center", lineHeight: 20 }}>{accessError}</Text>
        </View>
      ) : !isModerator ? (
        <View style={{ padding: 28, marginTop: 60, alignItems: "center" }}>
          <Text style={{ color: white, fontSize: 17, fontWeight: "900" }}>Moderator access required</Text>
          <Text style={{ color: muted, textAlign: "center", lineHeight: 20, marginTop: 8 }}>
            This account is not assigned to the trusted moderation team.
          </Text>
        </View>
      ) : initialLoading ? (
        <ActivityIndicator color={purple} style={{ marginTop: 60 }} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={item => item.id}
          renderItem={renderItem}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadPage(0, "refresh")} tintColor={purple} />}
          onEndReached={() => { if (hasMore && !loadingMore) void loadPage(offset, "more"); }}
          onEndReachedThreshold={0.5}
          ListEmptyComponent={
            <View style={{ padding: 28, marginTop: 50, alignItems: "center" }}>
              <Text style={{ color: white, fontSize: 16, fontWeight: "900" }}>No pending reports</Text>
              <Text style={{ color: muted, marginTop: 7, textAlign: "center" }}>New reports will appear here when viewers flag a video.</Text>
            </View>
          }
          ListFooterComponent={
            loadingMore ? <ActivityIndicator color={purple} style={{ padding: 18 }} /> :
              queueError ? <Text style={{ color: "#fda4af", textAlign: "center", padding: 16 }}>{queueError}</Text> :
                hasMore ? <Pressable onPress={() => void loadPage(offset, "more")} style={{ padding: 18, alignItems: "center" }}><Text style={{ color: purple, fontWeight: "900" }}>LOAD MORE</Text></Pressable> : null
          }
          contentContainerStyle={{ paddingBottom: 30 }}
        />
      )}
      {queueError && !initialLoading ? (
        <Text style={{ color: "#fda4af", fontSize: 11, textAlign: "center", paddingHorizontal: 18, paddingBottom: 8 }}>{queueError}</Text>
      ) : null}
      {preview ? <VideoPreview uri={preview.uri} onClose={() => setPreview(null)} /> : null}
      <Modal
        visible={pendingResolution !== null}
        transparent
        animationType="fade"
        onRequestClose={() => { if (resolvingId === null) setPendingResolution(null); }}
      >
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.78)", justifyContent: "center", padding: 22 }}>
          <View style={{ backgroundColor: panel, borderRadius: 18, borderWidth: 1, borderColor: "#52525b", padding: 18 }}>
            <Text style={{ color: white, fontSize: 17, fontWeight: "900" }}>
              {pendingResolution?.decision === "remove" ? "Remove video from feed?" : "Dismiss this report?"}
            </Text>
            <Text style={{ color: muted, fontSize: 12, lineHeight: 18, marginTop: 8 }}>
              {pendingResolution?.decision === "remove"
                ? "The video will become Private. Its Storage object will not be deleted, and the creator retains owner access."
                : "The report will be dismissed without changing the video's visibility."}
            </Text>
            <Text style={{ color: white, fontSize: 11, fontWeight: "900", marginTop: 16, marginBottom: 7 }}>
              MODERATION NOTE (OPTIONAL)
            </Text>
            <TextInput
              value={moderationNote}
              onChangeText={value => setModerationNote(value.slice(0, 500))}
              placeholder="Record the reason for this decision…"
              placeholderTextColor={muted}
              multiline
              maxLength={500}
              accessibilityLabel="Optional moderation note"
              style={{ minHeight: 92, maxHeight: 150, color: white, backgroundColor: "#27272a", borderRadius: 10, padding: 12, textAlignVertical: "top", fontSize: 13 }}
            />
            <Text style={{ color: muted, fontSize: 10, textAlign: "right", marginTop: 5 }}>
              {moderationNote.length}/500
            </Text>
            <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
              <Pressable
                accessibilityRole="button"
                disabled={resolvingId !== null}
                onPress={() => setPendingResolution(null)}
                style={{ flex: 1, borderWidth: 1, borderColor: "#52525b", borderRadius: 10, padding: 13, alignItems: "center", opacity: resolvingId !== null ? 0.5 : 1 }}
              >
                <Text style={{ color: white, fontWeight: "900", fontSize: 11 }}>CANCEL</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={resolvingId !== null || pendingResolution === null}
                onPress={() => {
                  const pending = pendingResolution;
                  if (!pending || resolvingId !== null) return;
                  void resolve(pending.item, pending.decision, moderationNote.trim() || undefined).then(succeeded => {
                    if (succeeded) {
                      setPendingResolution(null);
                      setModerationNote("");
                    }
                  });
                }}
                style={{ flex: 1, backgroundColor: pendingResolution?.decision === "remove" ? "#7f1d1d" : "#302844", borderRadius: 10, padding: 13, alignItems: "center", opacity: resolvingId !== null ? 0.5 : 1 }}
              >
                <Text style={{ color: white, fontWeight: "900", fontSize: 11 }}>
                  {resolvingId !== null ? "SAVING…" : pendingResolution?.decision === "remove" ? "CONFIRM REMOVAL" : "CONFIRM DISMISSAL"}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
