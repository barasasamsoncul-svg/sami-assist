import { ComponentProps } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { router, usePathname, type Href } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useSaMiTheme } from "@/theme";
import { useCustomerCallMiniPlayer } from "@/features/errands/customer-call-mini-player-state";

type IoniconName = ComponentProps<typeof Ionicons>["name"];

type TabItem = {
  path: string;
  href: Href;
  label: string;
  icon: IoniconName;
  activeIcon: IoniconName;
};

const tabs: TabItem[] = [
  {
    path: "/",
    href: "/(app)",
    label: "Home",
    icon: "home-outline",
    activeIcon: "home",
  },
  {
    path: "/errands",
    href: "/(app)/errands",
    label: "My Orders",
    icon: "receipt-outline",
    activeIcon: "receipt",
  },
  {
    path: "/account",
    href: "/(app)/account",
    label: "Profile",
    icon: "person-outline",
    activeIcon: "person",
  },
];

const VISIBLE_PATHS = new Set(["/", "/errands", "/account"]);

export default function CustomerFooter() {
  const pathname = usePathname();
  const insets = useSafeAreaInsets();

  const { colors } = useSaMiTheme();
  const callPlayer = useCustomerCallMiniPlayer();
  const hasMinimizedCall = Boolean(callPlayer?.minimized);

  const currentPath =
    pathname === "/index" ||
    pathname === "/(app)" ||
    pathname === ""
      ? "/"
      : pathname;

  // During a minimized call, keep navigation available on every errand page.
  if (!VISIBLE_PATHS.has(currentPath) && !hasMinimizedCall) {
    return null;
  }

  function renderTab(tab: TabItem) {
    const selected = tab.path === currentPath;

    return (
      <Pressable
        key={tab.path}
        accessibilityRole="tab"
        accessibilityLabel={tab.label}
        accessibilityState={{ selected }}
        onPress={() => {
          if (!selected) {
            // Push over the still-mounted call route; replace would unmount WebRTC.
            if (hasMinimizedCall) router.push(tab.href);
            else router.replace(tab.href);
          }
        }}
        hitSlop={{ top: 6, bottom: 6 }}
        style={({ pressed }) => [
          styles.tabButton,
          { opacity: pressed ? 0.6 : 1 },
        ]}
      >
        <View
          style={[
            styles.iconWrap,
            selected && {
              backgroundColor: colors.blueSoft,
            },
          ]}
        >
          <Ionicons
            name={selected ? tab.activeIcon : tab.icon}
            size={22}
            color={
              selected ? colors.blue : colors.muted
            }
          />
        </View>

        <Text
          numberOfLines={1}
          style={[
            styles.tabLabel,
            {
              color: selected
                ? colors.blue
                : colors.muted,
              fontWeight: selected ? "800" : "600",
            },
          ]}
        >
          {tab.label}
        </Text>
      </Pressable>
    );
  }

  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.footer,
        {
          backgroundColor: colors.surface,
          paddingBottom: Math.max(insets.bottom, 8),
        },
      ]}
    >
      {tabs.map(renderTab)}
    </View>
  );
}

const styles = StyleSheet.create({
  footer: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingHorizontal: 18,
    paddingTop: 6,
    borderTopWidth: 0,
    elevation: 0,
    shadowOpacity: 0,
  },

  tabButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },

  iconWrap: {
    width: 44,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },

  tabLabel: {
    fontSize: 10.5,
    letterSpacing: 0.05,
  },
});