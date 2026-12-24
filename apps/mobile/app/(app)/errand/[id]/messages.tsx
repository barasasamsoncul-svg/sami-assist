
import { useCallback, useEffect, useRef, useState } from "react";
import * as Notifications from "expo-notifications";
import {
  ActivityIndicator,
  BackHandler,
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
import * as Clipboard from "expo-clipboard";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { useSaMiTheme } from "@/theme";
import { useCustomerCallMiniPlayer } from "@/features/errands/customer-call-mini-player-state";
import {
  getCustomerRunnerConversation,
  markCustomerRunnerMessagesRead,
  sendCustomerRunnerMessage,
  getCustomerRunnerMessages,
  type CustomerRunnerConversation,
  type CustomerRunnerMessage,
} from "@/features/errands/customer-runner-messaging";

function formatMessageTime(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return date.toLocaleTimeString("en-KE", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function getInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase();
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
    const phoneStart = (match.index ?? 0) + prefix.length;
    const phoneEnd = phoneStart + rawPhone.length;

    if (phoneStart > cursor) {
      parts.push({
        text: message.slice(cursor, phoneStart),
      });
    }

    const digits = rawPhone.replace(/\D/g, "");

    const phoneNumber = digits.startsWith("0")
      ? `+254${digits.slice(1)}`
      : digits.startsWith("254")
        ? `+${digits}`
        : "";

    parts.push({
      text: rawPhone,
      phoneNumber,
    });

    cursor = phoneEnd;
  }

  if (cursor < message.length) {
    parts.push({
      text: message.slice(cursor),
    });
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

const CONVERSATION_UNAVAILABLE_ERROR =
  "We couldn't open this conversation right now.";

function isConversationUnavailable(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    cause.message === CONVERSATION_UNAVAILABLE_ERROR
  );
}

export default function CustomerRunnerMessagesScreen() {
  const params = useLocalSearchParams<{
    id?: string | string[];
  }>();

  const errandId = Array.isArray(params.id)
    ? params.id[0] ?? ""
    : params.id ?? "";

  const insets = useSafeAreaInsets();

  const {
    colors,
    isDark,
    showOverlay,
  } = useSaMiTheme();
  const activeCallPlayer = useCustomerCallMiniPlayer();

  const [conversation, setConversation] =
    useState<CustomerRunnerConversation | null>(null);

  const [messages, setMessages] =
    useState<CustomerRunnerMessage[]>([]);

  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState("");
  const [conversationUnavailable, setConversationUnavailable] =
  useState(false);
  const [callOptionsOpen, setCallOptionsOpen] = useState(false);

  const listRef =
    useRef<FlatList<CustomerRunnerMessage>>(null);

  const requestInFlightRef = useRef(false);
  const pendingMessageSubmissionRef = useRef<{ message: string; id: string } | null>(null);
  const nearBottomRef = useRef(true);

  const returnToTracking = useCallback(() => {
    if (!errandId) {
      router.back();
      return;
    }

    router.replace({
      pathname: "/(app)/errand/[id]/tracking",
      params: { id: errandId },
    } as never);
  }, [errandId]);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => {
          returnToTracking();
          return true;
        },
      );

      return () => subscription.remove();
    }, [returnToTracking]),
  );

  // Load the conversation while this screen is focused.
  // Incoming Runner messages are marked read only here,
  // never by the Live Tracking quick-message composer.
useFocusEffect(
  useCallback(() => {
    if (conversationUnavailable) return;

    let active = true;

      const refreshConversation = async (
        showSpinner = false,
      ) => {
        if (
          !active ||
          requestInFlightRef.current ||
          !errandId
        ) {
          return;
        }

        requestInFlightRef.current = true;

        if (showSpinner) {
          setLoading(true);
        }

        try {
          let nextMessages: CustomerRunnerMessage[];
          let unreadCount = 0;

          if (showSpinner) {
            const result =
              await getCustomerRunnerConversation(errandId);

            if (!active) return;

            setConversation(result.conversation);
            nextMessages = result.messages;
            unreadCount = result.unreadCount;
          } else {
            const result =
              await getCustomerRunnerMessages(errandId);

            if (!active) return;

            nextMessages = result.messages;
            unreadCount = result.unreadCount;
          }

          setMessages((current) => {
            const pendingMessages = current.filter((item) => item.id.startsWith("pending-"));
            return [...nextMessages, ...pendingMessages];
          });
          setChatError("");

          if (unreadCount > 0) {
            await markCustomerRunnerMessagesRead(errandId);
          }
        } catch (cause) {
          if (active && isConversationUnavailable(cause)) {
            setConversationUnavailable(true);
            setConversation(null);
            setMessages([]);
            setDraft("");
            setCallOptionsOpen(false);
            setChatError("");
          } else if (active) {
            setChatError(
              cause instanceof Error
                ? cause.message
                : "Something went wrong. Please try again.",
            );
          }
        } finally {
          requestInFlightRef.current = false;

          if (active && showSpinner) {
            setLoading(false);
          }
        }
      };

      void refreshConversation(true);

      const timer = setInterval(() => {
        void refreshConversation(false);
      }, 4000);

      const pushSubscription =
  Notifications.addNotificationReceivedListener(
    (notification) => {
      const data = notification.request.content.data;

      if (
        data?.type !== "errand_message" ||
        typeof data.errandId !== "string" ||
        data.errandId !== errandId
      ) {
        return;
      }

      void refreshConversation(false);
    },
  );

return () => {
  active = false;
  clearInterval(timer);
  pushSubscription.remove();
};
    }, [errandId, conversationUnavailable]),
  );

  useEffect(() => {
    if (messages.length === 0 || !nearBottomRef.current) return;

    requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated: true });
    });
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
    !errandId ||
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
  const optimisticMessage: CustomerRunnerMessage = {
    id: pendingMessageId,
    senderType: "customer",
    senderRef: conversation?.customer.id ?? "customer",
    senderName: conversation?.customer.name ?? "You",
    message,
    createdAt: new Date().toISOString(),
    readAt: null,
  };

  setSending(true);
  setChatError("");
  setMessages((current) => [...current, optimisticMessage]);
  setDraft("");

  try {
    const sentMessage = await sendCustomerRunnerMessage(errandId, message, clientMessageId);
    pendingMessageSubmissionRef.current = null;

    setMessages((current) => {
      const withoutPending = current.filter((item) => item.id !== pendingMessageId);
      if (withoutPending.some((item) => item.id === sentMessage.id)) {
        return withoutPending;
      }
      return [...withoutPending, sentMessage];
    });
  } catch (cause) {
    setMessages((current) => current.filter((item) => item.id !== pendingMessageId));
    setDraft((current) => current || message);

    if (isConversationUnavailable(cause)) {
      setConversationUnavailable(true);
      setConversation(null);
      setMessages([]);
      setDraft("");
      pendingMessageSubmissionRef.current = null;
      setCallOptionsOpen(false);
      setChatError("");
      return;
    }

    setChatError(
      cause instanceof Error
        ? cause.message
        : "Your message could not be sent. Please try again.",
    );
  } finally {
    setSending(false);
  }
}, [
  errandId,
  draft,
  sending,
  conversationUnavailable,
  conversation,
]);

  const openCellularDialler = useCallback(async () => {
    setCallOptionsOpen(false);

    const phone = conversation?.runner.phone?.trim() ?? "";
    const dialNumber = phone.replace(/[^\d+]/g, "");

    if (
      !dialNumber ||
      dialNumber.replace(/\D/g, "").length < 8
    ) {
      showOverlay({
        type: "error",
        title: "Runner number unavailable",
        message:
          "A valid phone number has not been provided for this errand.",
        showState: false,
      });

      return;
    }

    try {
      await Linking.openURL(`tel:${dialNumber}`);
    } catch {
      showOverlay({
        type: "error",
        title: "Unable to open phone",
        message:
          "Your device could not open the phone dialler. Please try again.",
        showState: false,
      });
    }
  }, [conversation?.runner.phone, showOverlay]);

  const openDataCall = useCallback(() => {
    setCallOptionsOpen(false);

    if (activeCallPlayer) {
      showOverlay({
        type: "error",
        title: "Call already active",
        message:
          "You are already on an active call. Finish your current call before starting another.",
        showState: false,
      });
      return;
    }

    router.push({
      pathname: "/(app)/errand/[id]/runner-call",
      params: {
        id: errandId,
        runnerName: conversation?.runner.name ?? "SaMi Runner",
        runnerAvatarUrl: conversation?.runner.avatarUrl ?? "",
      },
    } as never);
  }, [errandId, conversation?.runner, activeCallPlayer, showOverlay]);

  const runner = conversation?.runner;
  const runnerName = runner?.name?.trim() || "SaMi Runner";
  const runnerPhone = runner?.phone?.trim() ?? "";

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
          showState: false,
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
          showState: false,
        });
      } catch {
        showOverlay({
          type: "error",
          title: "Could not copy number",
          message: "Please try copying the number again.",
          primaryAction: { label: "Close" },
          showState: false,
        });
      }
    },
    [showOverlay],
  );

  const renderMessage = useCallback(
({ item, index }: {
  item: CustomerRunnerMessage;
  index: number;
}) => {
  const isCustomer = item.senderType === "customer";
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
          backgroundColor: colors.blueSoft,
        }}
      >
        <Text
          style={{
            color: colors.navy,
            fontSize: 11,
            fontWeight: "800",
          }}
        >
          {formatMessageDate(item.createdAt)}
        </Text>
      </View>
    ) : null}

    <View
      style={{
        width: "100%",
        alignItems: isCustomer ? "flex-end" : "flex-start",
      }}
    >
          <View
            style={{
              maxWidth: "82%",
              minWidth: 80,
              borderRadius: 18,
              borderWidth: 1,
              borderColor: isCustomer
                ? colors.blue
                : colors.border,
              backgroundColor: isCustomer
                ? colors.blue
                : colors.input,
              paddingHorizontal: 14,
              paddingTop: 10,
              paddingBottom: 7,
              gap: 5,
            }}
          >
            <Text
              style={{
                color: isCustomer ? "#FFFFFF" : colors.text,
                fontSize: 15,
                lineHeight: 21,
              }}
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
                      color: isCustomer
                        ? "#FFFFFF"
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

<View
  style={{
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  }}
>
  <Text
    style={{
      color: isCustomer
        ? "rgba(255,255,255,0.78)"
        : colors.textMuted,
      fontSize: 10,
      fontWeight: "600",
    }}
  >
    {formatMessageTime(item.createdAt)}
  </Text>

  {isCustomer ? (
    <View
      accessibilityLabel={
        item.readAt ? "Seen by Runner" : "Message sent"
      }
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
      }}
    >
      <Ionicons
        name={item.readAt ? "checkmark-done" : "checkmark"}
        size={13}
        color="rgba(255,255,255,0.9)"
      />

      {item.readAt ? (
        <Text
          style={{
            color: "rgba(255,255,255,0.9)",
            fontSize: 10,
            fontWeight: "700",
          }}
        >
          Seen
        </Text>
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
        style={{
          flex: 1,
          backgroundColor: colors.paper,
        }}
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
              backgroundColor: colors.blue,
              paddingHorizontal: 30,
              paddingVertical: 14,
              borderRadius: 14,
            }}
          >
            <Text
              style={{
                color: "#FFFFFF",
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
      style={{
        flex: 1,
        backgroundColor: colors.paper,
      }}
    >
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
      />

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={
          Platform.OS === "ios" ? insets.top + 8 : 0
        }
      >
        {/* HEADER */}
        <View
          style={{
            minHeight: 88,
            paddingHorizontal: 14,
            paddingVertical: 10,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            backgroundColor: colors.surface,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: colors.border,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to Live Tracking"
            onPress={returnToTracking}
            style={{
              width: 42,
              height: 42,
              borderRadius: 13,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.input,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <Ionicons
              name="arrow-back"
              size={21}
              color={colors.text}
            />
          </Pressable>

          {runner?.avatarUrl ? (
            <Image
              source={{ uri: runner.avatarUrl }}
              style={{
                width: 44,
                height: 44,
                borderRadius: 22,
                backgroundColor: colors.blueSoft,
              }}
            />
          ) : (
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: 22,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.blueSoft,
              }}
            >
              <Text
                style={{
                  color: colors.navy,
                  fontSize: 14,
                  fontWeight: "900",
                }}
              >
                {getInitials(runnerName) || "SR"}
              </Text>
            </View>
          )}

          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text
              numberOfLines={1}
              style={{
                color: colors.text,
                fontSize: 16,
                fontWeight: "800",
              }}
            >
              {runnerName}
            </Text>

            {runnerPhone ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Copy Runner phone number ${runnerPhone}`}
                onPress={() =>
                  void copyMessagePhoneNumber(runnerPhone)
                }
                style={{
                  minHeight: 24,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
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
                    color: colors.blue,
                    fontSize: 12,
                    fontWeight: "700",
                  }}
                >
                  {runnerPhone}
                </Text>

                <Ionicons
                  name="copy-outline"
                  size={14}
                  color={colors.textMuted}
                />
              </Pressable>
            ) : (
              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 11,
                  fontWeight: "600",
                }}
              >
                Your assigned Runner
              </Text>
            )}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Call Runner"
            onPress={() => setCallOptionsOpen(true)}
            style={{
              height: 42,
              paddingHorizontal: 13,
              borderRadius: 13,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 7,
              backgroundColor: colors.blue,
            }}
          >
            <Ionicons
              name="call"
              size={18}
              color="#FFFFFF"
            />

            <Text
              style={{
                color: "#FFFFFF",
                fontSize: 13,
                fontWeight: "800",
              }}
            >
              Call
            </Text>
          </Pressable>
        </View>

        {/* FULL CONVERSATION HISTORY */}
        <View style={{ flex: 1 }}>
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
          ) : chatError && messages.length === 0 ?  (
            <View
              style={{
                flex: 1,
                alignItems: "center",
                justifyContent: "center",
                padding: 28,
                gap: 12,
              }}
            >
              <Ionicons
                name="chatbubbles-outline"
                size={36}
                color={colors.textMuted}
              />

              <Text
                style={{
                  color: colors.text,
                  fontSize: 16,
                  fontWeight: "800",
                  textAlign: "center",
                }}
              >
                Conversation unavailable
              </Text>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 13,
                  lineHeight: 20,
                  textAlign: "center",
                }}
              >
                {chatError}
              </Text>
            </View>
          ) : (
            <FlatList
              ref={listRef}
              data={messages}
              keyExtractor={(item) => item.id}
              renderItem={renderMessage}
              contentContainerStyle={{
                flexGrow: 1,
                paddingHorizontal: 14,
                paddingTop: 18,
                paddingBottom: 20,
                gap: 12,
                justifyContent:
                  messages.length === 0 ? "center" : "flex-start",
              }}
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
              ListEmptyComponent={
                <View
                  style={{
                    alignItems: "center",
                    paddingHorizontal: 30,
                    gap: 10,
                  }}
                >
                  <View
                    style={{
                      width: 64,
                      height: 64,
                      borderRadius: 22,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: colors.blueSoft,
                    }}
                  >
                    <Ionicons
                      name="chatbubbles-outline"
                      size={30}
                      color={colors.blue}
                    />
                  </View>

                  <Text
                    style={{
                      color: colors.text,
                      fontSize: 17,
                      fontWeight: "800",
                    }}
                  >
                    Start the conversation
                  </Text>

                  <Text
                    style={{
                      color: colors.textMuted,
                      fontSize: 13,
                      lineHeight: 20,
                      textAlign: "center",
                    }}
                  >
                    Send your Runner a message about this errand.
                  </Text>
                </View>
              }
            />
          )}
        </View>

        {/* MESSAGE COMPOSER */}
        <View
          style={{
            paddingHorizontal: 12,
            paddingTop: 10,
            paddingBottom: Math.max(insets.bottom, 10),
            backgroundColor: colors.surface,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.border,
          }}
        >
          {chatError && messages.length > 0 ? (
            <Text
              accessibilityRole="alert"
              style={{
                color: colors.red,
                fontSize: 12,
                fontWeight: "600",
                marginBottom: 8,
              }}
            >
              {chatError}
            </Text>
          ) : null}

          <View
            style={{
              minHeight: 52,
              maxHeight: 130,
              borderRadius: 17,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.input,
              flexDirection: "row",
              alignItems: "flex-end",
              paddingLeft: 14,
              paddingRight: 6,
              paddingVertical: 5,
              gap: 8,
            }}
          >
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="Write a message…"
              placeholderTextColor={colors.textMuted}
              multiline
              maxLength={4000}
              editable={!sending}
              blurOnSubmit={false}
              accessibilityLabel="Write a message to your Runner"
              returnKeyType="default"
              textAlignVertical="center"
              style={{
                flex: 1,
                minHeight: 40,
                maxHeight: 118,
                paddingTop: 9,
                paddingBottom: 8,
                color: colors.text,
                fontSize: 15,
              }}
            />

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send message"
              disabled={!draft.trim() || sending}
              onPress={() => void sendMessage()}
              style={{
                width: 42,
                height: 42,
                borderRadius: 14,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.blue,
                opacity:
                  !draft.trim() || sending ? 0.45 : 1,
              }}
            >
              {sending ? (
                <ActivityIndicator
                  color="#FFFFFF"
                  size="small"
                />
              ) : (
                <Ionicons
                  name="send"
                  size={18}
                  color="#FFFFFF"
                />
              )}
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>

      {/* CALL OPTIONS */}
      <Modal
        transparent
        visible={callOptionsOpen}
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setCallOptionsOpen(false)}
      >
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
            backgroundColor: colors.overlay,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close call options"
            onPress={() => setCallOptionsOpen(false)}
            style={StyleSheet.absoluteFill}
          />

          <View
            style={{
              width: "100%",
              maxWidth: 380,
              borderRadius: 22,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surfaceElevated,
              padding: 20,
              gap: 13,
            }}
          >
            <View
              style={{
                alignItems: "center",
                gap: 7,
                paddingBottom: 7,
              }}
            >
              <View
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: 18,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.blueSoft,
                }}
              >
                <Ionicons
                  name="call"
                  size={23}
                  color={colors.blue}
                />
              </View>

              <Text
                style={{
                  color: colors.text,
                  fontSize: 19,
                  fontWeight: "900",
                  textAlign: "center",
                }}
              >
                Call {runnerName}
              </Text>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 13,
                  textAlign: "center",
                }}
              >
                Choose how you want to call.
              </Text>
            </View>

            <Pressable
              accessibilityRole="button"
              onPress={openDataCall}
              style={{
                minHeight: 66,
                borderRadius: 15,
                backgroundColor: colors.blue,
                paddingHorizontal: 14,
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
              }}
            >
              <Ionicons
                name="wifi"
                size={22}
                color="#FFFFFF"
              />

              <View style={{ flex: 1, gap: 3 }}>
                <Text
                  style={{
                    color: "#FFFFFF",
                    fontSize: 15,
                    fontWeight: "800",
                  }}
                >
                  Call using data
                </Text>

                <Text
                  style={{
                    color: "rgba(255,255,255,0.8)",
                    fontSize: 12,
                  }}
                >
                  Make a SaMi in-app voice call
                </Text>
              </View>

              <Ionicons
                name="chevron-forward"
                size={19}
                color="#FFFFFF"
              />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() => void openCellularDialler()}
              style={{
                minHeight: 66,
                borderRadius: 15,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.input,
                paddingHorizontal: 14,
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
              }}
            >
              <Ionicons
                name="phone-portrait-outline"
                size={22}
                color={colors.text}
              />

              <View style={{ flex: 1, gap: 3 }}>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 15,
                    fontWeight: "800",
                  }}
                >
                  Cellular call
                </Text>

                <Text
                  style={{
                    color: colors.textMuted,
                    fontSize: 12,
                  }}
                >
                  Open your phone dialler
                </Text>
              </View>

              <Ionicons
                name="chevron-forward"
                size={19}
                color={colors.textMuted}
              />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() => setCallOptionsOpen(false)}
              style={{
                minHeight: 42,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 14,
                  fontWeight: "700",
                }}
              >
                Cancel
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
