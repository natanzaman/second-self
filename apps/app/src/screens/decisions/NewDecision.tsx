import { useRouter } from "expo-router";
import { leave } from "../../ui/confirm";
import { LinkText } from "../../ui/controls";
import { Screen, ScreenTitle, useGo } from "../../ui/Shell";
import { DecisionForm } from "./DecisionForm";

/** Writing down a decision, on top of the places. Saved, it shows the decision as it will be kept. */
export function NewDecision() {
  const router = useRouter();
  const go = useGo();
  return (
    <Screen>
      <LinkText variant="small" soft label="Back to look back" onPress={() => void leave(() => go("/look-back"))} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
      <ScreenTitle>New decision</ScreenTitle>
      <DecisionForm onSaved={(decision) => router.replace(`/decisions/${decision.id}`)} onCancel={() => router.dismissTo("/decisions")} />
    </Screen>
  );
}
