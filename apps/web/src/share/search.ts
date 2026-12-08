import { z } from "zod";

/** `/share` 주소 파라미터: Service Worker가 붙이는 보관 ID / 실패 상태 */
export const shareSearchSchema = z.object({
  received: z.string().max(64).optional(),
  status: z.enum(["no-sw", "error"]).optional(),
});
export type ShareSearch = z.infer<typeof shareSearchSchema>;
