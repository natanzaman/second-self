import { useEffect, useState } from "react";
import { list, subscribe, type OutboxItem } from "./outbox";

/** The items still on this device, kept current as they are sent. */
export function useOutbox(): OutboxItem[] {
  const [items, setItems] = useState<OutboxItem[]>([]);

  useEffect(() => {
    let alive = true;
    const load = () =>
      void list()
        .then((next) => alive && setItems(next))
        .catch(() => undefined);
    load();
    const unsubscribe = subscribe(load);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return items;
}
