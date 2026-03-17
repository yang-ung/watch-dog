import { z } from "zod";

export const chatRequestSchema = z.object({
  thread_id: z.string().trim().min(1, "thread_id는 비어 있을 수 없습니다."),
  message: z.string().trim().min(1, "message는 비어 있을 수 없습니다.")
});

const optionalNullableFieldSchema = z
  .union([z.string().trim().min(1), z.number().finite()])
  .nullable()
  .optional();

export const extractedFieldsSchema = z.object({
  Product: optionalNullableFieldSchema,
  Defect: optionalNullableFieldSchema,
  Firmware: optionalNullableFieldSchema,
  Dump: optionalNullableFieldSchema,
  Slot: optionalNullableFieldSchema
});

export const reportSchema = z.object({
  title: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  probable_causes: z.array(z.string().trim().min(1)).min(1).max(5),
  recommended_actions: z.array(z.string().trim().min(1)).min(1).max(5)
});
