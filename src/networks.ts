// The network registry (networks/*.json). Feed URLs there are hints; callers
// may refresh them from the transport.data.gouv.fr API.

export interface NetworkInfo {
  id: string;
  name: string;
  modes: string[];
  dataset: string;
  transport_resource_id?: number;
  gtfs?: string;
  realtime?: { trip_updates?: string; vehicle_positions?: string; service_alerts?: string };
  /** Other networks whose live feeds (trip updates, alerts) also cover this one's vehicles, matched by train number. */
  also_live?: string[];
  notes?: string;
}
export interface Registry {
  region: string;
  networks: NetworkInfo[];
}

export function findNetwork(reg: Registry, id: string): NetworkInfo {
  const n = reg.networks.find((x) => x.id === id);
  if (!n) throw new Error(`unknown network "${id}" (known: ${reg.networks.map((x) => x.id).join(", ")})`);
  return n;
}

const API = "https://transport.data.gouv.fr";

/** Ask transport.data.gouv.fr for the current GTFS download URL of a dataset. */
export async function currentGtfsUrl(n: NetworkInfo): Promise<string | undefined> {
  const res = await fetch(`${API}/api/datasets/${n.dataset}`);
  if (!res.ok) return undefined;
  const d = (await res.json()) as { resources?: { format?: string; url?: string; original_url?: string }[] };
  const r = d.resources?.find((x) => x.format === "GTFS");
  return r?.original_url ?? r?.url;
}

/**
 * Latest backup of a resource kept by transport.data.gouv.fr (resource history).
 * Used when the publisher's own host can't be reached.
 */
export async function historyGtfsUrl(n: NetworkInfo): Promise<string | undefined> {
  if (!n.transport_resource_id) return undefined;
  const res = await fetch(`${API}/resources/${n.transport_resource_id}`);
  if (!res.ok) return undefined;
  const html = await res.text();
  const urls = [...html.matchAll(/https:\/\/[^"'\s]*resource-history[^"'\s]*\.zip/g)].map((m) => m[0]);
  return urls.sort().at(-1);
}
