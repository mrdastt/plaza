import { latest, type StatusEntry, type TaskProgress } from "../../shared/status";
import { Live } from "../live";

export type StatusMap = Record<string, StatusEntry[]>;
export type ProgressMap = Record<string, TaskProgress>;
export const statusLive = () => new Live<StatusMap>({});
export const progressLive = () => new Live<ProgressMap>({});
export const workspaceStatus = (map: StatusMap, workspaceId: string) => latest(map[workspaceId] ?? []);
