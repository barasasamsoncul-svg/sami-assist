
import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { dispatchGet } from "@/api";
import { useSaMiTheme } from "@/theme";

import {
  type CustomerPaymentMethod,
  loadCustomerPaymentPreferences,
  saveCustomerPaymentPreferences,
  normalizeCustomerMpesaPhone,
  formatCustomerMpesaPhone,
} from "@/features/payments/payment-preferences";

type Payment = {
  id: string;
  record_type: string;
  amount: number | string;
  currency?: string;
  method: string;
  reference?: string | null;
  status: string;
  notes?: string | null;
  created_at: string;
  public_code?: string;
  title?: string;
  errand_status?: string;
  customer_name?: string;
  provider_name?: string;
};

type Notice = {
  type: "success" | "error";
  message: string;
};

const readable = (value: string) =>
  (value || "")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (character) =>
      character.toUpperCase(),
    );

function formatMoney(
  amount: number | string,
  currency = "KES",
) {
  const value = Number(amount || 0);

  return `${currency} ${
    (Number.isFinite(value) ? value : 0).toLocaleString(
      "en-KE",
      { maximumFractionDigits: 2 },
    )
  }`;
}

export default function PaymentsScreen() {
  const { colors, mode, common } = useSaMiTheme();
  const insets = useSafeAreaInsets();

  const isDark = mode === "dark";
  const buttonTextColor = isDark
    ? "#081321"
    : "#FFFFFF";

  // Customer payment preferences
  const [preferredMethod, setPreferredMethod] =
    useState<CustomerPaymentMethod>("cash");

  const [mpesaPhone, setMpesaPhone] = useState("");

  const [initialMethod, setInitialMethod] =
    useState<CustomerPaymentMethod>("cash");

  const [initialPhone, setInitialPhone] = useState("");

  const [preferencesLoading, setPreferencesLoading] =
    useState(true);

  const [savingPreferences, setSavingPreferences] =
    useState(false);

  const [preferenceNotice, setPreferenceNotice] =
    useState<Notice | null>(null);

  // Payment history
  const [items, setItems] = useState<Payment[]>([]);

  const [historyBusy, setHistoryBusy] =
    useState(true);

  const [historyError, setHistoryError] =
    useState("");

  // Load locally secured preferences
  const loadPreferences = useCallback(async () => {
    setPreferencesLoading(true);

    try {
      const saved =
        await loadCustomerPaymentPreferences();

      const phone = saved.mpesaPhone
        ? formatCustomerMpesaPhone(saved.mpesaPhone)
        : "";

      setPreferredMethod(saved.preferredMethod);
      setMpesaPhone(phone);

      setInitialMethod(saved.preferredMethod);
      setInitialPhone(phone);
    } catch (cause) {
      setPreferenceNotice({
        type: "error",
        message:
          cause instanceof Error
            ? cause.message
            : "Your payment preferences could not be loaded.",
      });
    } finally {
      setPreferencesLoading(false);
    }
  }, []);

  // Preserve the existing server-backed payment history
  const loadHistory = useCallback(async () => {
    setHistoryBusy(true);
    setHistoryError("");

    try {
      const result = await dispatchGet<{
        payments: Payment[];
      }>("payments");

const inAppPayments = (
  Array.isArray(result.payments)
    ? result.payments
    : []
).filter(
  (payment) =>
    payment.method?.trim().toLowerCase() === "m-pesa" &&
    ["service_payment", "refund"].includes(
      payment.record_type,
    ),
);

setItems(inAppPayments);
    } catch (cause) {
      setHistoryError(
        cause instanceof Error
          ? cause.message
          : "Payment history could not be loaded.",
      );
    } finally {
      setHistoryBusy(false);
    }
  }, []);

  // Refresh both settings and history whenever
  // the customer opens the Payment screen.
  useFocusEffect(
    useCallback(() => {
      void loadPreferences();
      void loadHistory();
    }, [loadPreferences, loadHistory]),
  );

  const refresh = useCallback(() => {
    void loadPreferences();
    void loadHistory();
  }, [loadPreferences, loadHistory]);

  const currentPhone =
    normalizeCustomerMpesaPhone(mpesaPhone) ??
    mpesaPhone.trim();

  const savedPhone =
    normalizeCustomerMpesaPhone(initialPhone) ??
    initialPhone.trim();

  const hasChanges =
    preferredMethod !== initialMethod ||
    currentPhone !== savedPhone;

  // Save device-secure payment preferences
  async function savePreferences() {
    if (savingPreferences) return;

    setSavingPreferences(true);
    setPreferenceNotice(null);

    try {
      await saveCustomerPaymentPreferences({
        preferredMethod,
        mpesaPhone,
      });

      const normalizedPhone =
        normalizeCustomerMpesaPhone(mpesaPhone);

      const displayPhone = normalizedPhone
        ? formatCustomerMpesaPhone(normalizedPhone)
        : "";

      setMpesaPhone(displayPhone);
      setInitialPhone(displayPhone);
      setInitialMethod(preferredMethod);

      setPreferenceNotice({
        type: "success",
        message:
          "Your payment preferences have been saved securely on this device.",
      });
    } catch (cause) {
      setPreferenceNotice({
        type: "error",
        message:
          cause instanceof Error
            ? cause.message
            : "Your payment preferences could not be saved.",
      });
    } finally {
      setSavingPreferences(false);
    }
  }


  function MethodOption({
    method,
    title,
    description,
    icon,
  }: {
    method: CustomerPaymentMethod;
    title: string;
    description: string;
    icon: "cash-outline" | "phone-portrait-outline";
  }) {
    const selected = preferredMethod === method;

    return (
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ selected }}
        onPress={() => {
          setPreferredMethod(method);
          setPreferenceNotice(null);
        }}
        style={({ pressed }) => ({
          flex: 1,
          minHeight: 112,
          padding: 13,
          borderRadius: 16,
          borderWidth: selected ? 2 : 1,
          borderColor: selected
            ? colors.blue
            : colors.border,
          backgroundColor: selected
            ? colors.blueSoft
            : colors.surfaceElevated,
          justifyContent: "space-between",
          opacity: pressed ? 0.75 : 1,
        })}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <Ionicons
            name={icon}
            size={23}
            color={selected ? colors.blue : colors.muted}
          />

          <Ionicons
            name={
              selected
                ? "radio-button-on"
                : "radio-button-off"
            }
            size={20}
            color={
              selected
                ? colors.blue
                : colors.muted
            }
          />
        </View>

        <View style={{ gap: 4 }}>
          <Text
            style={{
              color: colors.text,
              fontSize: 14,
              fontWeight: "900",
            }}
          >
            {title}
          </Text>

          <Text
            style={{
              color: colors.textMuted,
              fontSize: 11,
              lineHeight: 16,
            }}
          >
            {description}
          </Text>
        </View>
      </Pressable>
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
        barStyle={
          isDark ? "light-content" : "dark-content"
        }
      />

      <KeyboardAvoidingView
        style={{
          flex: 1,
          backgroundColor: colors.paper,
        }}
        behavior={
          Platform.OS === "ios"
            ? "padding"
            : "height"
        }
        keyboardVerticalOffset={
          Platform.OS === "ios" ? insets.top : 0
        }
      >
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: 20,
            paddingTop: 16,
            paddingBottom:
              Math.max(insets.bottom, 24) + 100,
            gap: 20,
            backgroundColor: colors.paper,
          }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={
            Platform.OS === "ios"
              ? "interactive"
              : "on-drag"
          }
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={
                preferencesLoading || historyBusy
              }
              onRefresh={refresh}
              tintColor={colors.blue}
            />
          }
        >
          {/* SCREEN TITLE */}

          <View style={{ gap: 6 }}>
            <Text
              style={{
                color: colors.blue,
                fontSize: 11,
                fontWeight: "900",
                letterSpacing: 1.2,
              }}
            >
              ACCOUNT
            </Text>

            <Text
              style={{
                color: colors.text,
                fontSize: 27,
                fontWeight: "900",
                letterSpacing: -0.6,
              }}
            >
              Payments
            </Text>

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 13,
                lineHeight: 19,
              }}
            >
              Manage your payment preferences and
              review your payment activity.
            </Text>
          </View>

          {/* PAYMENT PREFERENCES */}

          <View style={common.card}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
              }}
            >
              <Ionicons
                name="card-outline"
                size={22}
                color={colors.blue}
              />

              <Text
                style={{
                  flex: 1,
                  color: colors.text,
                  fontSize: 17,
                  fontWeight: "900",
                }}
              >
                Payment preferences
              </Text>
            </View>

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 12,
                lineHeight: 19,
              }}
            >
              Choose how you prefer to pay for
              your errands.
            </Text>

            {preferencesLoading ? (
              <View
                style={{
                  paddingVertical: 20,
                  alignItems: "center",
                  gap: 9,
                }}
              >
                <ActivityIndicator color={colors.blue} />

                <Text
                  style={{
                    color: colors.textMuted,
                    fontSize: 12,
                  }}
                >
                  Loading your preferences...
                </Text>
              </View>
            ) : (
              <>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 12,
                    fontWeight: "900",
                    marginTop: 5,
                  }}
                >
                  PREFERRED PAYMENT METHOD
                </Text>

                <View
                  accessibilityRole="radiogroup"
                  style={{
                    flexDirection: "row",
                    gap: 10,
                  }}
                >
                  <MethodOption
                    method="cash"
                    title="Cash"
                    description="Pay using cash."
                    icon="cash-outline"
                  />

                  <MethodOption
                    method="in_app"
                    title="M-PESA"
                    description="Receive an STK Push on your phone."
                    icon="phone-portrait-outline"
                  />
                </View>

                {/* DEFAULT M-PESA NUMBER */}

                <View style={{ gap: 8 }}>
                  <Text
                    style={{
                      color: colors.text,
                      fontSize: 12,
                      fontWeight: "900",
                    }}
                  >
                    DEFAULT M-PESA NUMBER
                  </Text>

                  <TextInput
                    value={mpesaPhone}
                    onChangeText={(value) => {
                      setMpesaPhone(value);
                      setPreferenceNotice(null);
                    }}
                    placeholder="0712345678"
                    placeholderTextColor={colors.muted}
                    keyboardType="phone-pad"
                    autoComplete="tel"
                    maxLength={16}
                    editable={!savingPreferences}
                    selectionColor={colors.blue}
                    keyboardAppearance={
                      isDark ? "dark" : "light"
                    }
                    style={{
                      minHeight: 52,
                      borderWidth: 1,
                      borderColor: colors.border,
                      borderRadius: 13,
                      backgroundColor: colors.input,
                      paddingHorizontal: 14,
                      color: colors.text,
                      fontSize: 15,
                    }}
                  />

                  <Text
                    style={{
                      color: colors.textMuted,
                      fontSize: 11,
                      lineHeight: 17,
                    }}
                  >
                    Enter a Kenyan Safaricom-compatible
                    number, for example 0712345678
                    or 254712345678.
                  </Text>
                </View>

                {/* SECURITY INFORMATION */}

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    gap: 9,
                    padding: 12,
                    borderRadius: 13,
                    backgroundColor: colors.blueSoft,
                  }}
                >
                  <Ionicons
                    name="shield-checkmark-outline"
                    size={18}
                    color={colors.blue}
                  />

                  <Text
                    style={{
                      flex: 1,
                      color: colors.text,
                      fontSize: 11,
                      lineHeight: 18,
                    }}
                  >
                    Your preferred method and M-PESA
                    number are saved securely on this
                    device. SaMi does not store your
                    M-PESA PIN or banking credentials.
                  </Text>
                </View>

                {/* SAVE FEEDBACK */}

                {preferenceNotice ? (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "flex-start",
                      gap: 8,
                      padding: 11,
                      borderRadius: 12,
                      backgroundColor:
                        preferenceNotice.type === "success"
                          ? colors.successSoft
                          : colors.dangerSoft,
                    }}
                  >
                    <Ionicons
                      name={
                        preferenceNotice.type === "success"
                          ? "checkmark-circle-outline"
                          : "alert-circle-outline"
                      }
                      size={18}
                      color={
                        preferenceNotice.type === "success"
                          ? colors.success
                          : colors.red
                      }
                    />

                    <Text
                      accessibilityRole={
                        preferenceNotice.type === "error"
                          ? "alert"
                          : "text"
                      }
                      style={{
                        flex: 1,
                        color:
                          preferenceNotice.type === "success"
                            ? colors.success
                            : colors.red,
                        fontSize: 12,
                        lineHeight: 18,
                      }}
                    >
                      {preferenceNotice.message}
                    </Text>
                  </View>
                ) : null}

                {/* SAVE BUTTON */}

                <Pressable
                  accessibilityRole="button"
                  disabled={
                    savingPreferences || !hasChanges
                  }
                  onPress={() => void savePreferences()}
                  style={({ pressed }) => ({
                    minHeight: 51,
                    borderRadius: 14,
                    backgroundColor: colors.blue,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 9,
                    opacity:
                      pressed ||
                      savingPreferences ||
                      !hasChanges
                        ? 0.55
                        : 1,
                  })}
                >
                  {savingPreferences ? (
                    <ActivityIndicator
                      color={buttonTextColor}
                    />
                  ) : (
                    <Ionicons
                      name="save-outline"
                      size={18}
                      color={buttonTextColor}
                    />
                  )}

                  <Text
                    style={{
                      color: buttonTextColor,
                      fontSize: 13,
                      fontWeight: "900",
                    }}
                  >
                    {savingPreferences
                      ? "Saving preferences..."
                      : "Save payment preferences"}
                  </Text>
                </Pressable>
              </>
            )}
          </View>

          {/* PAYMENT HISTORY */}

          <View style={{ gap: 13 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text
                style={{
                  color: colors.text,
                  fontSize: 19,
                  fontWeight: "900",
                }}
              >
                Payment history
              </Text>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 11,
                  fontWeight: "700",
                }}
              >
                {items.length} records
              </Text>
            </View>

            {historyError ? (
              <View style={{ gap: 9 }}>
                <Text style={common.error}>
                  {historyError}
                </Text>

                <Pressable onPress={() => void loadHistory()}>
                  <Text
                    style={{
                      color: colors.blue,
                      fontSize: 12,
                      fontWeight: "900",
                    }}
                  >
                    Try again
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {historyBusy && items.length === 0 ? (
              <View
                style={{
                  paddingVertical: 25,
                  alignItems: "center",
                  gap: 10,
                }}
              >
                <ActivityIndicator color={colors.blue} />

                <Text
                  style={{
                    color: colors.textMuted,
                    fontSize: 12,
                  }}
                >
                  Loading payment history...
                </Text>
              </View>
            ) : null}

            {!historyBusy &&
            items.length === 0 &&
            !historyError ? (
              <View
                style={[
                  common.card,
                  {
                    alignItems: "center",
                    paddingVertical: 27,
                    gap: 9,
                  },
                ]}
              >
                <Ionicons
                  name="receipt-outline"
                  size={31}
                  color={colors.muted}
                />

                <Text
                  style={{
                    color: colors.text,
                    fontSize: 16,
                    fontWeight: "900",
                  }}
                >
                  No payment records yet
                </Text>

                <Text
                  style={{
                    color: colors.textMuted,
                    fontSize: 12,
                    textAlign: "center",
                    lineHeight: 19,
                  }}
                >
                  Your SaMi in-app M-PESA service payments and
                  recorded refunds will appear here.
                </Text>
              </View>
            ) : null}

            {items.map((payment) => {
              const successful = [
                "recorded",
                "reconciled",
              ].includes(payment.status);

              const date = new Date(payment.created_at);

              const dateLabel = Number.isNaN(date.getTime())
                ? payment.created_at
                : date.toLocaleString("en-KE");

              return (
                <View
                  key={payment.id}
                  style={common.card}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "flex-start",
                      gap: 10,
                    }}
                  >
                    <View
                      style={{
                        flex: 1,
                        gap: 5,
                      }}
                    >
                      <Text
                        style={{
                          color: colors.textMuted,
                          fontSize: 10,
                          fontWeight: "800",
                        }}
                      >
                        {payment.public_code ||
                          "SaMi payment"}{" "}
                        · {readable(payment.record_type)}
                      </Text>

                      <Text
                        style={{
                          color: colors.text,
                          fontSize: 15,
                          fontWeight: "900",
                        }}
                      >
                        {payment.title || "Errand payment"}
                      </Text>

                      <Text
                        style={{
                          color: colors.textMuted,
                          fontSize: 11,
                        }}
                      >
                        {dateLabel}
                      </Text>

                      <Text
                        style={{
                          color: colors.textMuted,
                          fontSize: 11,
                        }}
                      >
                        Method: {readable(payment.method)}
                      </Text>
                    </View>

                    <View
                      style={{
                        alignItems: "flex-end",
                        gap: 7,
                      }}
                    >
                      <Text
                        style={{
                          color: colors.text,
                          fontSize: 15,
                          fontWeight: "900",
                        }}
                      >
                        {formatMoney(
                          payment.amount,
                          payment.currency || "KES",
                        )}
                      </Text>

                      <View
                        style={[
                          common.pill,
                          {
                            backgroundColor: successful
                              ? colors.successSoft
                              : colors.blueSoft,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: successful
                              ? colors.success
                              : colors.blue,
                            fontSize: 10,
                            fontWeight: "900",
                          }}
                        >
                          {readable(payment.status)}
                        </Text>
                      </View>
                    </View>
                  </View>

                  {payment.reference ? (
                    <Text
                      style={{
                        color: colors.textMuted,
                        fontSize: 11,
                      }}
                    >
                      Reference: {payment.reference}
                    </Text>
                  ) : null}

                  {payment.notes ? (
                    <Text
                      style={{
                        color: colors.text,
                        fontSize: 12,
                        lineHeight: 18,
                      }}
                    >
                      {payment.notes}
                    </Text>
                  ) : null}

                  {payment.errand_status ? (
                    <Text
                      style={{
                        color: colors.textMuted,
                        fontSize: 11,
                      }}
                    >
                      Errand status:{" "}
                      {readable(payment.errand_status)}
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </View>

          {/* SCREEN FOOTER */}

          <View
            style={{
              alignItems: "center",
              gap: 5,
              paddingTop: 5,
            }}
          >
            <Ionicons
              name="shield-checkmark-outline"
              size={19}
              color={colors.muted}
            />

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 10,
                textAlign: "center",
                lineHeight: 16,
              }}
            >
              SaMi payment preferences are stored securely
              on your device. Transaction records are
              retrieved from SaMi.
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
