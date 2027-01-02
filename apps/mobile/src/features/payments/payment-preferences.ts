import * as SecureStore from "expo-secure-store";

export type CustomerPaymentMethod = "cash" | "in_app";

export type CustomerPaymentPreferences = {
  preferredMethod: CustomerPaymentMethod;
  mpesaPhone: string;
};

const PAYMENT_METHOD_KEY = "sami_customer_payment_method_v1";
const MPESA_PHONE_KEY = "sami_customer_mpesa_phone_v1";

export function normalizeCustomerMpesaPhone(
  value: string,
): string | null {
  let phone = value.replace(/[^\d+]/g, "");

  if (phone.startsWith("+")) {
    phone = phone.slice(1);
  }

  if (phone.startsWith("0")) {
    phone = `254${phone.slice(1)}`;
  } else if (/^[17]\d{8}$/.test(phone)) {
    phone = `254${phone}`;
  }

  return /^254[17]\d{8}$/.test(phone) ? phone : null;
}

export function formatCustomerMpesaPhone(value: string): string {
  const normalized = normalizeCustomerMpesaPhone(value);

  if (!normalized) return value;

  return `0${normalized.slice(3)}`;
}

export async function loadCustomerPaymentPreferences(): Promise<CustomerPaymentPreferences> {
  const [storedMethod, storedPhone] = await Promise.all([
    SecureStore.getItemAsync(PAYMENT_METHOD_KEY),
    SecureStore.getItemAsync(MPESA_PHONE_KEY),
  ]);

  return {
    preferredMethod:
      storedMethod === "in_app" ? "in_app" : "cash",
    mpesaPhone: storedPhone
      ? normalizeCustomerMpesaPhone(storedPhone) ?? ""
      : "",
  };
}

export async function saveCustomerPaymentPreferences(
  preferences: CustomerPaymentPreferences,
): Promise<void> {
  const phone = preferences.mpesaPhone.trim()
    ? normalizeCustomerMpesaPhone(preferences.mpesaPhone)
    : null;

  if (
    preferences.preferredMethod === "in_app" &&
    !phone
  ) {
    throw new Error(
      "Enter a valid Kenyan M-PESA number before selecting M-PESA as your preferred method.",
    );
  }

  if (preferences.mpesaPhone.trim() && !phone) {
    throw new Error("Enter a valid Kenyan M-PESA number.");
  }

  if (phone) {
    await SecureStore.setItemAsync(MPESA_PHONE_KEY, phone);
  } else {
    await SecureStore.deleteItemAsync(MPESA_PHONE_KEY);
  }

  await SecureStore.setItemAsync(
    PAYMENT_METHOD_KEY,
    preferences.preferredMethod,
  );
}