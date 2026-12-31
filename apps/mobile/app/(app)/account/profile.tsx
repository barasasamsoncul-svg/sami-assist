import { useCallback, useState } from "react";
import * as ImagePicker from "expo-image-picker";
import { File as ExpoFile } from "expo-file-system";
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";

import { apiRequest } from "@/api";
import { useSaMiTheme } from "@/theme";

type ContactType = "email" | "phone";
type IdentityType = "national_id" | "passport";

type CustomerProfile = {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  avatar_url: string | null;
  role: "customer";
  email_verified: boolean;
  phone_verified: boolean;
  email_verified_at: string | null;
  phone_verified_at: string | null;
};

type ProfileResponse = {
  profile: CustomerProfile;
};

type IdentitySnapshot = {
  id: string;
  identityType: IdentityType;
  status: "pending" | "approved" | "rejected" | "resubmission_required";
  rejectionReason: string | null;
  submittedAt: string;
  reviewedAt: string | null;
};

type IdentityResponse = {
  ok: boolean;
  identity: IdentitySnapshot | null;
  error?: string;
};

type Notice = {
  type: "error" | "success";
  message: string;
};

function initials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join("") || "S"
  );
}

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

function isValidKenyanPhone(value: string) {
  return /^\+254[17]\d{8}$/.test(value);
}

function verificationLabel(verified: boolean) {
  return verified ? "Verified" : "Not verified";
}

function identityLabel(status: IdentitySnapshot["status"] | null | undefined) {
  switch (status) {
    case "approved":
      return "Verified";
    case "pending":
      return "Under review";
    case "rejected":
    case "resubmission_required":
      return "Changes required";
    default:
      return "Not submitted";
  }
}

function identityTypeLabel(type: IdentityType) {
  return type === "national_id" ? "Kenyan National ID" : "Passport";
}

function formatDate(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export default function PersonalProfileScreen() {
  const insets = useSafeAreaInsets();
  const { colors, mode } = useSaMiTheme();
  const isDark = mode === "dark";

  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [fullName, setFullName] = useState("");
  const [originalName, setOriginalName] = useState("");

  const [loading, setLoading] = useState(true);
  const [savingName, setSavingName] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);

  const [contactEditor, setContactEditor] = useState<ContactType | null>(null);
  const [contactValue, setContactValue] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [maskedDestination, setMaskedDestination] = useState("");
  const [requestingCode, setRequestingCode] = useState(false);
  const [verifyingCode, setVerifyingCode] = useState(false);

  const [identity, setIdentity] = useState<IdentitySnapshot | null>(null);
  const [identityLoading, setIdentityLoading] = useState(true);
  const [identityType, setIdentityType] = useState<IdentityType>("national_id");
  const [identityFront, setIdentityFront] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [identityBack, setIdentityBack] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [identityBusy, setIdentityBusy] = useState(false);

  const [notice, setNotice] = useState<Notice | null>(null);
  const [identityError, setIdentityError] = useState("");

  const loadProfile = useCallback(async () => {
    setLoading(true);
    try {
      const result = await apiRequest<ProfileResponse>("/api/customer/profile");
      if (!result.profile) throw new Error("Your Customer profile could not be loaded.");

      setProfile(result.profile);
      setFullName(result.profile.full_name || "");
      setOriginalName(result.profile.full_name || "");
      setAvatarFailed(false);
    } catch (cause) {
      setNotice({
        type: "error",
        message: cause instanceof Error ? cause.message : "Your profile could not be loaded.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadIdentity = useCallback(async () => {
    setIdentityLoading(true);
    setIdentityError("");
    try {
      const result = await apiRequest<IdentityResponse>("/api/customer/identity");
      if (!result.ok) throw new Error(result.error || "Identity status could not be loaded.");
      setIdentity(result.identity);
      if (result.identity?.identityType) setIdentityType(result.identity.identityType);
    } catch (cause) {
      setIdentityError(
        cause instanceof Error ? cause.message : "Identity status could not be loaded.",
      );
    } finally {
      setIdentityLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadProfile();
      void loadIdentity();
    }, [loadProfile, loadIdentity]),
  );

  const cleanName = fullName.trim().replace(/\s+/g, " ");
  const hasNameChanges = cleanName !== originalName.trim();
  const displayName = cleanName || "Your profile";
  const showAvatar = Boolean(profile?.avatar_url) && !avatarFailed;
  const identityCanSubmit =
    !identity || identity.status === "rejected" || identity.status === "resubmission_required";

  function showNotice(type: Notice["type"], message: string) {
    setNotice({ type, message });
  }

  async function saveName() {
    if (cleanName.length < 2 || cleanName.length > 120) {
      showNotice("error", "Your name must be between 2 and 120 characters.");
      return;
    }
    if (!hasNameChanges) {
      showNotice("success", "Your name is already up to date.");
      return;
    }

    setSavingName(true);
    setNotice(null);
    try {
      const result = await apiRequest<{
        ok: boolean;
        message: string;
        user: { id: string; full_name: string; email: string; phone: string | null };
      }>("/api/customer/profile", {
        method: "POST",
        body: { fullName: cleanName },
      });

      if (!result.ok || !result.user) throw new Error("Your name could not be updated.");
      setProfile((current) => current ? { ...current, ...result.user } : current);
      setFullName(result.user.full_name);
      setOriginalName(result.user.full_name);
      showNotice("success", result.message || "Your name has been updated.");
    } catch (cause) {
      showNotice("error", cause instanceof Error ? cause.message : "Your name could not be saved.");
    } finally {
      setSavingName(false);
    }
  }

  async function chooseAvatar() {
    if (avatarBusy) return;
    setAvatarBusy(true);
    setNotice(null);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          "Photo access required",
          "Allow SaMi to access your photos so you can choose a profile picture.",
        );
        return;
      }

      const selection = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.86,
      });
      if (selection.canceled || !selection.assets[0]) return;

      const asset = selection.assets[0];
      if (asset.fileSize && asset.fileSize > 5 * 1024 * 1024) {
        throw new Error("Choose an image smaller than 5 MB.");
      }

      const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
      if (asset.mimeType && !allowedTypes.includes(asset.mimeType)) {
        throw new Error("Please choose a JPEG, PNG or WebP image.");
      }

      const form = new FormData();
      const imageFile = new ExpoFile(asset.uri);
      form.append("avatar", imageFile, asset.fileName || "sami-avatar.jpg");

      const result = await apiRequest<{
        ok: boolean;
        message: string;
        avatar_url: string;
      }>("/api/customer/profile/avatar", {
        method: "POST",
        body: form,
      });

      if (!result.ok || !result.avatar_url) throw new Error("Your profile photo could not be uploaded.");
      setProfile((current) => current ? { ...current, avatar_url: result.avatar_url } : current);
      setAvatarFailed(false);
      showNotice("success", result.message || "Your profile photo has been updated.");
    } catch (cause) {
      showNotice("error", cause instanceof Error ? cause.message : "Your profile photo could not be uploaded.");
    } finally {
      setAvatarBusy(false);
    }
  }

  async function removeAvatar() {
    if (avatarBusy || !profile?.avatar_url) return;
    setAvatarBusy(true);
    setNotice(null);
    try {
      const result = await apiRequest<{ ok: boolean; message: string }>(
        "/api/customer/profile/avatar",
        { method: "DELETE" },
      );
      if (!result.ok) throw new Error("Your profile photo could not be removed.");
      setProfile((current) => current ? { ...current, avatar_url: null } : current);
      setAvatarFailed(false);
      showNotice("success", result.message || "Your profile photo has been removed.");
    } catch (cause) {
      showNotice("error", cause instanceof Error ? cause.message : "Your profile photo could not be removed.");
    } finally {
      setAvatarBusy(false);
    }
  }

  function confirmRemoveAvatar() {
    Alert.alert(
      "Remove profile photo?",
      "Your account will return to the default initials image.",
      [
        { text: "Keep photo", style: "cancel" },
        { text: "Remove photo", style: "destructive", onPress: () => void removeAvatar() },
      ],
    );
  }

  function openContactEditor(type: ContactType) {
    setContactEditor(type);
    setContactValue("");
    setVerificationCode("");
    setChallengeId("");
    setMaskedDestination("");
    setNotice(null);
  }

  function closeContactEditor() {
    if (requestingCode || verifyingCode) return;
    setContactEditor(null);
    setContactValue("");
    setVerificationCode("");
    setChallengeId("");
    setMaskedDestination("");
  }

  async function requestContactCode() {
    if (!contactEditor) return;
    const value = contactEditor === "email"
      ? contactValue.trim().toLowerCase()
      : contactValue.replace(/[()\s-]/g, "");

    if (contactEditor === "email" && !isValidEmail(value)) {
      showNotice("error", "Enter a valid email address.");
      return;
    }
    if (contactEditor === "phone" && !isValidKenyanPhone(value)) {
      showNotice("error", "Use a Kenyan mobile number in international format, for example +254712345678.");
      return;
    }

    setRequestingCode(true);
    setNotice(null);
    try {
      const result = await apiRequest<{
        ok: boolean;
        challengeId: string;
        destinationMasked?: string;
        message?: string;
      }>("/api/customer/contact/change/request", {
        method: "POST",
        body: {
          contactType: contactEditor,
          newValue: value,
        },
      });

      if (!result.ok || !result.challengeId) throw new Error("The verification code could not be sent.");
      setChallengeId(result.challengeId);
      setMaskedDestination(result.destinationMasked || value);
      setVerificationCode("");
      showNotice("success", result.message || "A verification code has been sent.");
    } catch (cause) {
      showNotice("error", cause instanceof Error ? cause.message : "The verification code could not be sent.");
    } finally {
      setRequestingCode(false);
    }
  }

  async function verifyContactCode() {
    if (!contactEditor || !challengeId) {
      showNotice("error", "Request a new verification code to continue.");
      return;
    }
    const code = verificationCode.trim();
    if (!/^\d{6}$/.test(code)) {
      showNotice("error", "Enter the six-digit verification code.");
      return;
    }

    setVerifyingCode(true);
    setNotice(null);
    try {
      const result = await apiRequest<{
        ok: boolean;
        message?: string;
        contact?: { email: string; phone: string | null };
      }>("/api/customer/contact/change/verify", {
        method: "POST",
        body: { challengeId, code },
      });

      if (!result.ok) throw new Error("Your contact detail could not be verified.");
      setContactEditor(null);
      setContactValue("");
      setVerificationCode("");
      setChallengeId("");
      await loadProfile();
      showNotice("success", result.message || "Your contact details have been updated.");
    } catch (cause) {
      showNotice("error", cause instanceof Error ? cause.message : "The verification code could not be confirmed.");
    } finally {
      setVerifyingCode(false);
    }
  }

  async function chooseIdentityImage(side: "front" | "back") {
    setNotice(null);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          "Photo access required",
          "Allow SaMi to access your photos so you can choose your identity document images.",
        );
        return;
      }

      const selection = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [3, 2],
        quality: 0.92,
      });
      if (selection.canceled || !selection.assets[0]) return;

      const asset = selection.assets[0];
      if (asset.fileSize && asset.fileSize > 10 * 1024 * 1024) {
        throw new Error("Each identity image must be 10 MB or smaller.");
      }
      const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
      if (asset.mimeType && !allowedTypes.includes(asset.mimeType)) {
        throw new Error("Use a JPEG, PNG or WebP image.");
      }

      if (side === "front") setIdentityFront(asset);
      else setIdentityBack(asset);
      setIdentityError("");
    } catch (cause) {
      showNotice("error", cause instanceof Error ? cause.message : "The image could not be selected.");
    }
  }

  async function submitIdentity() {
    if (!identityCanSubmit || identityBusy) return;

    if (!identityFront) {
      setIdentityError(
        identityType === "passport"
          ? "Choose a clear image of the Passport bio-data page."
          : "Choose the front of your National ID.",
      );
      return;
    }
    if (identityType === "national_id" && !identityBack) {
      setIdentityError("Choose the back of your National ID as well.");
      return;
    }

    setIdentityBusy(true);
    setIdentityError("");
    setNotice(null);
    try {
      const form = new FormData();
      form.append("identityType", identityType);
      if (identityType === "passport") {
        form.append(
          "file",
          new ExpoFile(identityFront.uri),
          identityFront.fileName || "passport-biodata.jpg",
        );
      } else {
        form.append(
          "fileFront",
          new ExpoFile(identityFront.uri),
          identityFront.fileName || "national-id-front.jpg",
        );
        if (identityBack) {
          form.append(
            "fileBack",
            new ExpoFile(identityBack.uri),
            identityBack.fileName || "national-id-back.jpg",
          );
        }
      }

      const result = await apiRequest<IdentityResponse & { message?: string }>(
        "/api/customer/identity",
        { method: "POST", body: form },
      );
      if (!result.ok || !result.identity) {
        throw new Error(result.error || "Your identity documents could not be submitted.");
      }

      setIdentity(result.identity);
      setIdentityFront(null);
      setIdentityBack(null);
      showNotice("success", result.message || "Your identity documents have been submitted for review.");
    } catch (cause) {
      setIdentityError(
        cause instanceof Error ? cause.message : "Your identity documents could not be submitted.",
      );
    } finally {
      setIdentityBusy(false);
    }
  }

  const identityStatus = identityLabel(identity?.status);
  const identityStatusColor =
    identity?.status === "approved"
      ? colors.green
      : identity?.status === "pending"
        ? colors.amber
        : identity?.status === "rejected" || identity?.status === "resubmission_required"
          ? colors.red
          : colors.muted;

  function Separator() {
    return <View style={{ height: 1, backgroundColor: colors.border, opacity: 0.85 }} />;
  }

  function SectionHeading({ title, subtitle }: { title: string; subtitle?: string }) {
    return (
      <View style={{ gap: 5, paddingTop: 5 }}>
        <Text style={{ color: colors.blue, fontSize: 11, fontWeight: "900", letterSpacing: 1.2 }}>
          {title.toUpperCase()}
        </Text>
        {subtitle ? (
          <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 18 }}>{subtitle}</Text>
        ) : null}
      </View>
    );
  }

  function VerificationTag({ verified }: { verified: boolean }) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Ionicons
          name={verified ? "checkmark-circle" : "alert-circle-outline"}
          size={14}
          color={verified ? colors.green : colors.muted}
        />
        <Text style={{ color: verified ? colors.green : colors.muted, fontSize: 11, fontWeight: "800" }}>
          {verificationLabel(verified)}
        </Text>
      </View>
    );
  }

  function DocumentPickerRow({
    label,
    asset,
    side,
  }: {
    label: string;
    asset: ImagePicker.ImagePickerAsset | null;
    side: "front" | "back";
  }) {
    return (
      <View style={{ gap: 8 }}>
        <Text style={{ color: colors.text, fontSize: 12, fontWeight: "800" }}>{label}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void chooseIdentityImage(side)}
          style={({ pressed }) => ({
            minHeight: 54,
            borderWidth: 1,
            borderColor: asset ? colors.blue : colors.border,
            borderRadius: 13,
            paddingHorizontal: 13,
            flexDirection: "row",
            alignItems: "center",
            gap: 11,
            opacity: pressed ? 0.72 : 1,
          })}
        >
          {asset ? (
            <Image source={{ uri: asset.uri }} style={{ width: 42, height: 42, borderRadius: 8 }} />
          ) : (
            <Ionicons name="image-outline" size={21} color={colors.blue} />
          )}
          <View style={{ flex: 1, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>
              {asset?.fileName || (asset ? "Image selected" : "Choose image")}
            </Text>
            <Text style={{ color: colors.muted, fontSize: 10 }}>
              {asset ? "Tap to replace" : "JPEG, PNG or WebP · Up to 10 MB"}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={17} color={colors.muted} />
        </Pressable>
      </View>
    );
  }

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{ flex: 1, backgroundColor: colors.paper }}
    >
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} />

      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: colors.paper }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? insets.top : 0}
      >
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: 20,
            paddingTop: 12,
            paddingBottom: Math.max(insets.bottom, 24) + 100,
            gap: 20,
            backgroundColor: colors.paper,
          }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          showsVerticalScrollIndicator={false}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Go back to account"
              onPress={() => router.back()}
              style={({ pressed }) => ({
                width: 42,
                height: 42,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: colors.border,
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <Ionicons name="arrow-back" size={20} color={colors.text} />
            </Pressable>
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: colors.blue, fontSize: 10, fontWeight: "900", letterSpacing: 1.3 }}>
                YOUR ACCOUNT
              </Text>
              <Text style={{ color: colors.text, fontSize: 23, fontWeight: "900", letterSpacing: -0.5 }}>
                Personal profile
              </Text>
            </View>
          </View>

          {loading ? (
            <View style={{ minHeight: 180, alignItems: "center", justifyContent: "center", gap: 12 }}>
              <ActivityIndicator size="large" color={colors.blue} />
              <Text style={{ color: colors.muted, fontSize: 12 }}>Loading your profile…</Text>
            </View>
          ) : profile ? (
            <>
              <View style={{ alignItems: "center", gap: 12, paddingTop: 5 }}>
                <View
                  style={{
                    width: 112,
                    height: 112,
                    borderRadius: 56,
                    borderWidth: 2,
                    borderColor: colors.blue,
                    overflow: "hidden",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {showAvatar ? (
                    <Image
                      key={profile.avatar_url}
                      source={{ uri: profile.avatar_url! }}
                      resizeMode="cover"
                      onError={() => setAvatarFailed(true)}
                      style={{ width: 112, height: 112 }}
                    />
                  ) : (
                    <Text style={{ color: colors.blue, fontSize: 34, fontWeight: "900" }}>
                      {initials(displayName)}
                    </Text>
                  )}
                  {avatarBusy ? (
                    <View
                      style={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: 0,
                        right: 0,
                        backgroundColor: "rgba(0,0,0,0.48)",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <ActivityIndicator color="#FFFFFF" size="large" />
                    </View>
                  ) : null}
                </View>

                <View style={{ alignItems: "center", gap: 3 }}>
                  <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>
                    {displayName}
                  </Text>
                  <Text style={{ color: colors.muted, fontSize: 11 }}>SaMi Customer</Text>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 20 }}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={avatarBusy}
                    onPress={() => void chooseAvatar()}
                    style={({ pressed }) => ({
                      minHeight: 38,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      opacity: pressed || avatarBusy ? 0.55 : 1,
                    })}
                  >
                    <Ionicons name="camera-outline" size={17} color={colors.blue} />
                    <Text style={{ color: colors.blue, fontSize: 12, fontWeight: "800" }}>
                      {avatarBusy ? "Please wait…" : "Change photo"}
                    </Text>
                  </Pressable>
                  {profile.avatar_url ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={avatarBusy}
                      onPress={confirmRemoveAvatar}
                      style={({ pressed }) => ({
                        minHeight: 38,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        opacity: pressed || avatarBusy ? 0.55 : 1,
                      })}
                    >
                      <Ionicons name="trash-outline" size={15} color={colors.red} />
                      <Text style={{ color: colors.red, fontSize: 12, fontWeight: "800" }}>Remove</Text>
                    </Pressable>
                  ) : null}
                </View>
                <Text style={{ color: colors.muted, fontSize: 10, textAlign: "center", lineHeight: 15 }}>
                  JPEG, PNG or WebP · Maximum 5 MB
                </Text>
              </View>

              <Separator />

              <SectionHeading
                title="Personal information"
                subtitle="Update the details SaMi uses to identify and contact you."
              />

              <View style={{ gap: 8 }}>
                <Text style={{ color: colors.text, fontSize: 12, fontWeight: "800" }}>FULL NAME</Text>
                <TextInput
                  value={fullName}
                  onChangeText={(value) => {
                    setFullName(value);
                    setNotice(null);
                  }}
                  placeholder="Enter your full name"
                  placeholderTextColor={colors.muted}
                  autoCapitalize="words"
                  autoCorrect={false}
                  maxLength={120}
                  returnKeyType="done"
                  selectionColor={colors.blue}
                  keyboardAppearance={isDark ? "dark" : "light"}
                  editable={!savingName}
                  style={{
                    minHeight: 50,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 13,
                    backgroundColor: "transparent",
                    paddingHorizontal: 14,
                    color: colors.text,
                    fontSize: 14,
                  }}
                />
                <Text style={{ color: colors.muted, fontSize: 10 }}>
                  This name appears on your Customer account.
                </Text>
                {hasNameChanges ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={savingName}
                    onPress={() => void saveName()}
                    style={({ pressed }) => ({
                      minHeight: 46,
                      borderRadius: 13,
                      backgroundColor: colors.blue,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 8,
                      opacity: pressed || savingName ? 0.6 : 1,
                    })}
                  >
                    {savingName ? (
                      <ActivityIndicator color={isDark ? "#081321" : "#FFFFFF"} />
                    ) : (
                      <Ionicons name="save-outline" size={17} color={isDark ? "#081321" : "#FFFFFF"} />
                    )}
                    <Text style={{ color: isDark ? "#081321" : "#FFFFFF", fontSize: 13, fontWeight: "900" }}>
                      {savingName ? "Saving name…" : "Save name"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <Separator />

              <View style={{ gap: 14 }}>
                <View style={{ gap: 5 }}>
                  <Text style={{ color: colors.blue, fontSize: 11, fontWeight: "900", letterSpacing: 1.2 }}>
                    CONTACT DETAILS
                  </Text>
                  <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 18 }}>
                    Changing either contact detail requires a verification code sent to the new address or number.
                  </Text>
                </View>

                <View style={{ gap: 7 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Ionicons name="mail-outline" size={18} color={colors.muted} />
                    <Text style={{ flex: 1, color: colors.text, fontSize: 12, fontWeight: "800" }}>EMAIL</Text>
                    <VerificationTag verified={profile.email_verified} />
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <Text selectable style={{ flex: 1, color: colors.text, fontSize: 13 }}>
                      {profile.email || "No email address"}
                    </Text>
                    <Pressable onPress={() => openContactEditor("email")} style={({ pressed }) => ({ paddingVertical: 7, opacity: pressed ? 0.55 : 1 })}>
                      <Text style={{ color: colors.blue, fontSize: 12, fontWeight: "900" }}>Change</Text>
                    </Pressable>
                  </View>
                </View>

                <Separator />

                <View style={{ gap: 7 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Ionicons name="call-outline" size={18} color={colors.muted} />
                    <Text style={{ flex: 1, color: colors.text, fontSize: 12, fontWeight: "800" }}>PHONE NUMBER</Text>
                    <VerificationTag verified={profile.phone_verified} />
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <Text selectable style={{ flex: 1, color: colors.text, fontSize: 13 }}>
                      {profile.phone || "No phone number"}
                    </Text>
                    <Pressable onPress={() => openContactEditor("phone")} style={({ pressed }) => ({ paddingVertical: 7, opacity: pressed ? 0.55 : 1 })}>
                      <Text style={{ color: colors.blue, fontSize: 12, fontWeight: "900" }}>Change</Text>
                    </Pressable>
                  </View>
                </View>

                {contactEditor ? (
                  <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 14, gap: 10 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text style={{ flex: 1, color: colors.text, fontSize: 13, fontWeight: "900" }}>
                        Change {contactEditor === "email" ? "email address" : "phone number"}
                      </Text>
                      <Pressable onPress={closeContactEditor} disabled={requestingCode || verifyingCode}>
                        <Ionicons name="close-circle-outline" size={22} color={colors.muted} />
                      </Pressable>
                    </View>
                    {!challengeId ? (
                      <>
                        <TextInput
                          value={contactValue}
                          onChangeText={setContactValue}
                          placeholder={contactEditor === "email" ? "name@example.com" : "+254712345678"}
                          placeholderTextColor={colors.muted}
                          autoCapitalize="none"
                          autoCorrect={false}
                          keyboardType={contactEditor === "email" ? "email-address" : "phone-pad"}
                          keyboardAppearance={isDark ? "dark" : "light"}
                          returnKeyType="done"
                          selectionColor={colors.blue}
                          style={{
                            minHeight: 50,
                            borderWidth: 1,
                            borderColor: colors.border,
                            borderRadius: 13,
                            paddingHorizontal: 14,
                            backgroundColor: "transparent",
                            color: colors.text,
                            fontSize: 14,
                          }}
                        />
                        <Text style={{ color: colors.muted, fontSize: 10 }}>
                          {contactEditor === "phone" ? "Use international Kenyan format, e.g. +254712345678." : "A verification code will be sent to this new email address."}
                        </Text>
                        <Pressable
                          disabled={requestingCode}
                          onPress={() => void requestContactCode()}
                          style={({ pressed }) => ({
                            minHeight: 45,
                            borderRadius: 12,
                            backgroundColor: colors.blue,
                            alignItems: "center",
                            justifyContent: "center",
                            opacity: pressed || requestingCode ? 0.6 : 1,
                          })}
                        >
                          {requestingCode ? (
                            <ActivityIndicator color={isDark ? "#081321" : "#FFFFFF"} />
                          ) : (
                            <Text style={{ color: isDark ? "#081321" : "#FFFFFF", fontSize: 12, fontWeight: "900" }}>
                              Send verification code
                            </Text>
                          )}
                        </Pressable>
                      </>
                    ) : (
                      <>
                        <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 18 }}>
                          Enter the six-digit code sent to {maskedDestination || contactValue}.
                        </Text>
                        <TextInput
                          value={verificationCode}
                          onChangeText={(value) => setVerificationCode(value.replace(/\D/g, "").slice(0, 6))}
                          placeholder="000000"
                          placeholderTextColor={colors.muted}
                          keyboardType="number-pad"
                          keyboardAppearance={isDark ? "dark" : "light"}
                          textContentType="oneTimeCode"
                          maxLength={6}
                          selectionColor={colors.blue}
                          style={{
                            minHeight: 50,
                            borderWidth: 1,
                            borderColor: colors.border,
                            borderRadius: 13,
                            paddingHorizontal: 14,
                            backgroundColor: "transparent",
                            color: colors.text,
                            fontSize: 18,
                            letterSpacing: 5,
                            textAlign: "center",
                          }}
                        />
                        <Pressable
                          disabled={verifyingCode}
                          onPress={() => void verifyContactCode()}
                          style={({ pressed }) => ({
                            minHeight: 45,
                            borderRadius: 12,
                            backgroundColor: colors.blue,
                            alignItems: "center",
                            justifyContent: "center",
                            opacity: pressed || verifyingCode ? 0.6 : 1,
                          })}
                        >
                          {verifyingCode ? (
                            <ActivityIndicator color={isDark ? "#081321" : "#FFFFFF"} />
                          ) : (
                            <Text style={{ color: isDark ? "#081321" : "#FFFFFF", fontSize: 12, fontWeight: "900" }}>
                              Verify and save
                            </Text>
                          )}
                        </Pressable>
                        <Pressable onPress={() => {
                          setChallengeId("");
                          setVerificationCode("");
                          setMaskedDestination("");
                        }}>
                          <Text style={{ color: colors.blue, fontSize: 11, fontWeight: "800", textAlign: "center" }}>
                            Use a different contact detail
                          </Text>
                        </Pressable>
                      </>
                    )}
                  </View>
                ) : null}
              </View>

              <Separator />

              <View style={{ gap: 14 }}>
                <View style={{ gap: 5 }}>
                  <Text style={{ color: colors.blue, fontSize: 11, fontWeight: "900", letterSpacing: 1.2 }}>
                    IDENTITY VERIFICATION
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ flex: 1, color: colors.text, fontSize: 18, fontWeight: "900" }}>
                      Verify your identity
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: identityStatusColor }} />
                      <Text style={{ color: identityStatusColor, fontSize: 10, fontWeight: "900" }}>
                        {identityStatus}
                      </Text>
                    </View>
                  </View>
                  <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 18 }}>
                    Submit a Kenyan National ID or Passport. SaMi Operations will review the document before marking your identity as verified.
                  </Text>
                </View>

                {identityLoading ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
                    <ActivityIndicator color={colors.blue} size="small" />
                    <Text style={{ color: colors.muted, fontSize: 11 }}>Checking identity status…</Text>
                  </View>
                ) : null}

                {identity?.status === "pending" ? (
                  <View style={{ gap: 5 }}>
                    <Text style={{ color: colors.text, fontSize: 12, fontWeight: "800" }}>
                      {identityTypeLabel(identity.identityType)} submitted
                    </Text>
                    <Text style={{ color: colors.muted, fontSize: 11, lineHeight: 17 }}>
                      Submitted {formatDate(identity.submittedAt)}. Your documents are waiting for an Operations review.
                    </Text>
                  </View>
                ) : null}

                {identity?.status === "approved" ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Ionicons name="shield-checkmark" size={20} color={colors.green} />
                    <Text style={{ flex: 1, color: colors.green, fontSize: 12, fontWeight: "800" }}>
                      Your identity has been verified.
                    </Text>
                  </View>
                ) : null}

                {(identity?.status === "rejected" || identity?.status === "resubmission_required") ? (
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: colors.red, fontSize: 12, fontWeight: "900" }}>
                      A new submission is required
                    </Text>
                    {identity.rejectionReason ? (
                      <Text style={{ color: colors.text, fontSize: 12, lineHeight: 18 }}>
                        {identity.rejectionReason}
                      </Text>
                    ) : null}
                  </View>
                ) : null}

                {identityCanSubmit ? (
                  <>
                    <View style={{ flexDirection: "row", gap: 10 }}>
                      {(["national_id", "passport"] as const).map((choice) => {
                        const selected = identityType === choice;
                        return (
                          <Pressable
                            key={choice}
                            onPress={() => {
                              setIdentityType(choice);
                              setIdentityFront(null);
                              setIdentityBack(null);
                              setIdentityError("");
                            }}
                            style={({ pressed }) => ({
                              flex: 1,
                              minHeight: 44,
                              borderWidth: 1,
                              borderColor: selected ? colors.blue : colors.border,
                              borderRadius: 12,
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: 6,
                              opacity: pressed ? 0.65 : 1,
                            })}
                          >
                            <Ionicons
                              name={choice === "national_id" ? "card-outline" : "book-outline"}
                              size={16}
                              color={selected ? colors.blue : colors.muted}
                            />
                            <Text style={{ color: selected ? colors.blue : colors.text, fontSize: 11, fontWeight: "900" }}>
                              {choice === "national_id" ? "National ID" : "Passport"}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    {identityType === "national_id" ? (
                      <>
                        <DocumentPickerRow label="National ID · Front" asset={identityFront} side="front" />
                        <DocumentPickerRow label="National ID · Back" asset={identityBack} side="back" />
                      </>
                    ) : (
                      <DocumentPickerRow label="Passport · Bio-data page" asset={identityFront} side="front" />
                    )}

                    <Text style={{ color: colors.muted, fontSize: 10, lineHeight: 16 }}>
                      Use a clear, full-frame image. Do not cover the document number, photo, names or security details. Your documents are stored privately and are available only to authorized SaMi reviewers.
                    </Text>

                    {identityError ? (
                      <Text accessibilityRole="alert" style={{ color: colors.red, fontSize: 11, lineHeight: 17 }}>
                        {identityError}
                      </Text>
                    ) : null}

                    <Pressable
                      accessibilityRole="button"
                      disabled={identityBusy || identityLoading}
                      onPress={() => void submitIdentity()}
                      style={({ pressed }) => ({
                        minHeight: 48,
                        borderRadius: 13,
                        backgroundColor: colors.blue,
                        alignItems: "center",
                        justifyContent: "center",
                        flexDirection: "row",
                        gap: 8,
                        opacity: pressed || identityBusy || identityLoading ? 0.55 : 1,
                      })}
                    >
                      {identityBusy ? (
                        <ActivityIndicator color={isDark ? "#081321" : "#FFFFFF"} />
                      ) : (
                        <Ionicons name="cloud-upload-outline" size={18} color={isDark ? "#081321" : "#FFFFFF"} />
                      )}
                      <Text style={{ color: isDark ? "#081321" : "#FFFFFF", fontSize: 12, fontWeight: "900" }}>
                        {identityBusy ? "Submitting documents…" : "Submit identity for review"}
                      </Text>
                    </Pressable>
                  </>
                ) : null}

                {identityError && identityCanSubmit === false ? (
                  <Text accessibilityRole="alert" style={{ color: colors.red, fontSize: 11 }}>
                    {identityError}
                  </Text>
                ) : null}

                <Pressable
                  onPress={() => void loadIdentity()}
                  disabled={identityLoading || identityBusy}
                  style={{ alignSelf: "flex-start", paddingVertical: 4, opacity: identityLoading ? 0.5 : 1 }}
                >
                  <Text style={{ color: colors.blue, fontSize: 11, fontWeight: "800" }}>
                    Refresh identity status
                  </Text>
                </Pressable>
              </View>

              {notice ? (
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                  <Ionicons
                    name={notice.type === "success" ? "checkmark-circle-outline" : "alert-circle-outline"}
                    size={18}
                    color={notice.type === "success" ? colors.green : colors.red}
                  />
                  <Text
                    accessibilityRole={notice.type === "error" ? "alert" : "text"}
                    style={{ flex: 1, color: notice.type === "success" ? colors.green : colors.red, fontSize: 12, lineHeight: 18 }}
                  >
                    {notice.message}
                  </Text>
                </View>
              ) : null}

              <Separator />

              <View style={{ alignItems: "center", gap: 4, paddingTop: 2 }}>
                <Text style={{ color: colors.muted, fontSize: 10, textAlign: "center", lineHeight: 16 }}>
                  Your profile information is managed securely by SaMi.
                </Text>
                <Text style={{ color: colors.muted, fontSize: 10 }}>SaMi Customer · 1.0.0</Text>
              </View>
            </>
          ) : !loading ? (
            <View style={{ gap: 12, paddingVertical: 30 }}>
              <Ionicons name="alert-circle-outline" size={28} color={colors.red} />
              <Text style={{ color: colors.text, fontSize: 16, fontWeight: "900" }}>
                Your profile could not be displayed
              </Text>
              {notice ? (
                <Text accessibilityRole="alert" style={{ color: colors.red, fontSize: 12, lineHeight: 18 }}>
                  {notice.message}
                </Text>
              ) : null}
              <Pressable
                onPress={() => void loadProfile()}
                style={{ minHeight: 44, borderRadius: 12, backgroundColor: colors.blue, alignItems: "center", justifyContent: "center" }}
              >
                <Text style={{ color: isDark ? "#081321" : "#FFFFFF", fontWeight: "900" }}>Try again</Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
