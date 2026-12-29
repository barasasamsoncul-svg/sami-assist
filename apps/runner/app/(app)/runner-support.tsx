import { useCallback, useEffect, useState } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { apiRequest } from "@/api";
import { useRunnerTheme, type RunnerThemeColors } from "@/theme";
import { runnerRadii, runnerSpacing, runnerTypography } from "@/theme";

type RunnerSupportTicket = {
  id: string;
  public_code: string;
  category: string;
  subject: string;
  status: string;
  runner_tier_snapshot: string;
  support_priority: number;
  support_response_target_minutes: number | null;
  response_due_at: string | null;
  first_response_at: string | null;
  created_at: string;
  updated_at: string;
  latest_message?: string | null;
};

type RunnerSupportMessage = {
  id: number | string;
  sender_role: "runner" | "admin";
  sender_name: string;
  message: string;
  created_at: string;
};

type TicketDetail = {
  ticket: RunnerSupportTicket;
  messages: RunnerSupportMessage[];
};

type TicketListResponse = {
  ok: boolean;
  error?: string;
  tickets?: RunnerSupportTicket[];
};

type TicketDetailResponse = {
  ok: boolean;
  error?: string;
  ticket?: RunnerSupportTicket;
  messages?: RunnerSupportMessage[];
};

const CATEGORIES = [
  { value: "errand", label: "Errand" },
  { value: "payment", label: "Payment" },
  { value: "account", label: "Account" },
  { value: "technical", label: "Technical" },
  { value: "other", label: "Other" },
] as const;

function dateLabel(value: string | null | undefined) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });
}

function card(colors: RunnerThemeColors) {
  return {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.md,
    gap: runnerSpacing.sm,
  } as const;
}

export default function RunnerSupportScreen() {
  const { colors } = useRunnerTheme();
  const insets = useSafeAreaInsets();
  const [tickets, setTickets] = useState<RunnerSupportTicket[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [category, setCategory] = useState<(typeof CATEGORIES)[number]["value"]>("errand");
  const [subject, setSubject] = useState("");
  const [openingMessage, setOpeningMessage] = useState("");
  const [reply, setReply] = useState("");

  const [showNewRequest, setShowNewRequest] = useState(false);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<TicketListResponse>("/api/runner/support/tickets");
      if (!result.ok || !Array.isArray(result.tickets)) {
        throw new Error(result.error || "Your support requests could not be loaded.");
      }
      setTickets(result.tickets);
      if (selectedId && !result.tickets.some((ticket) => ticket.id === selectedId)) {
        setSelectedId("");
        setDetail(null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your support requests could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  const loadDetail = useCallback(async (ticketId: string) => {
    if (!ticketId) {
      setDetail(null);
      return;
    }
    setError("");
    try {
      const result = await apiRequest<TicketDetailResponse>(
        `/api/runner/support/tickets?id=${encodeURIComponent(ticketId)}`,
      );
      if (!result.ok || !result.ticket || !Array.isArray(result.messages)) {
        throw new Error(result.error || "This support conversation could not be loaded.");
      }
      setDetail({ ticket: result.ticket, messages: result.messages });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "This support conversation could not be loaded.");
    }
  }, []);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  async function createRequest() {
    if (subject.trim().length < 5 || !openingMessage.trim()) {
      setError("Enter a subject of at least 5 characters and describe the issue.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{
        ok: boolean;
        error?: string;
        ticket?: RunnerSupportTicket & { id: string };
        message?: string;
      }>("/api/runner/support/tickets", {
        method: "POST",
        body: { category, subject: subject.trim(), message: openingMessage.trim() },
      });
      if (!result.ok || !result.ticket?.id) {
        throw new Error(result.error || "Your support request could not be sent.");
      }
      setSubject("");
      setOpeningMessage("");
      setShowNewRequest(false);
      setSelectedId(result.ticket.id);
      setNotice(result.message || "Your request has been sent to SaMi Support.");
      await loadTickets();
      await loadDetail(result.ticket.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your support request could not be sent.");
    } finally {
      setSaving(false);
    }
  }

  async function sendReply() {
    if (!selectedId || !reply.trim()) {
      setError("Enter a message before sending.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{ ok: boolean; error?: string; message?: string }>(
        `/api/runner/support/tickets/${encodeURIComponent(selectedId)}/messages`,
        { method: "POST", body: { message: reply.trim() } },
      );
      if (!result.ok) throw new Error(result.error || "Your reply could not be sent.");
      setReply("");
      setNotice(result.message || "Your reply has been sent.");
      await Promise.all([loadTickets(), loadDetail(selectedId)]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your reply could not be sent.");
    } finally {
      setSaving(false);
    }
  }

  const inputStyle = {
    minHeight: 46,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: runnerRadii.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    backgroundColor: colors.surfaceRaised,
    fontSize: 14,
  } as const;

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <View style={{
        paddingTop: insets.top + runnerSpacing.xs,
        paddingHorizontal: runnerSpacing.md,
        paddingBottom: runnerSpacing.md,
        flexDirection: "row",
        alignItems: "center",
        gap: runnerSpacing.md,
        borderBottomWidth: 1,
        borderBottomColor: colors.divider,
        backgroundColor: colors.surface,
      }}>
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={{ width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceRaised }}
        >
          <Ionicons name="arrow-back" size={21} color={colors.icon} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.text, fontSize: 18, fontWeight: "800" }}>SaMi Support</Text>
          <Text style={{ color: colors.textMuted, fontSize: 12 }}>Your tier priority is applied to new support requests.</Text>
        </View>
        <Pressable onPress={() => void loadTickets()} accessibilityRole="button" accessibilityLabel="Refresh support tickets">
          <Ionicons name="refresh-outline" size={22} color={colors.icon} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ padding: runnerSpacing.md, paddingBottom: insets.bottom + 36, gap: runnerSpacing.md }}>
        {error ? <View style={[card(colors), { borderColor: colors.red }]}><Text style={{ color: colors.red }}>{error}</Text></View> : null}
        {notice ? <View style={card(colors)}><Text style={{ color: colors.success }}>{notice}</Text></View> : null}

        {detail ? (
          <View style={card(colors)}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
              <Text style={{ color: colors.text, fontSize: 16, fontWeight: "800" }}>{detail.ticket.public_code}</Text>
              <Text style={{ color: colors.textMuted, fontSize: 12, textTransform: "capitalize" }}>{detail.ticket.status.replaceAll("_", " ")}</Text>
            </View>
            <Text style={{ color: colors.text, fontSize: 16, fontWeight: "700" }}>{detail.ticket.subject}</Text>
            <Text style={{ color: colors.textMuted, fontSize: 12 }}>
              {detail.ticket.runner_tier_snapshot} tier · Support priority {detail.ticket.support_priority}
            </Text>
            {detail.ticket.support_response_target_minutes ? (
              <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                First-response target: {detail.ticket.support_response_target_minutes} minutes · Due {dateLabel(detail.ticket.response_due_at)}
              </Text>
            ) : null}
            <Text style={{ color: colors.textMuted, fontSize: 12 }}>
              First response: {dateLabel(detail.ticket.first_response_at)}
            </Text>
            <View style={{ gap: 10, marginTop: 8 }}>
              {detail.messages.map((item) => (
                <View key={item.id} style={{
                  alignSelf: item.sender_role === "runner" ? "flex-end" : "flex-start",
                  maxWidth: "92%",
                  padding: 12,
                  borderRadius: runnerRadii.md,
                  backgroundColor: item.sender_role === "runner" ? colors.blueSoft : colors.surfaceRaised,
                  borderWidth: 1,
                  borderColor: colors.border,
                  gap: 5,
                }}>
                  <Text style={{ color: colors.text, fontSize: 11, fontWeight: "800" }}>{item.sender_name}</Text>
                  <Text style={{ color: colors.text, fontSize: 14 }}>{item.message}</Text>
                  <Text style={{ color: colors.textMuted, fontSize: 10 }}>{dateLabel(item.created_at)}</Text>
                </View>
              ))}
            </View>
            {!["resolved", "closed"].includes(detail.ticket.status) ? (
              <View style={{ gap: 8, marginTop: 12 }}>
                <TextInput
                  value={reply}
                  onChangeText={setReply}
                  multiline
                  maxLength={4000}
                  placeholder="Write a reply…"
                  placeholderTextColor={colors.textMuted}
                  style={[inputStyle, { minHeight: 90, textAlignVertical: "top" }]}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={saving || !reply.trim()}
                  onPress={() => void sendReply()}
                  style={{ minHeight: 46, borderRadius: runnerRadii.md, backgroundColor: colors.blue, alignItems: "center", justifyContent: "center", opacity: saving || !reply.trim() ? 0.55 : 1 }}
                >
                  <Text style={{ color: "#FFFFFF", fontWeight: "800" }}>{saving ? "Sending…" : "Send reply"}</Text>
                </Pressable>
              </View>
            ) : (
              <Text style={{ color: colors.textMuted, fontSize: 12 }}>This support request is closed. Start a new request for further help.</Text>
            )}
            <Pressable onPress={() => { setSelectedId(""); setDetail(null); }} accessibilityRole="button" style={{ paddingVertical: 8 }}>
              <Text style={{ color: colors.blue, fontWeight: "700" }}>Back to my requests</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <View style={card(colors)}>
              <Text style={{ color: colors.text, fontSize: 16, fontWeight: "800" }}>My support requests</Text>
              <Text style={{ color: colors.textMuted, fontSize: 13 }}>Requests are prioritised using the tier you hold when you submit them.</Text>
              <Pressable
                onPress={() => setShowNewRequest((value) => !value)}
                accessibilityRole="button"
                style={{ minHeight: 44, borderWidth: 1, borderColor: colors.blue, borderRadius: runnerRadii.md, alignItems: "center", justifyContent: "center" }}
              >
                <Text style={{ color: colors.blue, fontWeight: "800" }}>{showNewRequest ? "Cancel new request" : "Create support request"}</Text>
              </Pressable>
            </View>
            {showNewRequest ? (
              <View style={card(colors)}>
                <Text style={{ color: colors.text, fontWeight: "800" }}>New support request</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {CATEGORIES.map((item) => {
                    const selected = category === item.value;
                    return (
                      <Pressable
                        key={item.value}
                        onPress={() => setCategory(item.value)}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        style={{ paddingHorizontal: 12, paddingVertical: 9, borderWidth: 1, borderColor: selected ? colors.blue : colors.border, borderRadius: runnerRadii.md, backgroundColor: selected ? colors.blueSoft : colors.surfaceRaised }}
                      >
                        <Text style={{ color: selected ? colors.blue : colors.text, fontWeight: "700", fontSize: 12 }}>{item.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                <TextInput value={subject} onChangeText={setSubject} maxLength={160} placeholder="Subject" placeholderTextColor={colors.textMuted} style={inputStyle} />
                <TextInput value={openingMessage} onChangeText={setOpeningMessage} multiline maxLength={4000} placeholder="Describe what you need help with…" placeholderTextColor={colors.textMuted} style={[inputStyle, { minHeight: 110, textAlignVertical: "top" }]} />
                <Pressable
                  accessibilityRole="button"
                  disabled={saving || subject.trim().length < 5 || !openingMessage.trim()}
                  onPress={() => void createRequest()}
                  style={{ minHeight: 46, borderRadius: runnerRadii.md, backgroundColor: colors.blue, alignItems: "center", justifyContent: "center", opacity: saving || subject.trim().length < 5 || !openingMessage.trim() ? 0.55 : 1 }}
                >
                  <Text style={{ color: "#FFFFFF", fontWeight: "800" }}>{saving ? "Submitting…" : "Submit request"}</Text>
                </Pressable>
              </View>
            ) : null}
            <View style={card(colors)}>
              <Text style={{ color: colors.text, fontWeight: "800" }}>Request history</Text>
              {loading ? <Text style={{ color: colors.textMuted }}>Loading support requests…</Text> : null}
              {!loading && tickets.length === 0 ? <Text style={{ color: colors.textMuted }}>You have not submitted a support request yet.</Text> : null}
              {tickets.map((ticket) => (
                <Pressable
                  key={ticket.id}
                  onPress={() => { setSelectedId(ticket.id); setNotice(""); setError(""); }}
                  accessibilityRole="button"
                  style={{ paddingVertical: 12, borderTopWidth: 1, borderTopColor: colors.divider, gap: 4 }}
                >
                  <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ color: colors.text, fontWeight: "800", flex: 1 }}>{ticket.subject}</Text>
                    <Text style={{ color: colors.textMuted, fontSize: 11, textTransform: "capitalize" }}>{ticket.status.replaceAll("_", " ")}</Text>
                  </View>
                  <Text style={{ color: colors.textMuted, fontSize: 11 }}>
                    {ticket.public_code} · {ticket.runner_tier_snapshot} · Priority {ticket.support_priority}
                  </Text>
                  <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: 12 }}>{ticket.latest_message || ticket.category}</Text>
                </Pressable>
              ))}
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}
