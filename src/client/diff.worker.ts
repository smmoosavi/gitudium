import { computeModel, type DiffRequest } from "./vscodeDiff";

self.onmessage = async ({ data }: MessageEvent<DiffRequest>) => {
  try {
    self.postMessage(await computeModel(data));
  } catch {
    self.postMessage(null);
  }
};
