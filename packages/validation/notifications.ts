import { z } from 'zod';

const tone = z.enum(['fun', 'serious']);
const offset = z.number().int().min(1).max(120);
export const notificationPreferencesForm = z.object({ chime: z.boolean().optional(), vibration: z.boolean().optional(), reminders: z.boolean().optional(), enabled: z.boolean(), inApp: z.boolean(), tone }).strict();
export const notificationConfigForm = z.object({
  enabled: z.boolean(),
  offsets: z.object({ startBefore: offset, startFirst: offset, startSecond: offset, endBefore: offset, endFirst: offset, endSecond: offset }).strict(),
}).strict().refine(({ offsets }) => offsets.startFirst < offsets.startSecond && offsets.endFirst < offsets.endSecond);
export const notificationContentForm = z.object({ title: z.string().trim().min(1).max(65), message: z.string().trim().min(1).max(200) }).strict();
export const notificationTemplateForm = notificationContentForm.extend({
  group: z.enum(['before-in', 'missed-in', 'before-out', 'missed-out', 'completed']), tone,
});
