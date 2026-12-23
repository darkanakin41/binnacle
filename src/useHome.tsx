import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { Home } from "./components/organisms/Home/Home";
import type { KubeconfigReview } from "./components/molecules/ReviewKubeconfig/ReviewKubeconfig";
import { RefusedKubeconfigs, type RefusedFile } from "./components/molecules/RefusedKubeconfigs/RefusedKubeconfigs";
import type { HomeCluster, Probe, Reach, Snapshot } from "./components/molecules/ClusterCard/ClusterCard";
import type { Connection, ConnectError } from "./App";
import type { AllClusterSettings } from "./clusters";

const reachOf = (error: ConnectError): Reach => ({ state: error.kind === "login" ? "signin" : "unreachable", message: error.message });

let saving = Promise.resolve();
// One save at a time, so an older list never lands after a newer one.
function saveFavourites(favourites: string[]) {
  saving = saving.then(() => invoke<void>("save_favourites", { favourites })).catch((reason) => console.error(reason));
}

/**
 * The data of Home: the clusters, their snapshots and live probes, and the pinned ones. `home` is Home itself, `open`
 * connects a cluster, `connected` lists the contexts connected since the app started, and `connections` is how
 * Settings > Clusters shows each one. `reach` is what the last probe of each said, and `probe` asks again.
 * `refresh` reads the snapshots again, for when Home is shown.
 */
export function useHome(onConnected: (context: string) => void, settings: AllClusterSettings) {
  const [clusters, setClusters] = useState<HomeCluster[]>();
  const [connected, setConnected] = useState<string[]>([]);
  const [favourites, setFavourites] = useState<string[]>([]);
  const [reach, setReach] = useState<Record<string, Reach>>({});
  const [opening, setOpening] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<KubeconfigReview & { path: string }>();
  const [error, setError] = useState<string>();
  const [refused, setRefused] = useState<RefusedFile[]>([]);

  const setOne = (context: string, one: Reach) => setReach((all) => ({ ...all, [context]: one }));

  const probe = useCallback((context: string) => {
    setOne(context, { state: "probing" });
    invoke<Probe>("probe_cluster", { context }).then(
      (probe) => setOne(context, { state: "reachable", probe }),
      (error: ConnectError) => setOne(context, reachOf(error)),
    );
  }, []);

  // The sidebar of a connected cluster counts its problems again into the snapshot Home shows.
  const refresh = useCallback(
    () =>
      invoke<HomeCluster[]>("list_clusters").then(
        (all) => {
          setClusters(all);
          return all;
        },
        (reason) => {
          setError(String(reason));
          return [];
        },
      ),
    [],
  );

  const load = useCallback(() => {
    invoke<RefusedFile[]>("refused_kubeconfigs").then(setRefused, (reason) => setError(String(reason)));
    // Only clusters opened before: a probe of a new one would run its exec plugin before the user asked.
    return refresh().then((all) => all.filter(({ snapshot }) => snapshot).forEach(({ context }) => probe(context)));
  }, [refresh, probe]);

  useEffect(() => {
    load();
    invoke<string[]>("load_favourites").then(setFavourites, (reason) => setError(`Pinned clusters unreadable: ${reason}`));
  }, [load]);

  // After an expired sign-in, it signs in again first, with the login command of the exec plugin when the app knows it.
  const open = (context: string) => {
    setOpening(context);
    const signIn = reach[context]?.state === "signin" ? invoke<void>("relogin", { context }) : Promise.resolve();
    signIn.then(() => invoke<Snapshot>("connect_cluster", { context })).then(
      (snapshot) => {
        setClusters((all) => all?.map((cluster) => (cluster.context === context ? { ...cluster, snapshot } : cluster)));
        setOne(context, { state: "reachable", probe: snapshot });
        setOpening(undefined);
        setConnected((all) => (all.includes(context) ? all : [...all, context]));
        onConnected(context);
      },
      (error: ConnectError) => {
        setOne(context, reachOf(error));
        setOpening(undefined);
      },
    );
  };

  const add = () => {
    setAdding(true);
    invoke<(KubeconfigReview & { path: string }) | null>("pick_kubeconfig")
      .then((file) => setPicked(file ?? undefined), (reason) => setError(String(reason)))
      .finally(() => setAdding(false));
  };

  const toggleFavourite = (context: string) => {
    const next = favourites.includes(context) ? favourites.filter((other) => other !== context) : [...favourites, context];
    setFavourites(next);
    saveFavourites(next);
  };

  const home = (
    <>
      {error && <p role="alert">{error}</p>}
      <RefusedKubeconfigs files={refused} />
      {clusters && (
        <Home
          clusters={clusters}
          settings={settings}
          favourites={favourites}
          reach={reach}
          opening={opening}
          adding={adding}
          now={Date.now()}
          onOpen={open}
          onRetry={probe}
          onToggleFavourite={toggleFavourite}
          picked={picked}
          onAdd={add}
          onConfirmPicked={() => invoke<void>("add_kubeconfig", { path: picked?.path }).then(load).then(() => setPicked(undefined))}
          onCancelPicked={() => setPicked(undefined)}
          onCheckPaste={(text) => invoke<KubeconfigReview>("check_kubeconfig", { text })}
          onPaste={(text) => invoke<string>("add_pasted_kubeconfig", { text }).then(load)}
        />
      )}
    </>
  );
  const connections = Object.fromEntries(
    (clusters ?? []).map(({ context, snapshot }): [string, Connection] => {
      const one = reach[context];
      const error: ConnectError | undefined =
        one && "message" in one ? { kind: one.state === "signin" ? "login" : "failed", message: one.message } : undefined;
      const version = connected.includes(context) ? snapshot?.version : undefined;
      return [context, { connecting: opening === context, version, error }];
    }),
  );
  return { home, clusters: clusters ?? [], connected, connections, open, reach, probe, refresh };
}
