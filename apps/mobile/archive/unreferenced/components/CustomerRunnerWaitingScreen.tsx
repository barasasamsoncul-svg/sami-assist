import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, SafeAreaView, ScrollView, StatusBar, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSaMiTheme } from "@/theme";
import { retryCustomerErrandDispatch } from "@/features/errands/customer-lifecycle-api";
import { useCustomerErrandLifecycle } from "@/features/errands/useCustomerErrandLifecycle";

export default function CustomerRunnerWaitingScreen() {
  const params = useLocalSearchParams<{ id?: string | string[]; publicCode?: string; paymentNotice?: string; paymentNeedsAttention?: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id || "";
  const { colors, common, spacing, isDark, showOverlay, hideOverlay } = useSaMiTheme();
  const lifecycle = useCustomerErrandLifecycle({ errandId: id, pollingInterval: 4000 });
  const [retrying, setRetrying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const secondsLeft = lifecycle.dispatch?.remainingSeconds ?? 300;
  const paymentNotice = typeof params.paymentNotice === "string" ? params.paymentNotice : "";
  const formattedTime = useMemo(() => {
    const minutes = Math.floor(secondsLeft / 60);
    const seconds = secondsLeft % 60;
    return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, "0")}` : `0:${String(seconds).padStart(2, "0")}`;
  }, [secondsLeft]);

  useEffect(() => {
    if (!id || !lifecycle.lifecycle || !lifecycle.dispatch) return;
    const accepted = lifecycle.dispatch.status === "accepted" &&
      ["accepted", "in_progress", "completion_submitted"].includes(lifecycle.status || "") &&
      lifecycle.runner !== null;
    if (accepted) {
      router.replace({ pathname: "/(app)/errand/[id]/tracking", params: { id } } as never);
      return;
    }
    if (lifecycle.status === "cancelled") {
      router.replace({ pathname: "/(app)/errand/[id]", params: { id, details: "1" } } as never);
    }
  }, [id, lifecycle.lifecycle, lifecycle.dispatch, lifecycle.status, lifecycle.runner]);

  async function retrySearch() {
    if (retrying || !id) return;
    setRetrying(true);
    try {
      await retryCustomerErrandDispatch(id);
      await lifecycle.refresh();
      showOverlay({ type: "success", title: "Runner search restarted", message: "SaMi is looking for a Runner again.", showState: true, primaryAction: { label: "Continue", onClick: hideOverlay } });
    } catch (error) {
      showOverlay({ type: "error", title: "Could not retry", message: error instanceof Error ? error.message : "SaMi could not restart Runner dispatch. Please try again.", showState: false });
    } finally { setRetrying(false); }
  }

  async function cancelSearch() {
    if (cancelling || !id) return;
    showOverlay({
      type: "warning", title: "Cancel this delivery?", message: "SaMi will stop the active Runner search and withdraw any outstanding offer. This request will be cancelled.", showState: false,
      primaryAction: { label: "Cancel delivery", onClick: async () => {
        hideOverlay(); setCancelling(true);
        const ok = await lifecycle.cancel({ reason: "Customer cancelled while waiting for Runner acceptance." });
        setCancelling(false);
        if (ok) router.replace({ pathname: "/(app)/errand/[id]", params: { id, details: "1" } } as never);
        else showOverlay({ type: "error", title: "Cancellation failed", message: lifecycle.error || "SaMi could not cancel this delivery. Refresh and try again.", showState: false });
      } },
      secondaryAction: { label: "Keep waiting", onClick: hideOverlay },
    });
  }

  const exhausted = lifecycle.dispatch?.status === "exhausted";
  const acceptedButSyncing = lifecycle.dispatch?.status === "accepted" && !lifecycle.runner;
  const cancelled = lifecycle.dispatch?.status === "cancelled" || lifecycle.status === "cancelled";
  const busy = lifecycle.loading || lifecycle.refreshing;

  return (
    <SafeAreaView style={[common.screen, { backgroundColor: colors.paper }]}>
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} />
      <ScrollView contentContainerStyle={[common.content, { flexGrow: 1, justifyContent: "center", paddingBottom: spacing.xxxl }]}>
        <View style={{ alignItems: "center", gap: spacing.lg, marginBottom: spacing.xl }}>
          <View style={{ width: 76, height: 76, borderRadius: 24, backgroundColor: colors.navy === "#A8C9F4" ? "#000535" : "#000535", alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: "#FFFFFF", fontWeight: "900", fontSize: 23, letterSpacing: -1 }}>SaMi</Text>
          </View>
          <Text style={[common.eyebrow, { textAlign: "center" }]}>PICK UP & DELIVER</Text>
          <Text style={[common.title, { textAlign: "center", fontSize: 25 }]}>{exhausted ? "No Runner available" : cancelled ? "Delivery cancelled" : acceptedButSyncing ? "Runner accepted" : "Finding your Runner"}</Text>
          <Text style={[common.subtitle, { textAlign: "center" }]}>{exhausted ? "We couldn't find an available Runner within five minutes. You can retry this same delivery." : cancelled ? "Your Runner search has been stopped." : acceptedButSyncing ? "A Runner has accepted. SaMi is connecting the accepted Runner details before opening Live Tracking." : "SaMi is matching your delivery with an eligible nearby Runner. We’ll move to Live Tracking as soon as a Runner accepts."}</Text>
        </View>

        <View style={[common.card, { alignItems: "center", paddingVertical: spacing.xl, gap: spacing.md }]}>
          {exhausted ? (
            <View style={{ width: 62, height: 62, borderRadius: 31, backgroundColor: colors.warningSoft, alignItems: "center", justifyContent: "center" }}><Ionicons name="search-outline" size={30} color={colors.warning} /></View>
          ) : cancelled ? (
            <View style={{ width: 62, height: 62, borderRadius: 31, backgroundColor: colors.dangerSoft, alignItems: "center", justifyContent: "center" }}><Ionicons name="close-circle-outline" size={30} color={colors.red} /></View>
          ) : <ActivityIndicator size="large" color={colors.blue} />}
          <Text style={{ color: colors.text, fontSize: 16, fontWeight: "900" }}>{exhausted ? "Search window ended" : cancelled ? "Search stopped" : acceptedButSyncing ? "Connecting your Runner" : "Searching nearby Runners"}</Text>
          {!exhausted && !cancelled && !acceptedButSyncing ? <Text style={{ color: colors.navy, fontSize: 32, fontWeight: "900", fontVariant: ["tabular-nums"] }}>{formattedTime}</Text> : null}
          {!exhausted && !cancelled && !acceptedButSyncing ? <Text style={common.subtitle}>Time remaining in this search</Text> : null}
          <View style={{ width: "100%", height: 7, borderRadius: 9, backgroundColor: colors.blueSoft, overflow: "hidden" }}>
            <View style={{ height: 7, width: `${Math.max(0, Math.min(100, (secondsLeft / 300) * 100))}%`, backgroundColor: colors.blue, borderRadius: 9 }} />
          </View>
          <Text style={[common.subtitle, { textAlign: "center", fontSize: 12 }]}>Reference: {params.publicCode || lifecycle.lifecycle?.errand.publicCode || id}</Text>
        </View>

        {paymentNotice ? <View style={[common.card, { gap: spacing.xs }]}><Text style={common.label}>Payment update</Text><Text style={common.subtitle}>{paymentNotice}</Text></View> : null}
        {lifecycle.error ? <Text style={common.error}>{lifecycle.error}</Text> : null}
        {busy && !lifecycle.lifecycle ? <ActivityIndicator color={colors.blue} /> : null}

        {exhausted ? (
          <Pressable disabled={retrying} onPress={retrySearch} style={[common.primaryButton, retrying && { opacity: 0.6 }]}>
            {retrying ? <ActivityIndicator color={common.primaryButtonText.color} /> : <Text style={common.primaryButtonText}>Retry Runner search</Text>}
          </Pressable>
        ) : null}
        {!exhausted && !cancelled && !acceptedButSyncing ? (
          <Pressable disabled={cancelling} onPress={cancelSearch} style={common.secondaryButton}>
            <Text style={common.secondaryButtonText}>{cancelling ? "Cancelling…" : "Cancel delivery"}</Text>
          </Pressable>
        ) : null}
        {cancelled ? <Pressable onPress={() => router.replace("/(app)/errands" as never)} style={common.primaryButton}><Text style={common.primaryButtonText}>My errands</Text></Pressable> : null}
      </ScrollView>
    </SafeAreaView>
  );
}
