import { Redirect } from "expo-router";

// Any address that is not a screen goes to capture, the home screen.
export default function NotFound() {
  return <Redirect href="/" />;
}
