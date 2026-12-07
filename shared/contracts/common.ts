import { type OpenAPIHono, z } from '@hono/zod-openapi';

export const ErrorSchema = z
  .object({
    error: z.string(),
  })
  .openapi('ErrorResponse');

export type ErrorResponse = z.infer<typeof ErrorSchema>;

export const OkSchema = z
  .object({
    ok: z.literal(true),
  })
  .openapi('OkResponse');

export type OkResponse = z.infer<typeof OkSchema>;

export const IdParamSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Укажите идентификатор')
    .openapi({
      param: {
        name: 'id',
        in: 'path',
      },
      example: '00000000-0000-0000-0000-000000000001',
    }),
});

export type IdParam = z.infer<typeof IdParamSchema>;

export function jsonContent<T extends z.ZodType>(schema: T, description: string) {
  return {
    description,
    content: {
      'application/json': {
        schema,
      },
    },
  } as const;
}

export function jsonBody<T extends z.ZodType>(schema: T, description?: string) {
  return {
    required: true as const,
    ...(description ? { description } : {}),
    content: {
      'application/json': {
        schema,
      },
    },
  };
}

export const CommonErrorResponses = {
  400: jsonContent(ErrorSchema, 'Некорректные данные'),
  401: jsonContent(ErrorSchema, 'Требуется вход в систему'),
  403: jsonContent(ErrorSchema, 'Нет доступа'),
  404: jsonContent(ErrorSchema, 'Ресурс не найден'),
};

export const StaffSecurity: Array<Record<string, string[]>> = [{ cookieAuth: [] }, { bearerAuth: [] }];
export const AdminSecurity: Array<Record<string, string[]>> = [{ bearerAuth: [] }, { cookieAuth: [] }];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ExtractHonoSchema<T> = T extends OpenAPIHono<any, infer S, any> ? S : never;

export type AssertSatisfies<Impl extends Contract, Contract> = Impl extends Contract ? true : never;

export function toIso(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function toIsoOrNull(value: string | Date | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}
