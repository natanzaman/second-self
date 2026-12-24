import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { AppState, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { apiConfigured } from "../lib/api";
import { prepareNotifications, syncLocalReminders, useNotificationTaps } from "../lib/localReminders";
import { registerServiceWorker } from "../lib/serviceWorker";
import { NotConfigured, SetUp, SignIn } from "../screens/Auth";
import { SessionProvider, useSession } from "../session";
import { statusBarStyle } from "../looks";
import { ThemeProvider, useLooks, useTheme } from "../theme";
import { LookFade } from "../ui/Motion";
import { QuickJump } from "../ui/QuickJump";
import { Shell, useWide } from "../ui/Shell";

void SplashScreen.preventAutoHideAsync().catch(() => undefined);
registerServiceWorker();
prepareNotifications();

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <Root />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function Root() {
  // The fonts ship inside the app, so the journal reads the same with no
  // connection. Only the chosen look's are loaded; the splash stays until they are.
  const { ready: fontsReady } = useLooks();
  const theme = useTheme();
  const { colors } = theme;

  return (
    <>
      {/* The paper is behind the bar here; the Shell takes over where it draws a skin's cover band. */}
      <StatusBar style={statusBarStyle(theme, false)} />
      <View style={{ flex: 1, backgroundColor: colors.paper }}>
        <LookFade lookId={theme.id} ready={fontsReady}>
          {apiConfigured ? (
            <SessionProvider>
              <Gate fontsReady={fontsReady} />
            </SessionProvider>
          ) : (
            <Unconfigured fontsReady={fontsReady} />
          )}
        </LookFade>
      </View>
    </>
  );
}

function Unconfigured({ fontsReady }: { fontsReady: boolean }) {
  useEffect(() => {
    if (fontsReady) void SplashScreen.hideAsync().catch(() => undefined);
  }, [fontsReady]);
  return fontsReady ? <NotConfigured /> : null;
}

/** Until you are signed in, the sign-in or first-run screens stand in for the whole app. */
function Gate({ fontsReady }: { fontsReady: boolean }) {
  const session = useSession();
  const { colors } = useTheme();
  const wide = useWide();
  const ready = fontsReady && session.auth !== "loading";

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  if (!ready) return null;
  if (session.auth === "setup") return <SetUp />;
  if (session.auth === "signed_out") return <SignIn />;

  return (
    <Shell>
      <Reminders />
      <QuickJump />
      <Stack screenOptions={{ headerShown: false, animation: "fade", animationDuration: 180, contentStyle: { backgroundColor: wide && colors.cover ? colors.cover : colors.paper } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="entries/[id]" />
        <Stack.Screen name="people/[id]" />
        <Stack.Screen name="memories/[id]" />
        <Stack.Screen name="tracks/[id]" />
        <Stack.Screen name="tracks/new" />
        <Stack.Screen name="letters/index" />
        <Stack.Screen name="letters/new" />
        <Stack.Screen name="letters/[id]" />
        <Stack.Screen name="chapters/index" />
        <Stack.Screen name="chapters/[id]" />
        <Stack.Screen name="chapters/new" />
        <Stack.Screen name="decisions/index" />
        <Stack.Screen name="decisions/[id]" />
        <Stack.Screen name="decisions/new" />
        <Stack.Screen name="wall" />
        <Stack.Screen name="book" />
        <Stack.Screen name="listen" />
        <Stack.Screen name="import" />
      </Stack>
    </Shell>
  );
}

/**
 * Keeps the phone's own reminder notifications in step with the journal (on
 * opening the app and each time it comes back to the front), and opens Today
 * when one is tapped. In the browser both are the service worker's job.
 */
function Reminders() {
  useNotificationTaps();
  useEffect(() => {
    void syncLocalReminders();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncLocalReminders();
    });
    return () => subscription.remove();
  }, []);
  return null;
}
