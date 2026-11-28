import { Tabs } from "expo-router";
import { useTheme } from "../../theme";

// The four places. Their navigation is drawn by the Shell (tabs on a phone, a
// rail on a wide screen), so the navigator's own tab bar is switched off.
export default function PlacesLayout() {
  const { colors } = useTheme();
  return (
    <Tabs tabBar={() => null} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.paper } }}>
      <Tabs.Screen name="index" options={{ title: "Capture" }} />
      <Tabs.Screen name="timeline" options={{ title: "Timeline" }} />
      <Tabs.Screen name="search" options={{ title: "Search" }} />
      <Tabs.Screen name="settings" options={{ title: "Settings" }} />
    </Tabs>
  );
}
