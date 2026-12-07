import { apiRequest } from "@desk/module-sdk/web";
import {
  backupLsEntrySchema,
  backupRunSchema,
  backupSnapshotSchema,
  backupStatusSchema,
  backupTargetSchema,
  repoTestResultSchema,
  restoreProgressSchema,
  settingsResponseSchema,
  updateInfoSchema,
  type BackupTargetInput,
} from "@desk/shared";
import { z } from "zod";

// 백업 API (gateway `/api/backup`, `/api/system/update`, ADR 054, 055)

const base = "/api/backup";
const runIdSchema = z.object({ runId: z.string() });

export const backupApi = {
  status: () => apiRequest(`${base}/status`, { schema: backupStatusSchema }),
  targets: () =>
    apiRequest(`${base}/targets`, { schema: z.object({ items: z.array(backupTargetSchema) }) }),
  createTarget: (t: BackupTargetInput) =>
    apiRequest(`${base}/targets`, { method: "POST", body: t, schema: backupTargetSchema }),
  updateTarget: (id: string, t: BackupTargetInput) =>
    apiRequest(`${base}/targets/${id}`, { method: "PUT", body: t, schema: backupTargetSchema }),
  deleteTarget: (id: string) => apiRequest(`${base}/targets/${id}`, { method: "DELETE" }),
  testTarget: (id: string) =>
    apiRequest(`${base}/targets/${id}/test`, { method: "POST", schema: repoTestResultSchema }),
  setPassword: (password: string) =>
    apiRequest(`${base}/password`, {
      method: "PUT",
      body: { password, confirmStored: true },
    }),
  run: (targetId?: string) =>
    apiRequest(`${base}/run`, {
      method: "POST",
      body: targetId === undefined ? {} : { targetId },
      schema: runIdSchema,
    }),
  check: (targetId: string) => apiRequest(`${base}/check`, { method: "POST", body: { targetId } }),
  runs: (limit = 50) =>
    apiRequest(`${base}/runs?limit=${limit}`, {
      schema: z.object({ items: z.array(backupRunSchema) }),
    }),
  snapshots: (targetId: string) =>
    apiRequest(`${base}/targets/${targetId}/snapshots`, {
      schema: z.object({ items: z.array(backupSnapshotSchema) }),
    }),
  ls: (targetId: string, snapshot: string, path: string) =>
    apiRequest(
      `${base}/targets/${targetId}/snapshots/${snapshot}/ls?path=${encodeURIComponent(path)}`,
      { schema: z.object({ items: z.array(backupLsEntrySchema), truncated: z.boolean() }) },
    ),
  restore: (
    targetId: string,
    body: { snapshot: string; paths: string[]; mode: "restored" | "original" },
  ) =>
    apiRequest(`${base}/targets/${targetId}/restore`, {
      method: "POST",
      body,
      schema: runIdSchema,
    }),
  exportArchive: (
    targetId: string,
    body: { snapshot: string; destination: "download" | "files"; folder?: string },
  ) =>
    apiRequest(`${base}/targets/${targetId}/export`, { method: "POST", body, schema: runIdSchema }),
  fullRestore: (targetId: string, snapshot: string) =>
    apiRequest(`${base}/targets/${targetId}/full-restore`, {
      method: "POST",
      body: { snapshot, confirm: "복원" },
    }),
  restoreStatus: () => apiRequest(`${base}/restore/status`, { schema: restoreProgressSchema }),
  downloadUrl: (runId: string) => `${base}/runs/${runId}/download`,
  settings: () => apiRequest("/api/settings/backup", { schema: settingsResponseSchema }),
  saveSettings: (values: Record<string, unknown>) =>
    apiRequest("/api/settings/backup", { method: "PUT", body: { values } }),
  update: () => apiRequest("/api/system/update", { schema: updateInfoSchema }),
  checkUpdate: () =>
    apiRequest("/api/system/update/check", { method: "POST", schema: updateInfoSchema }),
};
