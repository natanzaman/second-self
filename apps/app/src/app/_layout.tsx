import { BricolageGrotesque_300Light } from "@expo-google-fonts/bricolage-grotesque/300Light";
import { BricolageGrotesque_400Regular } from "@expo-google-fonts/bricolage-grotesque/400Regular";
import { BricolageGrotesque_500Medium } from "@expo-google-fonts/bricolage-grotesque/500Medium";
import { BricolageGrotesque_600SemiBold } from "@expo-google-fonts/bricolage-grotesque/600SemiBold";
import { BricolageGrotesque_700Bold } from "@expo-google-fonts/bricolage-grotesque/700Bold";
import { Literata_400Regular } from "@expo-google-fonts/literata/400Regular";
import { Literata_400Regular_Italic } from "@expo-google-fonts/literata/400Regular_Italic";
import { useFonts } from "expo-font";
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
import { useTheme } from "../theme";
import { Shell } from "../ui/Shell";

void SplashScreen.preventAutoHideAsync().catch(() => undefined);
registerServiceWorker();
prepareNotifications();

export default function RootLayout() {
  // The fonts ship inside the app, so the journal reads the same with no connection.
  const [fontsLoaded, fontError] = useFonts({
    BricolageGrotesque_300Light,
    BricolageGrotesque_400Regular,
    BricolageGrotesque_500Medium,
    BricolageGrotesque_600SemiBold,
    BricolageGrotesque_700Bold,
    Literata_400Regular,
    Literata_400Regular_Italic,
  });
  const { colors, dark } = useTheme();

  return (
    <SafeAreaProvider>
      <StatusBar style={dark ? "light" : "dark"} />
      <View style={{ flex: 1, backgroundColor: colors.paper }}>
        {apiConfigured ? (
          <SessionProvider>
            <Gate fontsReady={fontsLoaded || !!fontError} />
          </SessionProvider>
        ) : (
          <Unconfigured fontsReady={fontsLoaded || !!fontError} />
        )}
      </View>
    </SafeAreaProvider>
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
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="entries/[id]" />
        <Stack.Screen name="people/[id]" />
        <Stack.Screen name="memories/[id]" />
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
