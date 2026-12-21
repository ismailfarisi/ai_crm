import { z } from 'zod';

export const customerMemorySchema = z.object({
  revision: z.number().int().min(0).max(2147483646),
  preferences: z.string().trim().max(1000),
  requirements: z.string().trim().max(1000),
  budget: z.object({
    amount: z.number().positive().max(999999999.99).multipleOf(0.01),
    currency: z.string().regex(/^[A-Z]{3}$/),
  }).strict().nullable(),
}).strict();

export type CustomerMemoryInput = z.infer<typeof customerMemorySchema>;

export interface MemoryOrder {
  id: string;
  number: string;
  date: string;
  total: number;
  currency: string;
}

export interface CustomerMemory {
  companyName: string;
  confirmed: CustomerMemoryInput;
  savedAt: string | null;
  history: {
    orders: MemoryOrder[];
    suggestions: Array<{
      description: string;
      orderCount: number;
      matchesPreferences: boolean;
      orderId: string;
      orderNumber: string;
    }>;
  } | null;
}
