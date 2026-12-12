import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Dimensions, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useRouter } from 'expo-router';
import { addVideoComment, blockUser, deleteVideoComment, getVideoComments, getVideoFeed, getVideoPlaybackUrl, recordVideoView, reportVideo, setVideoLike, subscribeToVideoComments, VIDEO_FEED_MAX_OFFSET, VIDEO_FEED_PAGE_SIZE } from '../../lib/social';
import type { VideoComment, VideoPost, VideoReportReason } from '../../lib/types';

const purple = '#a78bfa', white = '#fafafa', muted = '#a1a1aa';
const CARD_HEIGHT = Dimensions.get('window').height - 142;

function formatLikeCount(value: number) {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return (value / 1000).toFixed(value < 10_000 ? 1 : 0) + 'K';
  return (value / 1_000_000).toFixed(value < 10_000_000 ? 1 : 0) + 'M';
}

function mergeVideoComments(...groups: VideoComment[][]): VideoComment[] {
  const byId = new Map<string, VideoComment>();
  groups.flat().forEach(comment => byId.set(comment.id, comment));
  return [...byId.values()].sort((a, b) =>
    a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  );
}

function VideoCard({
  post, active, onOptions, onLike, onComments, likeBusy,
}: {
  post: VideoPost;
  active: boolean;
  onOptions: () => void;
  onLike: () => void;
  onComments: () => void;
  likeBusy: boolean;
}) {
  const player = useVideoPlayer(null, instance => { instance.loop = true; });
  const [playbackReady, setPlaybackReady] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [playbackAttempt, setPlaybackAttempt] = useState(0);
  const [muted, setMuted] = useState(true);

  useEffect(() => {
    player.muted = muted;
  }, [muted, player]);

  // Player state changes are asynchronous. Do not hide the loading state just
  // because a signed URL was assigned; wait until expo-video can actually play.
  useEffect(() => {
    if (!active) return;
    const subscription = player.addListener('statusChange', ({ status }) => {
      if (status === 'readyToPlay') {
        setPlaybackReady(true);
        setPlaybackError(null);
      } else if (status === 'loading') {
        setPlaybackReady(false);
      } else if (status === 'error') {
        setPlaybackReady(false);
        setPlaybackError('This video could not be played. Check your connection and try again.');
      }
    });
    return () => subscription.remove();
  }, [active, player]);

  useEffect(() => {
    let cancelled = false;
    if (!active) {
      player.pause();
      setPlaybackReady(false);
      setPlaybackError(null);
      return () => { cancelled = true; };
    }

    setPlaybackReady(false);
    setPlaybackError(null);
    void (async () => {
      try {
        // Sign on activation rather than when the whole feed is fetched. Returning
        // to a card therefore gets a fresh five-minute URL after a previous one expires.
        const signedUrl = await getVideoPlaybackUrl(post);
        if (cancelled) return;
        await player.replaceAsync(signedUrl);
        if (cancelled) return;
        player.play();
        if (player.status === 'readyToPlay') setPlaybackReady(true);
      } catch {
        if (cancelled) return;
        setPlaybackError('This video could not be opened. Check your connection and try again.');
      }
    })();

    return () => {
      cancelled = true;
      player.pause();
    };
  }, [active, player, post.id, post.user_id, post.video_url, playbackAttempt]);

  useEffect(() => {
    if (!active) return;
    let watched = 0;
    let foreground = AppState.currentState === 'active';
    let lastSample = Date.now();
    const appStateSubscription = AppState.addEventListener('change', state => {
      // Do not attribute time spent backgrounded (or time while the OS suspends
      // JavaScript) to a video view. Reset the clock on every transition.
      foreground = state === 'active';
      lastSample = Date.now();
      // Explicitly stop native playback when the app leaves the foreground.
      // Resume only this still-active card after returning; the feed's viewability
      // handler remains responsible for switching players when the user scrolls.
      if (!foreground) {
        player.pause();
      } else if (player.status === 'readyToPlay') {
        player.play();
      }
    });
    const completionSubscription = player.addListener('playToEnd', () => {
      // The player loops, so use the native end event instead of guessing from
      // currentTime inside a five-second polling window.
      const finalSeconds = Math.floor(watched);
      watched -= finalSeconds;
      void recordVideoView(post.id, finalSeconds, true);
    });
    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = Math.min((now - lastSample) / 1000, 6);
      lastSample = now;
      if (foreground && player.playing) watched += elapsed;
      if (watched >= 5) {
        const batch = Math.floor(watched);
        watched -= batch;
        void recordVideoView(post.id, batch, false);
      }
    }, 5000);
    return () => {
      clearInterval(timer);
      appStateSubscription.remove();
      completionSubscription.remove();
      if (watched > 0) void recordVideoView(post.id, watched, false);
    };
  }, [active, player, post.id]);

  return (
    <View style={{ height: CARD_HEIGHT, backgroundColor: '#18181b', borderRadius: 18, overflow: 'hidden', marginBottom: 12 }}>
      <VideoView player={player} style={{ width: '100%', height: '100%' }} contentFit="cover" nativeControls={false} />
      {active && !playbackReady && !playbackError ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator color={purple} size="large" />
        </View>
      ) : null}
      {active && playbackError ? (
        <View style={{ position: 'absolute', left: 24, right: 24, top: '40%', alignItems: 'center', padding: 16, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.82)' }}>
          <Text style={{ color: white, textAlign: 'center', fontSize: 12, lineHeight: 18 }}>{playbackError}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry video playback"
            onPress={() => setPlaybackAttempt(attempt => attempt + 1)}
            style={{ marginTop: 14, paddingHorizontal: 18, paddingVertical: 10, borderRadius: 20, backgroundColor: purple }}
          >
            <Text style={{ color: '#181024', fontSize: 11, fontWeight: '900' }}>RETRY PLAYBACK</Text>
          </Pressable>
        </View>
      ) : null}
      <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: 20, paddingTop: 70, backgroundColor: 'rgba(0,0,0,0.28)' }}>
        <Text style={{ color: white, fontWeight: '900', fontSize: 16 }}>@{post.profiles?.username ?? 'creator'}</Text>
        {!!post.caption && <Text style={{ color: white, marginTop: 7, lineHeight: 21 }}>{post.caption}</Text>}
      </View>
      <View pointerEvents="none" style={{ position: 'absolute', top: 16, left: 16, backgroundColor: 'rgba(0,0,0,0.5)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 20 }}>
        <Text style={{ color: white, fontSize: 11, fontWeight: '800' }}>PROXY VIDEO</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={muted ? 'Unmute video' : 'Mute video'}
        accessibilityState={{ selected: !muted }}
        onPress={() => setMuted(value => !value)}
        hitSlop={10}
        style={{ position: 'absolute', left: 16, bottom: 30, minWidth: 46, height: 42, paddingHorizontal: 12, borderRadius: 21, backgroundColor: 'rgba(0,0,0,0.62)', alignItems: 'center', justifyContent: 'center' }}
      >
        <Text style={{ color: white, fontSize: 12, fontWeight: '900' }}>{muted ? 'UNMUTE' : 'MUTE'}</Text>
      </Pressable>
      <View style={{ position: 'absolute', right: 14, bottom: 104, alignItems: 'center' }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={post.viewer_liked ? 'Unlike video' : 'Like video'}
          accessibilityState={{ selected: post.viewer_liked === true, disabled: likeBusy }}
          onPress={onLike}
          disabled={likeBusy}
          hitSlop={10}
          style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', opacity: likeBusy ? 0.55 : 1 }}
        >
          <Text style={{ color: post.viewer_liked ? '#fb7185' : white, fontSize: 30, fontWeight: '900' }}>
            {post.viewer_liked ? '♥' : '♡'}
          </Text>
        </Pressable>
        <Text style={{ color: white, fontSize: 11, fontWeight: '900', marginTop: 4 }}>
          {formatLikeCount(post.likes_count ?? 0)}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="View video comments"
        onPress={onComments}
        hitSlop={10}
        style={{ position: 'absolute', right: 14, bottom: 34, width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}
      >
        <Text style={{ color: white, fontSize: 22 }}>💬</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Video safety options"
        onPress={onOptions}
        hitSlop={8}
        style={{ position: 'absolute', top: 12, right: 12, width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(0,0,0,0.62)', alignItems: 'center', justifyContent: 'center' }}
      >
        <Text style={{ color: white, fontSize: 22, fontWeight: '900', lineHeight: 24 }}>•••</Text>
      </Pressable>
    </View>
  );
}

export default function Feed() {
  const router = useRouter();
  const [posts, setPosts] = useState<VideoPost[]>([]);
  const [busy, setBusy] = useState(true);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const loadingMoreRef = useRef(false);
  const feedOffsetRef = useRef(0);
  const feedRequestVersionRef = useRef(0);
  const [reportingPost, setReportingPost] = useState<VideoPost | null>(null);
  const [reportReason, setReportReason] = useState<VideoReportReason | null>(null);
  const [reportDetails, setReportDetails] = useState('');
  const [reportBusy, setReportBusy] = useState(false);
  const [likingIds, setLikingIds] = useState<string[]>([]);
  const likingIdsRef = useRef(new Set<string>());
  const [commentsPost, setCommentsPost] = useState<VideoPost | null>(null);
  const [videoComments, setVideoComments] = useState<VideoComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [loadingOlderComments, setLoadingOlderComments] = useState(false);
  const [hasMoreComments, setHasMoreComments] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);
  const commentsRequestRef = useRef(0);

  const load = useCallback(async (refresh = false) => {
    const requestVersion = ++feedRequestVersionRef.current;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setLoadMoreError(false);
    if (refresh) setRefreshing(true); else setBusy(true);
    try {
      const page = await getVideoFeed(VIDEO_FEED_PAGE_SIZE, 0);
      if (requestVersion !== feedRequestVersionRef.current) return;
      setPosts(page);
      feedOffsetRef.current = page.length;
      setHasMore(page.length === VIDEO_FEED_PAGE_SIZE && feedOffsetRef.current < VIDEO_FEED_MAX_OFFSET);
      setActiveId(null);
    } catch (error) {
      if (requestVersion === feedRequestVersionRef.current) {
        if (!refresh) setHasMore(false);
        Alert.alert('Feed', error instanceof Error ? error.message : 'Could not load videos.');
      }
    } finally {
      if (requestVersion === feedRequestVersionRef.current) {
        setBusy(false);
        setRefreshing(false);
      }
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const videoId = commentsPost?.id;
    if (!videoId) return;
    let active = true;
    const unsubscribe = subscribeToVideoComments(
      videoId,
      comment => {
        if (!active) return;
        setVideoComments(current => mergeVideoComments(current, [comment]));
      },
      error => {
        if (active) console.warn('Live video comments are unavailable:', error.message);
      },
      () => {
        // Refresh after the channel is subscribed so inserts between the initial
        // query and Realtime connection are not missed. Reconnects refresh too.
        void getVideoComments(videoId)
          .then(comments => {
            if (!active) return;
            setVideoComments(current => mergeVideoComments(current, comments));
            setHasMoreComments(comments.length === 50);
          })
          .catch(error => {
            if (active) console.warn('Could not refresh live video comments:', error);
          });
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [commentsPost?.id]);

  const loadMore = useCallback(async () => {
    if (busy || refreshing || !hasMore || loadingMoreRef.current) return;
    const offset = feedOffsetRef.current;
    if (offset >= VIDEO_FEED_MAX_OFFSET) {
      setHasMore(false);
      return;
    }

    const requestVersion = feedRequestVersionRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(false);
    try {
      const page = await getVideoFeed(VIDEO_FEED_PAGE_SIZE, offset);
      if (requestVersion !== feedRequestVersionRef.current) return;
      feedOffsetRef.current = Math.min(VIDEO_FEED_MAX_OFFSET, offset + page.length);
      const existingIds = new Set(posts.map(post => post.id));
      const uniquePage = page.filter(post => !existingIds.has(post.id));
      setPosts(current => {
        const currentIds = new Set(current.map(post => post.id));
        return [...current, ...uniquePage.filter(post => !currentIds.has(post.id))];
      });
      setHasMore(
        page.length === VIDEO_FEED_PAGE_SIZE &&
        feedOffsetRef.current < VIDEO_FEED_MAX_OFFSET
      );
    } catch {
      if (requestVersion === feedRequestVersionRef.current) setLoadMoreError(true);
    } finally {
      loadingMoreRef.current = false;
      if (requestVersion === feedRequestVersionRef.current) setLoadingMore(false);
    }
  }, [busy, refreshing, hasMore, posts]);

  const toggleVideoLike = useCallback(async (post: VideoPost) => {
    if (likingIdsRef.current.has(post.id)) return;
    likingIdsRef.current.add(post.id);
    setLikingIds(current => [...current, post.id]);

    const previousLiked = post.viewer_liked === true;
    const previousCount = post.likes_count ?? 0;
    const nextLiked = !previousLiked;
    setPosts(current => current.map(item => item.id === post.id ? {
      ...item,
      viewer_liked: nextLiked,
      likes_count: Math.max(0, previousCount + (nextLiked ? 1 : -1)),
    } : item));

    try {
      await setVideoLike(post.id, nextLiked);
    } catch (error) {
      setPosts(current => current.map(item => item.id === post.id ? {
        ...item,
        viewer_liked: previousLiked,
        likes_count: previousCount,
      } : item));
      Alert.alert('Like video', error instanceof Error ? error.message : 'Could not update your like.');
    } finally {
      likingIdsRef.current.delete(post.id);
      setLikingIds(current => current.filter(id => id !== post.id));
    }
  }, []);

  async function openComments(post: VideoPost) {
    const requestId = ++commentsRequestRef.current;
    setCommentsPost(post);
    setVideoComments([]);
    setCommentDraft('');
    setCommentsError(null);
    setCommentsLoading(true);
    try {
      const comments = await getVideoComments(post.id);
      if (requestId === commentsRequestRef.current) {
        setVideoComments(current => mergeVideoComments(current, comments));
        setHasMoreComments(comments.length === 50);
      }
    } catch (error) {
      if (requestId === commentsRequestRef.current) {
        setCommentsError(error instanceof Error ? error.message : 'Could not load comments.');
      }
    } finally {
      if (requestId === commentsRequestRef.current) setCommentsLoading(false);
    }
  }

  function closeComments() {
    commentsRequestRef.current += 1;
    setCommentsPost(null);
    setVideoComments([]);
    setHasMoreComments(false);
    setCommentsError(null);
    setCommentDraft('');
  }

  async function loadOlderComments() {
    if (!commentsPost || !hasMoreComments || loadingOlderComments || videoComments.length === 0) return;
    const oldest = videoComments[0];
    setLoadingOlderComments(true);
    try {
      const older = await getVideoComments(commentsPost.id, {
        id: oldest.id,
        created_at: oldest.created_at,
      });
      setVideoComments(current => mergeVideoComments(older, current));
      setHasMoreComments(older.length === 50);
    } catch (error) {
      Alert.alert('Load comments', error instanceof Error ? error.message : 'Could not load older comments.');
    } finally {
      setLoadingOlderComments(false);
    }
  }

  async function submitComment() {
    if (!commentsPost || commentBusy) return;
    const body = commentDraft.trim();
    if (!body) return;
    if (body.length > 1000) {
      Alert.alert('Comment', 'Comments must be 1,000 characters or fewer.');
      return;
    }
    setCommentBusy(true);
    try {
      const comment = await addVideoComment(commentsPost.id, body);
      setVideoComments(current => mergeVideoComments(current, [comment]));
      setCommentDraft('');
    } catch (error) {
      Alert.alert('Post comment', error instanceof Error ? error.message : 'Could not post your comment.');
    } finally {
      setCommentBusy(false);
    }
  }

  function confirmDeleteComment(comment: VideoComment) {
    if (!comment.is_mine || deletingCommentId) return;
    Alert.alert('Delete comment?', 'This comment will be removed from the video.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setDeletingCommentId(comment.id);
            try {
              await deleteVideoComment(comment.id);
              setVideoComments(current => current.filter(item => item.id !== comment.id));
            } catch (error) {
              Alert.alert('Delete comment', error instanceof Error ? error.message : 'Could not delete this comment.');
            } finally {
              setDeletingCommentId(null);
            }
          })();
        },
      },
    ]);
  }

  function openVideoOptions(post: VideoPost) {
    Alert.alert('Video options', '@' + (post.profiles?.username ?? 'creator'), [
      { text: 'Report video', onPress: () => {
        setReportReason(null);
        setReportDetails('');
        setReportingPost(post);
      } },
      { text: 'Block creator', style: 'destructive', onPress: () => confirmBlock(post) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  function confirmBlock(post: VideoPost) {
    const username = post.profiles?.username ?? 'this creator';
    Alert.alert(
      'Block @' + username + '?',
      'You will no longer see each other’s videos or stories, and existing follows will be removed. Existing chats are not deleted.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block creator',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              try {
                await blockUser(post.user_id);
                setPosts(current => current.filter(item => item.user_id !== post.user_id));
                setActiveId(current => current && posts.find(item => item.id === current)?.user_id === post.user_id ? null : current);
                Alert.alert('Creator blocked', '@' + username + ' has been hidden from both feeds.');
              } catch (error) {
                Alert.alert('Block creator', error instanceof Error ? error.message : 'Could not block this creator.');
              }
            })();
          },
        },
      ],
    );
  }

  async function submitVideoReport() {
    if (!reportingPost || !reportReason || reportBusy) return;
    setReportBusy(true);
    try {
      await reportVideo(reportingPost.id, reportReason, reportDetails.trim() || undefined);
      setReportingPost(null);
      setReportReason(null);
      setReportDetails('');
      Alert.alert('Report received', 'Thanks for helping keep PROXY safe. This report is private.');
    } catch (error) {
      Alert.alert('Report video', error instanceof Error ? error.message : 'Could not submit this report.');
    } finally {
      setReportBusy(false);
    }
  }

  const reportReasons: Array<{ value: VideoReportReason; label: string }> = [
    { value: 'spam', label: 'Spam or misleading content' },
    { value: 'harassment', label: 'Harassment or bullying' },
    { value: 'hate', label: 'Hateful conduct' },
    { value: 'nudity', label: 'Nudity or sexual content' },
    { value: 'violence', label: 'Violence or dangerous acts' },
    { value: 'copyright', label: 'Copyright infringement' },
    { value: 'other', label: 'Something else' },
  ];


  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: Array<{ item: VideoPost; isViewable: boolean }> }) => {
    const visible = viewableItems.find(item => item.isViewable);
    setActiveId(visible?.item.id ?? null);
  }).current;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 75 }).current;

  return (
    <View style={{ flex: 1, backgroundColor: '#09090b', paddingTop: 52 }}>
      <View style={{ paddingHorizontal: 20, paddingBottom: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <View>
          <Text style={{ color: purple, fontSize: 22, fontWeight: '900', letterSpacing: 4 }}>PROXY</Text>
          <Text style={{ color: muted, fontSize: 10, letterSpacing: 2, marginTop: 2 }}>DISCOVER YOUR NEXT LOOP</Text>
        </View>
        <Pressable onPress={() => router.push('/publish')} style={{ backgroundColor: purple, paddingHorizontal: 16, paddingVertical: 11, borderRadius: 22 }}>
          <Text style={{ color: '#181024', fontWeight: '900' }}>＋ POST</Text>
        </Pressable>
      </View>
      {busy ? <ActivityIndicator color={purple} style={{ marginTop: 60 }} /> :
        <FlatList
          data={posts}
          keyExtractor={post => post.id}
          pagingEnabled
          initialNumToRender={2}
          maxToRenderPerBatch={2}
          windowSize={3}
          snapToAlignment="start"
          decelerationRate="fast"
          viewabilityConfig={viewabilityConfig}
          onViewableItemsChanged={onViewableItemsChanged}
          onEndReached={() => void loadMore()}
          onEndReachedThreshold={0.65}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={purple} />}
          contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12 }}
          ListFooterComponent={loadingMore ? (
            <ActivityIndicator color={purple} style={{ paddingVertical: 20 }} />
          ) : loadMoreError ? (
            <Pressable onPress={() => void loadMore()} style={{ alignItems: 'center', padding: 18 }}>
              <Text style={{ color: purple, fontWeight: '800' }}>COULD NOT LOAD MORE · TAP TO RETRY</Text>
            </Pressable>
          ) : null}
          ListEmptyComponent={<View style={{ padding: 28, marginTop: 70, alignItems: 'center' }}>
            <Text style={{ color: white, fontSize: 20, fontWeight: '800' }}>Your feed starts here.</Text>
            <Text style={{ color: muted, textAlign: 'center', lineHeight: 22, marginTop: 8 }}>Post the first video or follow creators to fill your For You feed.</Text>
            <Pressable onPress={() => router.push('/publish')} style={{ marginTop: 20, backgroundColor: purple, padding: 14, borderRadius: 14 }}>
              <Text style={{ color: '#181024', fontWeight: '900' }}>UPLOAD A VIDEO</Text>
            </Pressable>
          </View>}
          renderItem={({ item }) => <VideoCard post={item} active={activeId === item.id && commentsPost === null && reportingPost === null} onOptions={() => openVideoOptions(item)} onLike={() => void toggleVideoLike(item)} onComments={() => void openComments(item)} likeBusy={likingIds.includes(item.id)} />}
        />
      }
      <Modal
        transparent
        animationType="fade"
        visible={reportingPost !== null}
        onRequestClose={() => {
          if (reportBusy) return;
          setReportingPost(null);
          setReportReason(null);
          setReportDetails('');
        }}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.78)', justifyContent: 'center', padding: 22 }}>
          <View style={{ backgroundColor: '#18181b', borderRadius: 20, padding: 20, borderWidth: 1, borderColor: '#3f3f46' }}>
            <Text style={{ color: white, fontSize: 18, fontWeight: '900' }}>Report this video</Text>
            <Text style={{ color: muted, fontSize: 12, lineHeight: 18, marginTop: 6, marginBottom: 12 }}>
              Choose the reason that best describes the issue. Reports are private.
            </Text>
            {reportReasons.map(reason => {
              const selected = reportReason === reason.value;
              return (
                <Pressable
                  key={reason.value}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected, disabled: reportBusy }}
                  disabled={reportBusy}
                  onPress={() => setReportReason(reason.value)}
                  style={{ paddingVertical: 12, paddingHorizontal: 10, borderBottomWidth: 1, borderBottomColor: '#303036', backgroundColor: selected ? '#302844' : 'transparent', opacity: reportBusy ? 0.55 : 1 }}
                >
                  <Text style={{ color: selected ? purple : white, fontSize: 13, fontWeight: selected ? '900' : '700' }}>{reason.label}</Text>
                </Pressable>
              );
            })}
            {reportReason ? (
              <>
                <TextInput
                  value={reportDetails}
                  onChangeText={setReportDetails}
                  editable={!reportBusy}
                  maxLength={500}
                  multiline
                  placeholder="Add details (optional)…"
                  placeholderTextColor="#71717a"
                  accessibilityLabel="Optional report details"
                  style={{ color: white, minHeight: 84, maxHeight: 140, textAlignVertical: 'top', borderRadius: 12, borderWidth: 1, borderColor: '#3f3f46', padding: 12, marginTop: 14, fontSize: 12 }}
                />
                <Text style={{ color: muted, textAlign: 'right', fontSize: 10, marginTop: 5 }}>{reportDetails.length}/500</Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={reportBusy}
                  onPress={() => void submitVideoReport()}
                  style={{ backgroundColor: purple, borderRadius: 12, padding: 14, alignItems: 'center', marginTop: 12, opacity: reportBusy ? 0.55 : 1 }}
                >
                  <Text style={{ color: '#181024', fontWeight: '900' }}>{reportBusy ? 'SUBMITTING…' : 'SUBMIT PRIVATE REPORT'}</Text>
                </Pressable>
              </>
            ) : null}
            <Pressable
              disabled={reportBusy}
              onPress={() => {
                setReportingPost(null);
                setReportReason(null);
                setReportDetails('');
              }}
              style={{ alignItems: 'center', paddingTop: 16 }}
            >
              <Text style={{ color: purple, fontWeight: '900' }}>{reportBusy ? 'SUBMITTING…' : 'CANCEL'}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
      <Modal
        transparent
        animationType="slide"
        visible={commentsPost !== null}
        onRequestClose={closeComments}
      >
        <KeyboardAvoidingView
          style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.72)' }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={{ height: '82%', backgroundColor: '#18181b', borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, borderColor: '#3f3f46', overflow: 'hidden' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#303036' }}>
              <View>
                <Text style={{ color: white, fontSize: 17, fontWeight: '900' }}>Comments</Text>
                <Text style={{ color: muted, fontSize: 11, marginTop: 3 }}>@{commentsPost?.profiles?.username ?? 'creator'} · live updates</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Close comments" onPress={closeComments} hitSlop={12} style={{ padding: 8 }}>
                <Text style={{ color: muted, fontSize: 22, fontWeight: '800' }}>×</Text>
              </Pressable>
            </View>
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{ padding: 18, flexGrow: 1 }}
              keyboardShouldPersistTaps="handled"
            >
              {commentsLoading ? (
                <ActivityIndicator color={purple} style={{ marginTop: 28 }} />
              ) : commentsError ? (
                <View style={{ alignItems: 'center', paddingTop: 28 }}>
                  <Text style={{ color: muted, textAlign: 'center', lineHeight: 20 }}>{commentsError}</Text>
                  <Pressable onPress={() => { if (commentsPost) void openComments(commentsPost); }} style={{ padding: 14 }}>
                    <Text style={{ color: purple, fontWeight: '900' }}>TRY AGAIN</Text>
                  </Pressable>
                </View>
              ) : (
                <>
                  {hasMoreComments ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={loadingOlderComments}
                      onPress={() => void loadOlderComments()}
                      style={{ alignItems: 'center', paddingVertical: 14, opacity: loadingOlderComments ? 0.55 : 1 }}
                    >
                      {loadingOlderComments
                        ? <ActivityIndicator color={purple} />
                        : <Text style={{ color: purple, fontSize: 11, fontWeight: '900' }}>LOAD OLDER COMMENTS</Text>}
                    </Pressable>
                  ) : null}
                  {videoComments.length === 0 ? (
                    <View style={{ alignItems: 'center', paddingTop: 36 }}>
                  <Text style={{ color: white, fontSize: 15, fontWeight: '800' }}>Start the conversation</Text>
                  <Text style={{ color: muted, marginTop: 7, textAlign: 'center' }}>Be the first to comment on this video.</Text>
                </View>
              ) : videoComments.map(comment => (
                <View key={comment.id} style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#303036' }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Text style={{ color: purple, fontSize: 12, fontWeight: '900' }}>@{comment.profiles?.username ?? 'proxy user'}</Text>
                    {comment.is_mine ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Delete your comment"
                        disabled={deletingCommentId === comment.id}
                        onPress={() => confirmDeleteComment(comment)}
                        hitSlop={8}
                      >
                        <Text style={{ color: '#fca5a5', fontSize: 10, fontWeight: '900' }}>{deletingCommentId === comment.id ? 'DELETING…' : 'DELETE'}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                  <Text style={{ color: white, fontSize: 13, lineHeight: 20, marginTop: 6 }}>{comment.body}</Text>
                  <Text style={{ color: muted, fontSize: 10, marginTop: 6 }}>{new Date(comment.created_at).toLocaleString()}</Text>
                </View>
              ))}
                </>
              )}
            </ScrollView>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', padding: 14, borderTopWidth: 1, borderTopColor: '#303036', gap: 10 }}>
              <TextInput
                value={commentDraft}
                onChangeText={setCommentDraft}
                editable={!commentBusy}
                maxLength={1000}
                multiline
                placeholder="Write a comment…"
                placeholderTextColor="#71717a"
                accessibilityLabel="Write a comment"
                style={{ flex: 1, maxHeight: 100, minHeight: 42, color: white, backgroundColor: '#27272a', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10, fontSize: 13, textAlignVertical: 'top' }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Post comment"
                disabled={commentBusy || !commentDraft.trim() || !commentsPost}
                onPress={() => void submitComment()}
                style={{ backgroundColor: purple, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 13, opacity: commentBusy || !commentDraft.trim() ? 0.5 : 1 }}
              >
                <Text style={{ color: '#181024', fontSize: 11, fontWeight: '900' }}>{commentBusy ? '…' : 'POST'}</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}
