import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { ConvexAuthProvider } from "@convex-dev/auth/react";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { convex, tokenStorage } from "../lib/convex";
import { SessionProvider, useSession } from "../lib/session";
import { colors } from "../lib/theme";
import { DeactivatedAccount, ForcedPasswordChange } from "../components/AccountGates";
import { PushBridge } from "../components/PushBridge";
import { OfflineBanner } from "../components/OfflineBanner";
import { ToastHost } from "../lib/toast";
import { useWelcomeSeen } from "../lib/onboarding";

export { ScreenError as ErrorBoundary } from "../components/ScreenError";

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  return (
    <ConvexAuthProvider client={convex} storage={tokenStorage}>
      {/* One keyboard handler for iOS and Android (edge-to-edge included), so forms behave the same on both. */}
      <KeyboardProvider>
        <SessionProvider>
          <StatusBar style="dark" />
          <RootStack />
        </SessionProvider>
      </KeyboardProvider>
    </ConvexAuthProvider>
  );
}

/** Screens anyone may open without signing in. */
const PUBLIC = new Set(["welcome", "sign-in", "forgot-password"]);

function RootStack() {
  const { loading: sessionLoading, signedIn, user, deactivated, isPortal } = useSession();
  const welcomeSeen = useWelcomeSeen();
  const loading = sessionLoading || welcomeSeen === undefined;
  const segments = useSegments();
  const router = useRouter();
  const first = segments[0] ?? "";

  // The splash stays up until we know who is signed in and whether this
  // device has seen the welcome tour.
  useEffect(() => {
    if (!loading) SplashScreen.hideAsync();
  }, [loading]);

  // Keep everyone where they belong, whatever link opened the app: signed-out
  // people see the welcome tour once, then sign-in; portal users stay in the
  // portal and staff out of it.
  useEffect(() => {
    if (loading) return;
    if (!signedIn || !user) {
      if (!welcomeSeen && first !== "welcome") router.replace("/welcome");
      else if (!PUBLIC.has(first)) router.replace("/sign-in");
    } else if (PUBLIC.has(first)) {
      router.replace("/");
    } else if (isPortal && first !== "portal") {
      router.replace("/portal");
    } else if (!isPortal && first === "portal") {
      router.replace("/");
    }
  }, [loading, signedIn, user, isPortal, first, router, welcomeSeen]);

  return (
    <View style={{ flex: 1 }}>
      <Stack
        screenOptions={{
          headerTintColor: colors.brand,
          headerTitleStyle: { color: colors.text, fontWeight: "700" },
          headerStyle: { backgroundColor: colors.card },
          contentStyle: { backgroundColor: colors.background },
          headerBackButtonDisplayMode: "minimal",
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="welcome" options={{ headerShown: false, animation: "fade" }} />
        <Stack.Screen name="sign-in" options={{ headerShown: false, animation: "fade" }} />
        <Stack.Screen name="forgot-password" options={{ title: "Reset password" }} />
        <Stack.Screen name="hub" options={{ headerShown: false }} />
        <Stack.Screen name="notifications" options={{ title: "Notifications" }} />
        <Stack.Screen name="account" options={{ title: "Your account" }} />
        <Stack.Screen name="crm" options={{ headerShown: false }} />
        <Stack.Screen name="stay" options={{ headerShown: false }} />
        <Stack.Screen name="worth" options={{ headerShown: false }} />
        <Stack.Screen name="finance" options={{ headerShown: false }} />
        <Stack.Screen name="dev" options={{ headerShown: false }} />
        <Stack.Screen name="media" options={{ headerShown: false }} />
        <Stack.Screen name="portal" options={{ headerShown: false }} />
        <Stack.Screen name="admin" options={{ headerShown: false }} />
        <Stack.Screen name="platform" options={{ title: "Platform" }} />
        <Stack.Screen name="assistant" options={{ title: "Copilot" }} />
      </Stack>
      <PushBridge />
      <OfflineBanner />
      <ToastHost />
      {deactivated && (
        <View style={StyleSheet.absoluteFill}>
          <DeactivatedAccount />
        </View>
      )}
      {user?.resetPasswordOnNextLogin && (
        <View style={StyleSheet.absoluteFill}>
          <ForcedPasswordChange />
        </View>
      )}
    </View>
  );
}
