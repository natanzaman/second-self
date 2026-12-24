import { useFocusEffect, useRouter, type Href } from "expo-router";
import { useCallback, useRef } from "react";

/** Opens a screen on top of this one. A quick second press is ignored until this screen is the one in front again. */
export function usePushOnce(): (href: Href) => void {
  const router = useRouter();
  const leaving = useRef(false);
  useFocusEffect(
    useCallback(() => {
      leaving.current = false;
    }, []),
  );
  return useCallback(
    (href) => {
      if (leaving.current) return;
      leaving.current = true;
      router.push(href);
    },
    [router],
  );
}
