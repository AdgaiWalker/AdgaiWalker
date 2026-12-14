import { useEffect, useState } from "react";
import {
  GOODLOOP_RIVER_ID,
  GOODLOOP_RIVER_ORIGIN,
  type ConnectedRiverConfig,
} from "@walker/shared";

const STORAGE_KEY = "walker_connected_rivers_v1";
const CHANGE_EVENT = "walker:rivers-changed";

export const DEFAULT_GOODLOOP_RIVER: ConnectedRiverConfig = {
  id: GOODLOOP_RIVER_ID,
  name: "Goodloop",
  origin: GOODLOOP_RIVER_ORIGIN,
  studioOrigin: "https://studio.goodloop.si",
  embedUrl: "https://studio.goodloop.si/embed",
  mode: "legacy",
};

export function loadConnectedRivers(): ConnectedRiverConfig[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [DEFAULT_GOODLOOP_RIVER];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return [DEFAULT_GOODLOOP_RIVER];
    const valid = parsed.filter(
      (item): item is ConnectedRiverConfig =>
        Boolean(item && typeof item === "object") &&
        typeof (item as ConnectedRiverConfig).id === "string" &&
        typeof (item as ConnectedRiverConfig).name === "string" &&
        typeof (item as ConnectedRiverConfig).embedUrl === "string" &&
        ((item as ConnectedRiverConfig).mode === "studio" ||
          (item as ConnectedRiverConfig).mode === "legacy"),
    );
    return valid.length > 0 ? valid : [DEFAULT_GOODLOOP_RIVER];
  } catch {
    return [DEFAULT_GOODLOOP_RIVER];
  }
}

export function saveConnectedRivers(rivers: ConnectedRiverConfig[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rivers));
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useConnectedRivers(): [ConnectedRiverConfig[], (next: ConnectedRiverConfig[]) => void] {
  const [rivers, setRivers] = useState<ConnectedRiverConfig[]>(() => loadConnectedRivers());

  useEffect(() => {
    const sync = () => setRivers(loadConnectedRivers());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const update = (next: ConnectedRiverConfig[]) => {
    saveConnectedRivers(next);
    setRivers(next);
  };

  return [rivers, update];
}
