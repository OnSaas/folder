import type { AutocleanSettings, TrashCandidate } from "../../shared/utils/autoclean";
import type { AutocleanResult } from "./run";

export type AutocleanDirectory = {
  readSettings(): Promise<unknown>;
  writeSettings(settings: AutocleanSettings): Promise<void>;
  listTrash(): Promise<TrashCandidate[]>;
  clean(settings: AutocleanSettings, now: number): Promise<AutocleanResult>;
};
