import { View } from "react-native";
import { syncLocalReminders } from "../lib/localReminders";
import { LinkText } from "../ui/controls";
import { Screen, ScreenTitle, useGo } from "../ui/Shell";
import { TrackForm } from "./tracks/TrackForm";

/** Making a track by hand. It opens on top of the places, and goes back to Tracks when made or called off. */
export function NewTrack() {
  const go = useGo();
  return (
    <Screen>
      <View style={{ flexDirection: "row", marginBottom: 16 }}>
        <LinkText variant="small" soft label="Cancel" accessibilityLabel="Cancel the new track" onPress={() => go("/tracks")} />
      </View>
      <ScreenTitle>New track</ScreenTitle>
      <TrackForm
        onSaved={() => {
          // A nudge time on the new track: the phone sets its own nudges when the journal cannot push to it.
          void syncLocalReminders();
          go("/tracks");
        }}
        onCancel={() => go("/tracks")} />
    </Screen>
  );
}
