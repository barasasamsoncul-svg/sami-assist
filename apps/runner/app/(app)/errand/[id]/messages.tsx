import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Notifications from "expo-notifications";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { apiRequest } from "@/api";
import * as Clipboard from "expo-clipboard";
import { useRunnerTheme } from "@/theme";
import { useRunnerCallMiniPlayer } from "@/features/runner-voice-calls/runner-call-mini-player-state";

type SenderType = "customer" | "runner";

type ConversationProfile = {
  id: string | null;
  name: string;
  phone?: string | null;
  rating?: number | null;
  avatarUrl: string | null;
};

type ConversationMessage = {
  id: string;
  senderType: SenderType;
  senderRef: string;
  senderName: string;
  message: string;
  createdAt: string;
  readAt: string | null;
};

type ConversationResponse = {
  conversation: {
    customer: ConversationProfile;
    runner: ConversationProfile;
  };
  messages: ConversationMessage[];
  unreadCount: number;
};

function readableError(cause: unknown, fallback: string) {
  return cause instanceof Error && cause.message.trim()
    ? cause.message
    : fallback;
}

const CONVERSATION_UNAVAILABLE_ERROR =
  "We couldn't open this conversation right now.";

function isConversationUnavailable(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    cause.message === CONVERSATION_UNAVAILABLE_ERROR
  );
}

function formatMessageTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleTimeString("en-KE", {
    hour: "numeric",
    minute: "2-digit",
  });
}

type MessageTextPart = {
  text: string;
  phoneNumber?: string;
};

function splitMessageText(message: string): MessageTextPart[] {
  const phonePattern =
    /(^|[^\d])(\+?254[\s().-]*(?:7\d{2}|1\d{2})[\s().-]*\d{3}[\s().-]*\d{3}|0(?:7\d{2}|1\d{2})[\s().-]*\d{3}[\s().-]*\d{3})(?!\d)/g;

  const parts: MessageTextPart[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = phonePattern.exec(message)) !== null) {
    const prefix = match[1] ?? "";
    const rawPhone = match[2] ?? "";
    const phoneStart = match.index + prefix.length;
    const phoneEnd = phoneStart + rawPhone.length;

    if (phoneStart > cursor) {
      parts.push({ text: message.slice(cursor, phoneStart) });
    }

    const digits = rawPhone.replace(/\D/g, "");

    const phoneNumber = digits.startsWith("0")
      ? `+254${digits.slice(1)}`
      : digits.startsWith("254")
        ? `+${digits}`
        : "";

    parts.push({ text: rawPhone, phoneNumber });
    cursor = phoneEnd;
  }

  if (cursor < message.length) {
    parts.push({ text: message.slice(cursor) });
  }

  return parts.length > 0 ? parts : [{ text: message }];
}

function getMessageDayKey(value: string): string | null {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return null;

  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function isSameMessageDay(first: string, second: string): boolean {
  const firstKey = getMessageDayKey(first);
  const secondKey = getMessageDayKey(second);

  return firstKey !== null && firstKey === secondKey;
}

function formatMessageDate(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "";

  const today = new Date();
  const todayDate = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const messageDate = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  );

  const difference = Math.round(
    (todayDate.getTime() - messageDate.getTime()) / 86400000,
  );

  if (difference === 0) return "Today";
  if (difference === 1) return "Yesterday";

  return date.toLocaleDateString("en-KE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export default function RunnerErrandMessagesScreen() {
  const params = useLocalSearchParams<{
    id?: string | string[];
  }>();

  const jobId = Array.isArray(params.id) ? params.id[0] : params.id;
  const insets = useSafeAreaInsets();
  const { colors, mode, showOverlay } = useRunnerTheme();
  const activeCallPlayer = useRunnerCallMiniPlayer();

  const [conversation, setConversation] =
    useState<ConversationResponse["conversation"] | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [draft, setDraft] = useState("");
    const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [conversationUnavailable, setConversationUnavailable] =
    useState(false);
  const [callOptionsOpen, setCallOptionsOpen] = useState(false);

  const listRef = useRef<FlatList<ConversationMessage>>(null);
  const requestInFlightRef = useRef(false);
  const pendingMessageSubmissionRef = useRef<{ message: string; id: string } | null>(null);
  const nearBottomRef = useRef(true);
  const isDark = mode === "dark";

  const endpoint = useMemo(
    () => jobId
      ? `/api/runner/jobs/${encodeURIComponent(jobId)}/messages`
      : null,
    [jobId],
  );

const loadConversation = useCallback(
  async (silent = false) => {
    if (conversationUnavailable) return;

    if (!endpoint) {
      setLoading(false);
      showOverlay({
        type: "error",
        title: "Conversation unavailable",
        message: "This errand does not have a valid conversation reference.",
        primaryAction: {
          label: "Go back",
          onClick: () => router.back(),
        },
      });
      return;
    }

    if (requestInFlightRef.current) return;

    requestInFlightRef.current = true;

    if (!silent) setLoading(true);

    try {
      let nextMessages: ConversationMessage[];
      let unreadCount = 0;

      if (silent) {
        const result = await apiRequest<{
          messages: ConversationMessage[];
          unreadCount: number;
        }>(`${endpoint}?view=messages`);

        nextMessages = Array.isArray(result.messages)
          ? result.messages
          : [];

        unreadCount = Number(result.unreadCount ?? 0);
      } else {
        const result = await apiRequest<ConversationResponse>(endpoint);

        setConversation(result.conversation);

        nextMessages = Array.isArray(result.messages)
          ? result.messages
          : [];

        unreadCount = Number(result.unreadCount ?? 0);
      }

      setMessages((current) => {
        const pendingMessages = current.filter((item) => item.id.startsWith("pending-"));
        return [...nextMessages, ...pendingMessages];
      });

      if (unreadCount > 0) {
        try {
          await apiRequest(endpoint, {
            method: "POST",
            body: { action: "mark_read" },
          });
        } catch (cause) {
          if (isConversationUnavailable(cause)) {
            throw cause;
          }

          console.warn(
            "[SaMi Runner Messages] Read receipt update failed.",
            cause instanceof Error ? cause.message : "Unknown error",
          );
        }
      }
    } catch (cause) {
      if (isConversationUnavailable(cause)) {
        setConversationUnavailable(true);
        setConversation(null);
        setMessages([]);
        setDraft("");
        setCallOptionsOpen(false);
      } else if (!silent) {
        showOverlay({
          type: "error",
          title: "Unable to load messages",
          message: readableError(
            cause,
            "Messages could not be loaded. Please try again.",
          ),
          primaryAction: {
            label: "Try again",
            onClick: () => void loadConversation(false),
          },
          secondaryAction: {
            label: "Close",
          },
        });
      }
    } finally {
      requestInFlightRef.current = false;

      if (!silent) setLoading(false);
    }
  },
  [endpoint, showOverlay, conversationUnavailable],
);

useEffect(() => {
  if (conversationUnavailable) return;

  void loadConversation(false);

  const poll = setInterval(() => {
    void loadConversation(true);
  }, 4000);

  const pushSubscription =
    Notifications.addNotificationReceivedListener(
      (notification) => {
        const data = notification.request.content.data;

        if (
          data?.type !== "errand_message" ||
          typeof data.jobId !== "string" ||
          data.jobId !== jobId
        ) {
          return;
        }

        void loadConversation(true);
      },
    );

  return () => {
    clearInterval(poll);
    pushSubscription.remove();
  };
}, [loadConversation, conversationUnavailable, jobId]);

  useEffect(() => {
    if (messages.length === 0 || !nearBottomRef.current) return;
    requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
  }, [messages.length]);

  useEffect(() => {
    const subscription = Keyboard.addListener("keyboardDidShow", () => {
      if (!nearBottomRef.current) return;
      requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
    });
    return () => subscription.remove();
  }, []);

  const sendMessage = useCallback(async () => {
    const message = draft.trim();

    if (
      conversationUnavailable ||
      !endpoint ||
      !message ||
      sending
    ) {
      return;
    }

    let submission = pendingMessageSubmissionRef.current;
    if (!submission || submission.message !== message) {
      submission = {
        message,
        id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`,
      };
      pendingMessageSubmissionRef.current = submission;
    }
    const clientMessageId = submission.id;

    const pendingMessageId = `pending-${Date.now()}`;
    const optimisticMessage: ConversationMessage = {
      id: pendingMessageId,
      senderType: "runner",
      senderRef: conversation?.runner.id ?? "runner",
      senderName: conversation?.runner.name ?? "You",
      message,
      createdAt: new Date().toISOString(),
      readAt: null,
    };

    setSending(true);
    setMessages((current) => [...current, optimisticMessage]);
    setDraft("");

    try {
      const result = await apiRequest<{ message: ConversationMessage }>(
        endpoint,
        {
          method: "POST",
          body: { message, clientMessageId },
        },
      );

      pendingMessageSubmissionRef.current = null;
      setMessages((current) => {
        const withoutPending = current.filter((item) => item.id !== pendingMessageId);
        if (withoutPending.some((item) => item.id === result.message.id)) {
          return withoutPending;
        }
        return [...withoutPending, result.message];
      });
    } catch (cause) {
      setMessages((current) => current.filter((item) => item.id !== pendingMessageId));
      setDraft((current) => current || message);

      if (isConversationUnavailable(cause)) {
        setConversationUnavailable(true);
        setConversation(null);
        setMessages([]);
        setDraft("");
        setCallOptionsOpen(false);
        return;
      }

      showOverlay({
        type: "error",
        title: "Message not sent",
        message: readableError(
          cause,
          "Your message could not be sent. Please try again.",
        ),
        primaryAction: {
          label: "Try again",
          onClick: () => void sendMessage(),
        },
        secondaryAction: {
          label: "Close",
        },
      });
    } finally {
      setSending(false);
    }
  }, [
    draft,
    endpoint,
    sending,
    showOverlay,
    conversationUnavailable,
    conversation,
  ]);

  const openCellularDialler = useCallback(async () => {
    setCallOptionsOpen(false);

    const phone = conversation?.customer.phone?.trim() ?? "";
    const dialNumber = phone.replace(/[^\d+]/g, "");

    if (!dialNumber || dialNumber.replace(/\D/g, "").length < 8) {
      showOverlay({
        type: "error",
        title: "Customer number unavailable",
        message: "A valid phone number has not been provided for this errand.",
        primaryAction: { label: "Close" },
      });
      return;
    }

    try {
      await Linking.openURL(`tel:${dialNumber}`);
    } catch (cause) {
      showOverlay({
        type: "error",
        title: "Unable to open phone",
        message: readableError(
          cause,
          "Your device could not open the phone dialler. Try again or use an in-app call.",
        ),
        primaryAction: { label: "Close" },
      });
    }
  }, [conversation?.customer.phone, showOverlay]);

  const openInAppCall = useCallback(() => {
    setCallOptionsOpen(false);

    if (activeCallPlayer) {
      showOverlay({
        type: "error",
        title: "Call already active",
        message:
          "You are already on an active call. Finish your current call before starting another.",
        primaryAction: { label: "Close" },
      });
      return;
    }

    router.push({
      pathname: "/(app)/errand/[id]/voice-call",
      params: {
        id: jobId ?? "",
        customerName: conversation?.customer.name ?? "Customer",
        customerRating:
          conversation?.customer.rating == null
            ? ""
            : String(conversation.customer.rating),
        customerAvatarUrl: conversation?.customer.avatarUrl ?? "",
      },
    } as never);
  }, [jobId, conversation, activeCallPlayer, showOverlay]);

  const customer = conversation?.customer;
  const customerName = customer?.name?.trim() || "Customer";
  const customerPhone = customer?.phone?.trim() ?? "";
  const customerRating =
    typeof customer?.rating === "number" &&
    Number.isFinite(customer.rating)
      ? customer.rating.toFixed(1)
      : null;

        const openMessagePhoneNumber = useCallback(
    async (phoneNumber: string) => {
      try {
        await Linking.openURL(`tel:${phoneNumber}`);
      } catch {
        showOverlay({
          type: "error",
          title: "Unable to open phone",
          message: "Your device could not open the phone dialler.",
          primaryAction: { label: "Close" },
        });
      }
    },
    [showOverlay],
  );

  const copyMessagePhoneNumber = useCallback(
    async (phoneNumber: string) => {
      try {
        await Clipboard.setStringAsync(phoneNumber);

        showOverlay({
          type: "success",
          title: "Phone number copied",
          message: `${phoneNumber} copied to clipboard.`,
          primaryAction: { label: "Done" },
        });
      } catch {
        showOverlay({
          type: "error",
          title: "Could not copy number",
          message: "Please try copying the number again.",
          primaryAction: { label: "Close" },
        });
      }
    },
    [showOverlay],
  );

  const renderMessage = useCallback(
({ item, index }: {
  item: ConversationMessage;
  index: number;
}) => {
  const isRunner = item.senderType === "runner";
  const previousMessage = index > 0 ? messages[index - 1] : null;

  const showDateSeparator =
    !previousMessage ||
    !isSameMessageDay(
      previousMessage.createdAt,
      item.createdAt,
    );

return (
  <View style={{ width: "100%", gap: 10 }}>
    {showDateSeparator ? (
      <View
        style={{
          alignSelf: "center",
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderRadius: 14,
          backgroundColor: colors.surfaceSelected,
        }}
      >
        <Text
          style={{
            color: colors.textMuted,
            fontSize: 12,
            fontWeight: "800",
          }}
        >
          {formatMessageDate(item.createdAt)}
        </Text>
      </View>
    ) : null}

    <View
      style={[
        styles.messageLine,
        isRunner ? styles.messageLineRight : styles.messageLineLeft,
      ]}
    >
          {!isRunner && customer?.avatarUrl ? (
            <Image
              source={{ uri: customer.avatarUrl }}
              style={styles.messageAvatar}
            />
          ) : !isRunner ? (
            <View style={[styles.messageAvatar, styles.avatarFallback, { backgroundColor: colors.surfaceSunken }]}>
              <Ionicons name="person" size={14} color={colors.textMuted} />
            </View>
          ) : null}

          <View
            style={[
              styles.messageBubble,
              {
                backgroundColor: isRunner ? colors.blueAction : colors.surfaceRaised,
                borderColor: isRunner ? colors.blueAction : colors.border,
              },
            ]}
          >
            <Text
              style={[
                styles.messageText,
                { color: isRunner ? colors.onBlue : colors.text },
              ]}
            >
              {splitMessageText(item.message).map((part, index) => {
                const phoneNumber = part.phoneNumber;

                if (!phoneNumber) {
                  return (
                    <Text key={`${item.id}-part-${index}`}>
                      {part.text}
                    </Text>
                  );
                }

                return (
                  <Text
                    key={`${item.id}-part-${index}`}
                    accessibilityRole="link"
                    accessibilityLabel={`Call ${part.text}`}
                    onPress={() =>
                      void openMessagePhoneNumber(phoneNumber)
                    }
                    onLongPress={() =>
                      void copyMessagePhoneNumber(part.text)
                    }
                    style={{
                      color: isRunner
                        ? colors.onBlue
                        : colors.blue,
                      fontWeight: "800",
                      textDecorationLine: "underline",
                    }}
                  >
                    {part.text}
                  </Text>
                );
              })}
            </Text>
<View style={styles.messageFooter}>
  <Text
    style={[
      styles.messageTime,
      {
        color: isRunner
          ? "rgba(255,255,255,0.76)"
          : colors.textSubtle,
      },
    ]}
  >
    {formatMessageTime(item.createdAt)}
  </Text>

  {isRunner ? (
    <View
      style={styles.messageReadStatus}
      accessibilityLabel={
        item.readAt ? "Seen by customer" : "Message sent"
      }
    >
      <Ionicons
        name={item.readAt ? "checkmark-done" : "checkmark"}
        size={13}
        color="rgba(255,255,255,0.88)"
      />

      {item.readAt ? (
        <Text style={styles.messageSeen}>Seen</Text>
      ) : null}
    </View>
  ) : null}
</View>
          </View>
        </View>
        </View>
      );
    },
[
  customer?.avatarUrl,
  colors,
  messages,
  openMessagePhoneNumber,
  copyMessagePhoneNumber,
],
  );

    if (conversationUnavailable) {
    return (
      <SafeAreaView
        edges={["top", "left", "right"]}
        style={[
          styles.safeArea,
          { backgroundColor: colors.paper },
        ]}
      >
        <StatusBar
          barStyle={isDark ? "light-content" : "dark-content"}
        />

        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            padding: 28,
            gap: 14,
          }}
        >
          <Ionicons
            name="chatbubble-ellipses-outline"
            size={44}
            color={colors.textMuted}
          />

          <Text
            style={{
              color: colors.text,
              fontSize: 20,
              fontWeight: "800",
              textAlign: "center",
            }}
          >
            Conversation unavailable
          </Text>

          <Text
            style={{
              color: colors.textMuted,
              fontSize: 14,
              lineHeight: 22,
              textAlign: "center",
            }}
          >
            We couldn't open this conversation right now.
          </Text>

          <Pressable
            accessibilityRole="button"
            onPress={() => router.back()}
            style={{
              backgroundColor: colors.blueAction,
              paddingHorizontal: 30,
              paddingVertical: 14,
              borderRadius: 14,
            }}
          >
            <Text
              style={{
                color: colors.onBlue,
                fontWeight: "800",
              }}
            >
              Go back
            </Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={[styles.safeArea, { backgroundColor: colors.paper }]}
    >
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
      />

      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? insets.top + 8 : 0}
      >
        <View
          style={[
            styles.header,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.back()}
            style={({ pressed }) => [
              styles.backButton,
              { backgroundColor: colors.surfaceSunken, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Ionicons name="arrow-back" size={21} color={colors.icon} />
          </Pressable>

          {customer?.avatarUrl ? (
            <Image source={{ uri: customer.avatarUrl }} style={styles.headerAvatar} />
          ) : (
            <View style={[styles.headerAvatar, styles.avatarFallback, { backgroundColor: colors.surfaceSunken }]}>
              <Ionicons name="person" size={21} color={colors.textMuted} />
            </View>
          )}

<View style={styles.headerIdentity}>
  <Text
    style={[styles.customerName, { color: colors.text }]}
    numberOfLines={1}
  >
    {customerName}
  </Text>

  <View style={styles.ratingRow}>
    {customerRating ? (
      <>
        <Ionicons name="star" size={13} color={colors.amber} />
        <Text style={[styles.ratingText, { color: colors.textMuted }]}>
          {customerRating}
        </Text>
      </>
    ) : (
      <Text style={[styles.ratingText, { color: colors.textSubtle }]}>
        Customer
      </Text>
    )}
  </View>

  {customerPhone ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Copy Customer phone number ${customerPhone}`}
      onPress={() => void copyMessagePhoneNumber(customerPhone)}
      style={{
        minHeight: 22,
        maxWidth: "100%",
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
      }}
    >
      <Ionicons
        name="call-outline"
        size={13}
        color={colors.blue}
      />

      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          minWidth: 0,
          color: colors.blue,
          fontSize: 11,
          fontWeight: "700",
        }}
      >
        {customerPhone}
      </Text>

      <Ionicons
        name="copy-outline"
        size={13}
        color={colors.iconMuted}
      />
    </Pressable>
  ) : null}
</View>

<Pressable
  accessibilityRole="button"
  accessibilityLabel="Call customer"
  onPress={() => setCallOptionsOpen(true)}
  style={({ pressed }) => [
    styles.callButton,
    {
      backgroundColor: colors.blueAction,
      opacity: pressed ? 0.78 : 1,
    },
  ]}
>
  <Ionicons name="call" size={19} color={colors.onBlue} />
  <Text style={[styles.callButtonText, { color: colors.onBlue }]}>
    Call
  </Text>
</Pressable>
        </View>

        <View style={styles.conversationArea}>
          {loading && messages.length === 0 ? (
            <View
              accessibilityRole="progressbar"
              accessibilityLabel="Loading conversation"
              style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10 }}
            >
              <ActivityIndicator color={colors.blue} size="large" />
              <Text style={{ color: colors.textMuted, fontSize: 13 }}>
                Loading conversation…
              </Text>
            </View>
          ) : messages.length === 0 ? (
            <View style={styles.emptyState}>
              <View style={[styles.emptyIcon, { backgroundColor: colors.surfaceSelected }]}>
                <Ionicons name="chatbubbles-outline" size={28} color={colors.blue} />
              </View>
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Start the conversation
              </Text>
              <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                Send the customer a message about this errand.
              </Text>
            </View>
          ) : (
            <FlatList
              ref={listRef}
              data={messages}
              keyExtractor={(item) => item.id}
              renderItem={renderMessage}
              contentContainerStyle={styles.messageList}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
              onScroll={({ nativeEvent }) => {
                const distanceFromBottom =
                  nativeEvent.contentSize.height -
                  (nativeEvent.contentOffset.y + nativeEvent.layoutMeasurement.height);
                nearBottomRef.current = distanceFromBottom < 140;
              }}
              scrollEventThrottle={16}
              showsVerticalScrollIndicator={false}
            />
          )}
        </View>

        <View
          style={[
            styles.composerWrap,
            {
              paddingBottom: Math.max(insets.bottom, 10),
              backgroundColor: colors.surface,
              borderTopColor: colors.border,
            },
          ]}
        >
          <View
            style={[
              styles.composer,
              {
                backgroundColor: colors.surfaceSunken,
                borderColor: colors.border,
              },
            ]}
          >
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="Write a message…"
              placeholderTextColor={colors.textSubtle}
              multiline
              maxLength={4000}
              editable={!sending}
              blurOnSubmit={false}
              accessibilityLabel="Write a message to the customer"
              style={[styles.input, { color: colors.text }]}
              returnKeyType="default"
              textAlignVertical="center"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send message"
              disabled={!draft.trim() || sending}
              onPress={() => void sendMessage()}
              style={({ pressed }) => [
                styles.sendButton,
                {
                  backgroundColor: colors.blueAction,
                  opacity: !draft.trim() || sending ? 0.45 : pressed ? 0.78 : 1,
                },
              ]}
            >
              {sending ? (
                <ActivityIndicator size="small" color={colors.onBlue} />
              ) : (
                <Ionicons name="send" size={18} color={colors.onBlue} />
              )}
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>

      <Modal
        transparent
        visible={callOptionsOpen}
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setCallOptionsOpen(false)}
      >
        <View style={[styles.callModalRoot, { backgroundColor: colors.overlay }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close call options"
            onPress={() => setCallOptionsOpen(false)}
            style={StyleSheet.absoluteFill}
          />

          <View
            accessibilityViewIsModal
            style={[
              styles.callModalCard,
              {
                backgroundColor: colors.surfaceRaised,
                borderColor: colors.borderStrong,
                shadowColor: colors.shadowStrong,
              },
            ]}
          >
            <View style={styles.callModalHeading}>
              <View style={[styles.callModalIcon, { backgroundColor: colors.blueSoft }]}>
                <Ionicons name="call" size={22} color={colors.blue} />
              </View>
              <Text style={[styles.callModalTitle, { color: colors.text }]}>
                Call {customerName}
              </Text>
              <Text style={[styles.callModalSubtitle, { color: colors.textMuted }]}>
                Choose how you want to call.
              </Text>
            </View>

            <Pressable
              accessibilityRole="button"
              onPress={openInAppCall}
              style={({ pressed }) => [
                styles.callChoice,
                {
                  backgroundColor: colors.blueAction,
                  opacity: pressed ? 0.82 : 1,
                },
              ]}
            >
              <Ionicons name="videocam" size={22} color={colors.onBlue} />
              <View style={styles.callChoiceCopy}>
                <Text style={[styles.callChoiceTitle, { color: colors.onBlue }]}>
                  In-app call
                </Text>
                <Text style={[styles.callChoiceDescription, { color: "rgba(255,255,255,0.8)" }]}>
                  Call inside SaMi
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={19} color={colors.onBlue} />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() => void openCellularDialler()}
              style={({ pressed }) => [
                styles.callChoice,
                {
                  backgroundColor: colors.surfaceSunken,
                  borderColor: colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <Ionicons name="phone-portrait-outline" size={22} color={colors.icon} />
              <View style={styles.callChoiceCopy}>
                <Text style={[styles.callChoiceTitle, { color: colors.text }]}>
                  Cellular call
                </Text>
                <Text style={[styles.callChoiceDescription, { color: colors.textMuted }]}>
                  Open your phone dialler
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={19} color={colors.iconMuted} />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() => setCallOptionsOpen(false)}
              style={({ pressed }) => [styles.cancelButton, { opacity: pressed ? 0.65 : 1 }]}
            >
              <Text style={[styles.cancelText, { color: colors.textMuted }]}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  screen: { flex: 1 },
  header: {
    minHeight: 90,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backButton: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  headerAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  avatarFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  headerIdentity: { flex: 1, minWidth: 0, gap: 3 },
  customerName: { fontSize: 16, fontWeight: "800" },
  ratingRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  ratingText: { fontSize: 12, fontWeight: "700" },
callButton: {
  height: 42,
  minWidth: 78,
  flexShrink: 0,
  paddingHorizontal: 10,
  borderRadius: 13,
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "center",
  gap: 7,
},
  callButtonText: { fontSize: 14, fontWeight: "800" },
  conversationArea: { flex: 1 },
  loadingState: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  emptyState: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32, gap: 10 },
  emptyIcon: {
    width: 60,
    height: 60,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 5,
  },
  emptyTitle: { fontSize: 18, fontWeight: "800", textAlign: "center" },
  emptyText: { fontSize: 14, lineHeight: 21, textAlign: "center" },
  messageList: { paddingHorizontal: 14, paddingTop: 16, paddingBottom: 20, gap: 12 },
  messageLine: { width: "100%", flexDirection: "row", alignItems: "flex-end", gap: 7 },
  messageLineLeft: { justifyContent: "flex-start" },
  messageLineRight: { justifyContent: "flex-end" },
  messageAvatar: { width: 28, height: 28, borderRadius: 14 },
  messageBubble: {
    maxWidth: "78%",
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingTop: 10,
    paddingBottom: 7,
    gap: 5,
  },
  messageText: { fontSize: 15, lineHeight: 21 },
 messageFooter: {
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: 5,
},

messageTime: {
  fontSize: 10,
  fontWeight: "600",
},

messageReadStatus: {
  flexDirection: "row",
  alignItems: "center",
  gap: 2,
},

messageSeen: {
  color: "rgba(255,255,255,0.88)",
  fontSize: 10,
  fontWeight: "700",
},

  composerWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  composer: {
    minHeight: 52,
    maxHeight: 130,
    borderRadius: 17,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "flex-end",
    paddingLeft: 14,
    paddingRight: 6,
    paddingVertical: 5,
    gap: 8,
  },
  input: { flex: 1, minHeight: 40, maxHeight: 118, fontSize: 15, paddingTop: 9, paddingBottom: 8 },
  sendButton: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  callModalRoot: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  callModalCard: {
    width: "100%",
    maxWidth: 380,
    borderRadius: 24,
    borderWidth: 1,
    padding: 20,
    gap: 12,
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.2,
    shadowRadius: 24,
    elevation: 18,
  },
  callModalHeading: { alignItems: "center", paddingTop: 4, paddingBottom: 8, gap: 6 },
  callModalIcon: { width: 50, height: 50, borderRadius: 17, alignItems: "center", justifyContent: "center", marginBottom: 5 },
  callModalTitle: { fontSize: 19, fontWeight: "800", textAlign: "center" },
  callModalSubtitle: { fontSize: 13, textAlign: "center" },
  callChoice: {
    minHeight: 68,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 15,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  callChoiceCopy: { flex: 1, gap: 3 },
  callChoiceTitle: { fontSize: 15, fontWeight: "800" },
  callChoiceDescription: { fontSize: 12, fontWeight: "500" },
  cancelButton: { minHeight: 42, alignItems: "center", justifyContent: "center", marginTop: 2 },
  cancelText: { fontSize: 14, fontWeight: "700" },
});
