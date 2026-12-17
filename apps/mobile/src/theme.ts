import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  StyleSheet,
  type ViewStyle,
  type TextStyle,
} from "react-native";

import * as SecureStore from "expo-secure-store";

import {
  SaMiOverlay,
  type SaMiOverlayAction,
  type SaMiOverlayType,
  type SaMiOverlayTheme,
} from "./components/SaMiOverlay";

/* =========================================================
   THEME TYPES
========================================================= */

export type SaMiMode = "light" | "dark";
export type SaMiSpacing = SaMiOverlayTheme["spacing"];

export const spacing: SaMiSpacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
};
const THEME_STORAGE_KEY = "sami_customer_theme_mode_v1";

export type SaMiColors = {
  navy: string;
  blue: string;
  blueSoft: string;
  ink: string;
  muted: string;
  paper: string;
  white: string;
  border: string;
  amber: string;
  green: string;
  red: string;
  surface: string;
  surfaceElevated: string;
  text: string;
  textMuted: string;
  input: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  dangerSoft: string;
  overlay: string;
  mapBackground: string;
};

export type SaMiCommonStyles = {
  screen: ViewStyle;
  content: ViewStyle;
  eyebrow: TextStyle;
  title: TextStyle;
  subtitle: TextStyle;
  card: ViewStyle;
  label: TextStyle;
  input: TextStyle;
  primaryButton: ViewStyle;
  primaryButtonText: Omit<TextStyle, "color"> & {
  color: string;
};
  secondaryButton: ViewStyle;
  secondaryButtonText: TextStyle;
  error: TextStyle;
  pill: ViewStyle;
};

export type SaMiOverlayOptions = {
  type: SaMiOverlayType;
  title: string;
  message: string;
  children?: ReactNode;
  primaryAction?: SaMiOverlayAction;
  secondaryAction?: SaMiOverlayAction;
  onClose?: () => void;
  onDismiss?: () => void;
  dismissOnBackdrop?: boolean;
  showState?: boolean;
};

export type SaMiTheme = {
  mode: SaMiMode;
  colors: SaMiColors;
  common: SaMiCommonStyles;
  isDark: boolean;
  spacing: SaMiSpacing;

  setMode: (mode: SaMiMode) => Promise<void>;
  toggleMode: () => Promise<void>;

  showOverlay: (options: SaMiOverlayOptions) => void;
  hideOverlay: () => void;
};

/* =========================================================
   LIGHT PALETTE
========================================================= */

const lightColors: SaMiColors = {
  navy: "#173B67",
  blue: "#2463B8",
  blueSoft: "#EAF1FC",
  ink: "#1E2F46",
  muted: "#69788D",
  paper: "#F5F7FB",
  white: "#FFFFFF",
  border: "#DCE5F2",
  amber: "#F0B64D",
  green: "#168B55",
  red: "#B42318",
  surface: "#FFFFFF",
  surfaceElevated: "#FFFFFF",
  text: "#1E2F46",
  textMuted: "#69788D",
  input: "#FFFFFF",
  success: "#168B55",
  successSoft: "#E8F6EE",
  warning: "#A66A12",
  warningSoft: "#FFF5DF",
  dangerSoft: "#FDECEC",
  overlay: "rgba(15, 29, 48, 0.45)",
  mapBackground: "#EAF0F7",
};

/* =========================================================
   DARK PALETTE
========================================================= */

const darkColors: SaMiColors = {
  navy: "#A8C9F4",
  blue: "#7FB0F2",
  blueSoft: "#1A2D46",
  ink: "#E5ECF5",
  muted: "#A1AFC2",
  paper: "#080F1D",
  white: "#111D2E",
  border: "#293A50",
  amber: "#F7C96B",
  green: "#58C98E",
  red: "#FF8989",
  surface: "#111D2E",
  surfaceElevated: "#17253A",
  text: "#EAF0F8",
  textMuted: "#A1AFC2",
  input: "#132238",
  success: "#58C98E",
  successSoft: "#15372D",
  warning: "#F4C36A",
  warningSoft: "#392D19",
  dangerSoft: "#3B2228",
  overlay: "rgba(0, 0, 0, 0.7)",
  mapBackground: "#101D2F",
};

/* =========================================================
   INITIAL APPEARANCE
   Match Runner: use the saved choice, otherwise Light.
========================================================= */

function readInitialThemeMode(): SaMiMode {
  try {
    const savedMode = SecureStore.getItem(THEME_STORAGE_KEY);

    if (savedMode === "dark") return "dark";
    if (savedMode === "light") return "light";

    return "light";
  } catch (error) {
    console.warn(
      "[SaMi Customer Theme] Could not restore appearance preference.",
      error,
    );

    return "light";
  }
}

/* =========================================================
   COMMON STYLES
========================================================= */

function createCommonStyles(
  palette: SaMiColors,
  mode: SaMiMode,
): SaMiCommonStyles {
  return StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: palette.paper,
    },

    content: {
      padding: 20,
      paddingBottom: 36,
      gap: 16,
    },

    eyebrow: {
      color: palette.blue,
      fontSize: 12,
      fontWeight: "800",
      letterSpacing: 1.2,
      textTransform: "uppercase",
    },

    title: {
      color: palette.text,
      fontSize: 29,
      fontWeight: "800",
      letterSpacing: -0.7,
    },

    subtitle: {
      color: palette.textMuted,
      fontSize: 15,
      lineHeight: 22,
    },

    card: {
      backgroundColor: palette.surface,
      borderColor: palette.border,
      borderWidth: 1,
      borderRadius: 20,
      padding: 16,
      gap: 10,
    },

    label: {
      color: palette.text,
      fontSize: 13,
      fontWeight: "700",
      marginBottom: 7,
    },

    input: {
      minHeight: 50,
      borderWidth: 1,
      borderColor: palette.border,
      borderRadius: 13,
      backgroundColor: palette.input,
      paddingHorizontal: 14,
      paddingVertical: 12,
      color: palette.text,
      fontSize: 15,
    },

    primaryButton: {
      minHeight: 52,
      borderRadius: 14,
      backgroundColor: palette.blue,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 16,
    },

    primaryButtonText: {
      color: mode === "dark" ? "#081321" : "#FFFFFF",
      fontSize: 15,
      fontWeight: "800",
    },

    secondaryButton: {
      minHeight: 48,
      borderRadius: 14,
      backgroundColor: palette.blueSoft,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 16,
      borderWidth: 1,
      borderColor: palette.border,
    },

    secondaryButtonText: {
      color: palette.navy,
      fontSize: 14,
      fontWeight: "800",
    },

    error: {
      backgroundColor: palette.dangerSoft,
      color: palette.red,
      borderRadius: 12,
      padding: 12,
      lineHeight: 19,
    },

    pill: {
      backgroundColor: palette.blueSoft,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 30,
      alignSelf: "flex-start",
    },
  }) as SaMiCommonStyles;
}

/* =========================================================
   THEME CONTEXT
========================================================= */

type SaMiThemeContextValue = SaMiTheme;

const SaMiThemeContext =
  createContext<SaMiThemeContextValue | null>(null);

/* =========================================================
   GLOBAL THEME PROVIDER
========================================================= */

type SaMiThemeProviderProps = {
  children: ReactNode;
};

export function SaMiThemeProvider({
  children,
}: SaMiThemeProviderProps) {
  const [mode, setModeState] = useState<SaMiMode>(
    readInitialThemeMode,
  );

  const [overlay, setOverlay] =
    useState<SaMiOverlayOptions | null>(null);

  /* =======================================================
     APPEARANCE CONTROLS
  ======================================================= */

  const setMode = useCallback(
    async (nextMode: SaMiMode): Promise<void> => {
      setModeState(nextMode);

      try {
        await SecureStore.setItemAsync(
          THEME_STORAGE_KEY,
          nextMode,
        );
      } catch (error) {
        console.warn(
          "[SaMi Customer Theme] Could not persist appearance preference.",
          error,
        );
      }
    },
    [],
  );

  const toggleMode = useCallback(async (): Promise<void> => {
    const nextMode = mode === "light" ? "dark" : "light";
    await setMode(nextMode);
  }, [mode, setMode]);

  /* =======================================================
     OVERLAY CONTROLS
  ======================================================= */

  const showOverlay = useCallback(
    (options: SaMiOverlayOptions) => {
      setOverlay(options);
    },
    [],
  );

  const hideOverlay = useCallback(() => {
    setOverlay(null);
  }, []);

  const handleOverlayDismiss = useCallback(() => {
    const activeOverlay = overlay;

    setOverlay(null);

    if (activeOverlay?.onDismiss) {
      activeOverlay.onDismiss();
    } else {
      activeOverlay?.onClose?.();
    }
  }, [overlay]);

  /* =======================================================
     ACTIVE THEME PALETTE
  ======================================================= */

  const colors: SaMiColors =
    mode === "dark" ? darkColors : lightColors;

  const common = useMemo(
    () => createCommonStyles(colors, mode),
    [colors, mode],
  );

  /* =======================================================
     OVERLAY THEME
  ======================================================= */

  const overlayTheme = useMemo<SaMiOverlayTheme>(
    () => ({
      brandNavy: "#000535",
      blueAction: colors.blue,
      onBlue: "#FFFFFF",
      blue: colors.blue,
      blueSoft: colors.blueSoft,
      border: colors.border,
      borderStrong:
        mode === "dark" ? "#596D88" : "#718198",
      overlay: colors.overlay,
      success: colors.success,
      successSoft: colors.successSoft,
      warning: colors.warning,
      warningSoft: colors.warningSoft,
      red: colors.red,
      dangerSoft: colors.dangerSoft,
      surfaceRaised: colors.surfaceElevated,
      surfaceText: colors.text,
      spacing,
    }),
    [colors, mode],
  );

  /* =======================================================
     CONTEXT VALUE
  ======================================================= */

  const value = useMemo<SaMiThemeContextValue>(
    () => ({
      mode,
      colors,
      common,
      isDark: mode === "dark",
      setMode,
      toggleMode,
      showOverlay,
      hideOverlay,
      spacing,
    }),
    [
      mode,
      colors,
      common,
      setMode,
      toggleMode,
      showOverlay,
      hideOverlay,
    ],
  );

  /* =======================================================
     APPLICATION THEME TREE
     One global overlay instance for Customer.
  ======================================================= */

  return createElement(
    SaMiThemeContext.Provider,
    { value },
    children,
    createElement(SaMiOverlay, {
      open: overlay !== null,
      type: overlay?.type ?? "info",
      title: overlay?.title ?? "",
      message: overlay?.message ?? "",
      theme: overlayTheme,
      children: overlay?.children,
      showState: overlay?.showState ?? true,
      primaryAction: overlay?.primaryAction,
      secondaryAction: overlay?.secondaryAction,
      onClose: handleOverlayDismiss,
      onDismiss: handleOverlayDismiss,
      dismissOnBackdrop: overlay?.dismissOnBackdrop,
    }),
  );
}

/* =========================================================
   SHARED THEME HOOK
========================================================= */

export function useSaMiTheme(): SaMiThemeContextValue {
  const context = useContext(SaMiThemeContext);

  if (!context) {
    throw new Error(
      "useSaMiTheme must be used inside SaMiThemeProvider. " +
        "Wrap the Customer application in SaMiThemeProvider in app/_layout.tsx.",
    );
  }

  return context;
}

/* =========================================================
   LEGACY LIGHT-THEME EXPORTS
   Existing screens can continue using these.
========================================================= */

export const colors: SaMiColors = {
  ...lightColors,
};

export const common = createCommonStyles(
  lightColors,
  "light",
);