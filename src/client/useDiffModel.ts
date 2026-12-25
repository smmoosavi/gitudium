import { useEffect, useMemo, useState } from "react";
import { canShowFullFile, type ContextSources } from "./diffContext";
import { buildDiffModel, type DiffModel } from "./diffModel";
import type { DiffRequest } from "./vscodeDiff";

export function useDiffModel(patch: string, sources?: ContextSources, filtered = false) {
  const request = useMemo<DiffRequest | undefined>(() => {
    if (!sources?.before || !sources.after || !patch || !canShowFullFile(sources)) return;
    return { sources, filteredPatch: filtered ? patch : undefined };
  }, [sources, patch, filtered]);
  const [result, setResult] = useState<{ request: DiffRequest; model: DiffModel }>();
  useEffect(() => {
    if (!request) return;
    // Keep the Git patch visible if a worker fails, stalls or is unavailable.
    let worker: Worker;
    try {
      worker = new Worker(new URL("./diff.worker.ts", import.meta.url), { type: "module" });
    } catch { return; }
    const timer = setTimeout(stop, 2500);
    function stop() {
      clearTimeout(timer);
      worker.terminate();
    }
    worker.onmessage = ({ data }: MessageEvent<DiffModel | null>) => {
      if (data) setResult({ request, model: data });
      stop();
    };
    worker.onerror = worker.onmessageerror = stop;
    worker.postMessage(request);
    return stop;
  }, [request]);
  return useMemo(() => result && result.request === request ? result.model : buildDiffModel(patch), [request, result, patch]);
}
