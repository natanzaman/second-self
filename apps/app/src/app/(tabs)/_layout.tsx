import { Tabs } from "expo-router";
import { useTheme } from "../../theme";

// The places. Their navigation is drawn by the Shell (tabs on a phone, a rail
// on a wide screen), so the navigator's own tab bar is switched off. Inbox and
// Settings are places too, though a phone reaches them from Today and Capture
// rather than from a tab; Search, from the top of Timeline.
export default function PlacesLayout() {
  const { colors } = useTheme();
  return (
    <Tabs tabBar={() => null} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.paper } }}>
      <Tabs.Screen name="index" options={{ title: "Capture" }} />
      <Tabs.Screen name="today" options={{ title: "Today" }} />
      <Tabs.Screen name="inbox" options={{ title: "Inbox" }} />
      <Tabs.Screen name="tracks" options={{ title: "Tracks" }} />
      <Tabs.Screen name="timeline" options={{ title: "Timeline" }} />
      <Tabs.Screen name="look-back" options={{ title: "Look back" }} />
      <Tabs.Screen name="people" options={{ title: "People" }} />
      <Tabs.Screen name="memories" options={{ title: "Core memories" }} />
      <Tabs.Screen name="search" options={{ title: "Search" }} />
      <Tabs.Screen name="settings" options={{ title: "Settings" }} />
    </Tabs>
  );
}
