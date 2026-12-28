import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  router,
  useLocalSearchParams,
} from "expo-router";

import { Ionicons } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";

import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import {
  apiRequest,
  dispatchGet,
} from "@/api";

import { useSaMiTheme } from "@/theme";

import type {
  CustomerActivityErrand,
} from "@/features/errands/customer-activity-cache";

/* =========================================================
   TYPES
========================================================= */

type Errand = CustomerActivityErrand & {
  completed_at?: string | null;
  service_area?: string | null;
};

type ErrandDetailResponse = {
  errand: Errand;
};

type SupportCategory =
  | "errand"
  | "payment"
  | "technical"
  | "other";

type SupportTicket = {
  id: string;
  public_code: string;
  related_errand_id: string | null;
  category: SupportCategory;
  subject: string;
  status: string;
  created_at: string;
  updated_at: string;
};

type SupportMessage = {
  id: string | number;
  ticket_id: string;
  sender_role: "customer" | "admin";
  sender_name?: string | null;
  message: string;
  created_at: string;
};

type ErrandHelpResponse = {
  ticket: SupportTicket | null;
  messages: SupportMessage[];
};

type CreateHelpResponse = {
  ticket: SupportTicket;
  openingMessage: SupportMessage | null;
  firstMessage: SupportMessage;
};

type SendMessageResponse = {
  ticket?: Partial<SupportTicket>;
  sentMessage?: SupportMessage;
};

type ConversationStarter = {
  id: string;
  text: string;
  category: SupportCategory;
};

/* =========================================================
   CONVERSATION STARTERS

   Selecting a starter sends its exact text as a Customer
   message. The starters disappear once a message exists.
========================================================= */

const CONVERSATION_STARTERS: ConversationStarter[] = [
  {
    id: "service",
    text: "I have a question about the service I received.",
    category: "errand",
  },
  {
    id: "incorrect",
    text: "Something was missing or incorrect with my errand.",
    category: "errand",
  },
  {
    id: "payment",
    text: "I need help with the amount charged or my receipt.",
    category: "payment",
  },
];

/* =========================================================
   HELPERS

   Keep the Activity date and payment presentation consistent.
========================================================= */

function getErrorMessage(cause: unknown): string {
  return cause instanceof Error
    ? cause.message
    : "Something went wrong. Please try again.";
}

function displayDate(value?: string | null): string {
  if (!value) return "Date unavailable";

  const date = new Date(value);

  if (!Number.isFinite(date.getTime())) {
    return "Date unavailable";
  }

  return (
    date.toLocaleDateString("en-KE", {
      day: "numeric",
      month: "short",
    }) +
    ", " +
    date.toLocaleTimeString("en-KE", {
      hour: "numeric",
      minute: "2-digit",
    })
  );
}

function formatMessageTime(value?: string | null): string {
  if (!value) return "";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleTimeString("en-KE", {
    hour: "numeric",
    minute: "2-digit",
  });
}

/*
 * This is the same Customer charge calculation used by
 * apps/mobile/app/(app)/errands.tsx.
 */
function customerCharge(item: Errand): number {
  const recordedCount = Number(
    item.customer_payment_count || 0,
  );

  const recordedAmount = Number(
    item.customer_charge_amount || 0,
  );

  if (item.status === "cancelled" || recordedCount > 0) {
    return recordedAmount;
  }

  if (item.service_payment_method === "cash") {
    return 0;
  }

  if (
    item.service_payment_method === "in_app" &&
    item.payment_status !== "paid"
  ) {
    return 0;
  }

  return Number(item.service_fee_amount || 0);
}

function formatKes(value: number): string {
  return (
    "KES " +
    value.toLocaleString("en-KE", {
      maximumFractionDigits: 2,
    })
  );
}

function errandCategoryLabel(
  category?: string | null,
): string {
  return category === "shopping"
    ? "Shop and Deliver"
    : "Pick Up and Deliver";
}

/* =========================================================
   SCREEN
========================================================= */

export default function ErrandHelpScreen() {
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
  } = useSaMiTheme();

  const [errand, setErrand] =
    useState<Errand | null>(null);

  const [ticket, setTicket] =
    useState<SupportTicket | null>(null);

  const [messages, setMessages] =
    useState<SupportMessage[]>([]);

  const [draft, setDraft] = useState("");

  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  const [notCompleted, setNotCompleted] =
    useState(false);

  const [loadError, setLoadError] = useState("");
  const [messageError, setMessageError] = useState("");

  const listRef =
    useRef<FlatList<SupportMessage>>(null);

  const nearBottomRef = useRef(true);

  const sendingRef = useRef(false);
  const refreshInFlightRef = useRef(false);

  /* =======================================================
     INITIAL LOAD

     1. Load the errand by its existing Customer errand ID.
     2. Reject anything that is not completed.
     3. Load this errand's dedicated support conversation.
     4. Restore saved messages if a conversation exists.
  ======================================================= */

  const loadConversation = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    setMessageError("");
    setNotCompleted(false);

    setErrand(null);
    setTicket(null);
    setMessages([]);

    if (!errandId) {
      setLoadError("The errand reference is missing.");
      setLoading(false);
      return;
    }

    try {
      const detail = await dispatchGet<ErrandDetailResponse>(
        "errandDetail",
        { id: errandId },
      );

      if (!detail?.errand?.id) {
        throw new Error(
          "The errand details could not be found.",
        );
      }

      const currentErrand = detail.errand;

      setErrand(currentErrand);

      if (currentErrand.status !== "completed") {
        setNotCompleted(true);
        return;
      }

      const conversation = await apiRequest<ErrandHelpResponse>(
        `/api/customer/errands/${encodeURIComponent(
          currentErrand.id,
        )}/help`,
      );

      setTicket(conversation.ticket ?? null);

      setMessages(
        Array.isArray(conversation.messages)
          ? conversation.messages
          : [],
      );
    } catch (cause) {
      setLoadError(getErrorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [errandId]);

  useEffect(() => {
    void loadConversation();
  }, [loadConversation]);

  /* =======================================================
     AUTO-SCROLL

     Stay at the bottom while the Customer is reading the
     latest messages. Do not force-scroll if they scroll up.
  ======================================================= */

  useEffect(() => {
    if (!nearBottomRef.current) return;

    requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({
        animated: true,
      });
    });
  }, [messages.length]);

  useEffect(() => {
    const subscription = Keyboard.addListener(
      "keyboardDidShow",
      () => {
        if (!nearBottomRef.current) return;

        requestAnimationFrame(() => {
          listRef.current?.scrollToEnd({
            animated: true,
          });
        });
      },
    );

    return () => subscription.remove();
  }, []);

  /* =======================================================
     LOAD NEW SUPPORT REPLIES

     Customer chat refreshes the existing support ticket
     while this screen is open.
  ======================================================= */

  useEffect(() => {
    if (!ticket?.id) return;

    let active = true;

    const refreshConversation = async () => {
      if (
        !active ||
        refreshInFlightRef.current ||
        sendingRef.current
      ) {
        return;
      }

      refreshInFlightRef.current = true;

      try {
        const result = await apiRequest<{
          ticket: SupportTicket;
          messages: SupportMessage[];
        }>(
          `/api/support/tickets/${encodeURIComponent(
            ticket.id,
          )}`,
        );

        if (!active) return;

        setTicket(result.ticket);
        setMessages(result.messages || []);
      } catch {
        // A temporary refresh failure does not interrupt chat.
      } finally {
        refreshInFlightRef.current = false;
      }
    };

    const timer = setInterval(() => {
      void refreshConversation();
    }, 5000);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [ticket?.id]);

  /* =======================================================
     SEND MESSAGE

     First message:
       Uses the dedicated errand-help API.

     Later messages:
       Uses the existing support-ticket message API.

     The visible Customer message is the exact text sent.
  ======================================================= */

  const sendMessage = useCallback(
    async (starter?: ConversationStarter) => {
      const cleanMessage = (
        starter ? starter.text : draft
      ).trim();

      if (
        !cleanMessage ||
        !errand ||
        errand.status !== "completed" ||
        sendingRef.current
      ) {
        return;
      }

      sendingRef.current = true;

      setSending(true);
      setMessageError("");

      const pendingId =
        `pending-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2)}`;

      const optimisticMessage: SupportMessage = {
        id: pendingId,
        ticket_id: ticket?.id ?? "",
        sender_role: "customer",
        sender_name: "You",
        message: cleanMessage,
        created_at: new Date().toISOString(),
      };

      setMessages((current) => [
        ...current,
        optimisticMessage,
      ]);

      setDraft("");

      try {
        if (!ticket) {
          /* FIRST MESSAGE: OPEN THE ERRAND CONVERSATION */

          const result = await apiRequest<CreateHelpResponse>(
            `/api/customer/errands/${encodeURIComponent(
              errand.id,
            )}/help`,
            {
              method: "POST",
              body: {
                message: cleanMessage,
                category: starter?.category ?? "errand",
              },
            },
          );

          if (
            !result?.ticket?.id ||
            !result.firstMessage
          ) {
            throw new Error(
              "The support conversation was not saved correctly.",
            );
          }

          setTicket(result.ticket);

          const initialMessages = [
            ...(result.openingMessage
              ? [result.openingMessage]
              : []),
            result.firstMessage,
          ];

          setMessages(initialMessages);

          // Load the full persisted history. This also covers
          // the case where an existing ticket was found by a
          // simultaneous first-message request.
          try {
            const saved = await apiRequest<{
              ticket: SupportTicket;
              messages: SupportMessage[];
            }>(
              `/api/support/tickets/${encodeURIComponent(
                result.ticket.id,
              )}`,
            );

            setTicket(saved.ticket);
            setMessages(saved.messages || []);
          } catch {
            // Keep the first-message response already received.
          }
        } else {
          /* LATER MESSAGE: REPLY TO THE EXISTING CONVERSATION */

          const result = await apiRequest<SendMessageResponse>(
            `/api/support/tickets/${encodeURIComponent(
              ticket.id,
            )}/messages`,
            {
              method: "POST",
              body: {
                message: cleanMessage,
              },
            },
          );

          if (!result?.sentMessage) {
            throw new Error(
              "The support message was not returned by the server.",
            );
          }

          setMessages((current) =>
            current.map((item) =>
              String(item.id) === pendingId
                ? result.sentMessage!
                : item,
            ),
          );

          if (result.ticket) {
            setTicket((current) =>
              current
                ? { ...current, ...result.ticket }
                : result.ticket as SupportTicket,
            );
          }
        }
      } catch (cause) {
        setMessages((current) =>
          current.filter(
            (item) => String(item.id) !== pendingId,
          ),
        );

        setDraft(cleanMessage);
        setMessageError(getErrorMessage(cause));
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [draft, errand, ticket],
  );

  /* =======================================================
     ERRAND IDENTITY

     Use the same Activity record, date and customer-charge
     calculation. The real errand ID is also attached to
     the support ticket by the backend.
  ======================================================= */

  const renderErrandIdentity = useCallback(() => {
    if (!errand) return null;

    const amount = customerCharge(errand);

    return (
      <View
        style={{
          width: "100%",
          alignItems: "flex-end",
          paddingTop: 10,
          paddingBottom: 22,
        }}
      >
        <View
          style={{
            width: "91%",
            borderRadius: 19,
            borderBottomRightRadius: 5,
            padding: 15,
            gap: 10,
            backgroundColor: colors.blueSoft,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text
              style={{
                color: colors.blue,
                fontSize: 10,
                fontWeight: "900",
                letterSpacing: 0.8,
              }}
            >
              YOUR ERRAND
            </Text>

            <Ionicons
              name="receipt-outline"
              size={17}
              color={colors.blue}
            />
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                color: colors.text,
                fontSize: 14,
                fontWeight: "900",
              }}
            >
              {errand.public_code || "SaMi errand"}
            </Text>

            <View
              style={{
                borderRadius: 20,
                backgroundColor: colors.successSoft,
                paddingHorizontal: 9,
                paddingVertical: 5,
              }}
            >
              <Text
                style={{
                  color: colors.success,
                  fontSize: 9,
                  fontWeight: "900",
                }}
              >
                COMPLETED
              </Text>
            </View>
          </View>

          <Text
            style={{
              color: colors.textMuted,
              fontSize: 11,
              fontWeight: "700",
            }}
          >
            {errandCategoryLabel(errand.category)}
          </Text>

          <Text
            style={{
              color: colors.text,
              fontSize: 13,
              lineHeight: 19,
              fontWeight: "800",
            }}
          >
            {errand.pickup_location ||
              "Pickup location unavailable"}
          </Text>

          <View
            style={{
              height: 1,
              backgroundColor: colors.border,
            }}
          />

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
              }}
            >
              <Ionicons
                name="calendar-outline"
                size={13}
                color={colors.textMuted}
              />

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 10,
                  fontWeight: "600",
                }}
              >
                {displayDate(
                  errand.activity_at || errand.created_at,
                )}
              </Text>
            </View>

            <Text
              style={{
                color: colors.text,
                fontSize: 11,
                fontWeight: "900",
              }}
            >
              {formatKes(amount)}
            </Text>
          </View>

          <Text
            style={{
              color: colors.textMuted,
              fontSize: 9,
              textAlign: "right",
            }}
          >
            Errand reference attached to this chat
          </Text>
        </View>
      </View>
    );
  }, [colors, errand]);

  /* =======================================================
     CONVERSATION STARTERS

     Only visible before the first message. Once a starter
     or typed message is sent, the list is replaced by the
     saved conversation messages.
  ======================================================= */

  const renderInitialConversation = useCallback(() => {
    const hasDraft = Boolean(draft.trim());

    return (
      <View
        style={{
          alignItems: "flex-start",
          gap: 12,
          paddingTop: 4,
          paddingBottom: 18,
        }}
      >
        <View
          style={{
            maxWidth: "88%",
            borderRadius: 17,
            borderBottomLeftRadius: 5,
            padding: 14,
            gap: 8,
            backgroundColor: colors.surfaceElevated,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 7,
            }}
          >
            <View
              style={{
                width: 29,
                height: 29,
                borderRadius: 10,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.blueSoft,
              }}
            >
              <Ionicons
                name="headset-outline"
                size={16}
                color={colors.blue}
              />
            </View>

            <Text
              style={{
                color: colors.blue,
                fontSize: 11,
                fontWeight: "900",
              }}
            >
              SaMi Support
            </Text>
          </View>

          <Text
            style={{
              color: colors.text,
              fontSize: 13,
              lineHeight: 20,
            }}
          >
            Hi, tell me a little more about what happened so I
            can help.
          </Text>
        </View>

        <Text
          style={{
            color: colors.textMuted,
            fontSize: 10,
            fontWeight: "800",
            letterSpacing: 0.7,
            marginTop: 3,
          }}
        >
          CONVERSATION STARTERS
        </Text>

        {CONVERSATION_STARTERS.map((starter) => (
          <Pressable
            key={starter.id}
            accessibilityRole="button"
            accessibilityLabel={`Send ${starter.text}`}
            disabled={sending || hasDraft}
            onPress={() => void sendMessage(starter)}
            style={({ pressed }) => ({
              maxWidth: "91%",
              minHeight: 46,
              paddingHorizontal: 13,
              paddingVertical: 10,
              borderRadius: 15,
              borderBottomLeftRadius: 5,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surfaceElevated,
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              opacity:
                sending || hasDraft
                  ? 0.45
                  : pressed
                    ? 0.72
                    : 1,
            })}
          >
            <Text
              style={{
                flex: 1,
                color: colors.text,
                fontSize: 12,
                lineHeight: 18,
                fontWeight: "600",
              }}
            >
              {starter.text}
            </Text>

            {sending ? (
              <ActivityIndicator
                size="small"
                color={colors.blue}
              />
            ) : (
<Ionicons
  name="chevron-forward"
  size={16}
  color={colors.blue}
/>
            )}
          </Pressable>
        ))}

        {hasDraft ? (
          <Text
            style={{
              color: colors.textMuted,
              fontSize: 10,
            }}
          >
            Send your typed message below to start the chat.
          </Text>
        ) : null}
      </View>
    );
  }, [
    colors,
    draft,
    sendMessage,
    sending,
  ]);

  /* =========================================================
     MESSAGE BUBBLES
  ========================================================= */

  const renderMessage = useCallback(
    ({ item }: { item: SupportMessage }) => {
      const isCustomer = item.sender_role === "customer";

      const outgoingText = isDark
        ? colors.paper
        : "#FFFFFF";

      return (
        <View
          style={{
            width: "100%",
            alignItems: isCustomer
              ? "flex-end"
              : "flex-start",
            marginBottom: 11,
          }}
        >
          <View
            style={{
              maxWidth: "86%",
              minWidth: 75,
              borderRadius: 17,
              borderBottomLeftRadius: isCustomer ? 17 : 5,
              borderBottomRightRadius: isCustomer ? 5 : 17,
              paddingHorizontal: 13,
              paddingVertical: 10,
              backgroundColor: isCustomer
                ? colors.navy
                : colors.surfaceElevated,
              borderWidth: isCustomer ? 0 : 1,
              borderColor: colors.border,
            }}
          >
            {!isCustomer ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  marginBottom: 6,
                }}
              >
                <Ionicons
                  name="headset-outline"
                  size={13}
                  color={colors.blue}
                />

                <Text
                  style={{
                    color: colors.blue,
                    fontSize: 10,
                    fontWeight: "900",
                  }}
                >
                  SaMi Support
                </Text>
              </View>
            ) : null}

            <Text
              style={{
                color: isCustomer
                  ? outgoingText
                  : colors.text,
                fontSize: 13,
                lineHeight: 19,
              }}
            >
              {item.message.startsWith("I need help with: ")
                ? item.message.slice("I need help with: ".length)
                : item.message}
            </Text>

            <Text
              style={{
                color: isCustomer
                  ? isDark
                    ? colors.paper
                    : "rgba(255,255,255,0.75)"
                  : colors.textMuted,
                fontSize: 9,
                textAlign: "right",
                marginTop: 6,
              }}
            >
              {formatMessageTime(item.created_at)}
            </Text>
          </View>
        </View>
      );
    },
    [colors, isDark],
  );

  /* =========================================================
     LOADING AND ERROR STATES
  ========================================================= */

  const renderUnavailable = (
    title: string,
    description: string,
    canRetry: boolean,
  ) => (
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
        name="chatbubble-ellipses-outline"
        size={42}
        color={colors.textMuted}
      />

      <Text
        style={{
          color: colors.text,
          fontSize: 18,
          fontWeight: "900",
          textAlign: "center",
        }}
      >
        {title}
      </Text>

      <Text
        style={{
          color: colors.textMuted,
          fontSize: 13,
          lineHeight: 20,
          textAlign: "center",
        }}
      >
        {description}
      </Text>

      {canRetry ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => void loadConversation()}
          style={{
            minHeight: 46,
            paddingHorizontal: 24,
            borderRadius: 14,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.blue,
          }}
        >
          <Text
            style={{
              color: "#FFFFFF",
              fontWeight: "800",
            }}
          >
            Try again
          </Text>
        </Pressable>
      ) : (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.back()}
          style={{
            minHeight: 46,
            paddingHorizontal: 24,
            borderRadius: 14,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.blue,
          }}
        >
          <Text
            style={{
              color: "#FFFFFF",
              fontWeight: "800",
            }}
          >
            Return to errand
          </Text>
        </Pressable>
      )}
    </View>
  );

  /* =========================================================
     MAIN RENDER
  ========================================================= */

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{
        flex: 1,
        backgroundColor: colors.surface,
      }}
    >
      <StatusBar
        animated
        style={isDark ? "light" : "dark"}
      />

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={
          Platform.OS === "ios"
            ? "padding"
            : "height"
        }
        keyboardVerticalOffset={
          Platform.OS === "ios"
            ? insets.top + 8
            : 0
        }
      >
        {/* CHAT HEADER */}

        <View
          style={{
            minHeight: 76,
            paddingHorizontal: 15,
            paddingVertical: 10,
            flexDirection: "row",
            alignItems: "center",
            gap: 11,
            backgroundColor: colors.surface,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back to errand"
            onPress={() => router.back()}
            style={{
              width: 42,
              height: 42,
              borderRadius: 14,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.input,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
          </Pressable>

          <View
            style={{
              width: 42,
              height: 42,
              borderRadius: 15,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.blueSoft,
            }}
          >
            <Ionicons
              name="headset"
              size={21}
              color={colors.blue}
            />
          </View>

          <View
            style={{
              flex: 1,
              minWidth: 0,
              gap: 3,
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                color: colors.text,
                fontSize: 16,
                fontWeight: "900",
              }}
            >
              Get help with errand
            </Text>

            <Text
              numberOfLines={1}
              style={{
                color: colors.textMuted,
                fontSize: 11,
              }}
            >
              {ticket?.public_code ||
                errand?.public_code ||
                "SaMi Customer Support"}
            </Text>
          </View>
        </View>

        {/* INITIAL LOADING */}

        {loading ? (
          <View
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              gap: 11,
            }}
          >
            <ActivityIndicator
              size="large"
              color={colors.blue}
            />

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 12,
              }}
            >
              Opening your errand conversation...
            </Text>
          </View>
        ) : !errand ? (
          renderUnavailable(
            "Errand unavailable",
            loadError || "We could not identify this errand.",
            true,
          )
        ) : notCompleted ? (
          renderUnavailable(
            "Support unavailable",
            "Get Help is available only after the errand has been completed.",
            false,
          )
        ) : loadError ? (
          renderUnavailable(
            "Conversation unavailable",
            loadError,
            true,
          )
        ) : (
          <>
            {/* MESSAGE HISTORY AND STARTERS */}

            <FlatList
              ref={listRef}
              style={{
                flex: 1,
                backgroundColor: colors.surface,
              }}
              data={messages}
              keyExtractor={(item) => String(item.id)}
              renderItem={renderMessage}
              ListHeaderComponent={renderErrandIdentity}
              ListEmptyComponent={renderInitialConversation}
              ListFooterComponent={
                messageError ? (
                  <View
                    style={{
                      marginTop: 5,
                      marginBottom: 12,
                      borderRadius: 12,
                      padding: 11,
                      backgroundColor: colors.dangerSoft,
                    }}
                  >
                    <Text
                      style={{
                        color: colors.red,
                        fontSize: 11,
                        lineHeight: 17,
                      }}
                    >
                      {messageError}
                    </Text>
                      </View>
  ) : undefined
}
              
              contentContainerStyle={{
                flexGrow: 1,
                paddingHorizontal: 14,
                paddingTop: 8,
                paddingBottom: 18,
              }}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={
                Platform.OS === "ios"
                  ? "interactive"
                  : "on-drag"
              }
              onScroll={({ nativeEvent }) => {
                const distanceFromBottom =
                  nativeEvent.contentSize.height -
                  (
                    nativeEvent.contentOffset.y +
                    nativeEvent.layoutMeasurement.height
                  );

                nearBottomRef.current =
                  distanceFromBottom < 140;
              }}
              onContentSizeChange={() => {
                if (!nearBottomRef.current) return;

                requestAnimationFrame(() => {
                  listRef.current?.scrollToEnd({
                    animated: true,
                  });
                });
              }}
              scrollEventThrottle={16}
              showsVerticalScrollIndicator={false}
            />

            {/* MESSAGE COMPOSER */}

            <View
              style={{
                paddingHorizontal: 12,
                paddingTop: 10,
                paddingBottom: Math.max(
                  insets.bottom,
                  10,
                ),
                backgroundColor: colors.surface,
                borderTopWidth: 1,
                borderTopColor: colors.border,
              }}
            >
              <View
                style={{
                  minHeight: 54,
                  maxHeight: 135,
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
                  placeholder="Write a message..."
                  placeholderTextColor={colors.textMuted}
                  multiline
                  maxLength={4000}
                  editable={!sending}
                  blurOnSubmit={false}
                  returnKeyType="default"
                  textAlignVertical="center"
                  accessibilityLabel="Write a message to SaMi Support"
                  style={{
                    flex: 1,
                    minHeight: 40,
                    maxHeight: 120,
                    paddingTop: 9,
                    paddingBottom: 8,
                    color: colors.text,
                    fontSize: 14,
                    lineHeight: 20,
                  }}
                />

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Send message"
                  disabled={!draft.trim() || sending}
                  onPress={() => void sendMessage()}
                  style={{
                    width: 43,
                    height: 43,
                    borderRadius: 14,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: colors.blue,
                    opacity:
                      !draft.trim() || sending
                        ? 0.45
                        : 1,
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

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 9,
                  textAlign: "center",
                  marginTop: 7,
                }}
              >
                SaMi Support · This conversation is linked to
                your errand
              </Text>
            </View>
          </>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}