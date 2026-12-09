import { z } from 'zod';

export interface Endpoint {
  readonly path: `/${string}`;
  readonly method: 'get' | 'post' | 'put' | 'delete' | 'patch';
  readonly description?: string;
  readonly params?: z.ZodObject;
  readonly query?: z.ZodObject;
  readonly body?: z.ZodType;
  readonly binaryBody?: {
    readonly mediaTypes: readonly string[];
    readonly description: string;
  };
  readonly response: z.ZodType;
  readonly responseMediaType?: 'text/plain';
  readonly retryAfterStatuses?: readonly number[];
  readonly success?: readonly number[];
  readonly responseByStatus?: Readonly<Record<number, z.ZodType>>;
  readonly errors?: readonly number[];
}

export type RequestBody<E extends { body: z.ZodType }> = z.input<E['body']>;
export type RequestQuery<E extends { query: z.ZodType }> = z.input<E['query']>;
export type RequestParams<E extends { params: z.ZodType }> = z.input<
  E['params']
>;
export type ResponseBody<E extends Endpoint> = z.output<E['response']>;

export const addressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((value) => value.toLowerCase() as `0x${string}`);
export const hashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value) => value.toLowerCase() as `0x${string}`);
export const hexData = z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/);
export const uintString = z.string().regex(/^(0|[1-9]\d{0,77})$/);
export const uint256String = uintString.pipe(
  z.string().refine((value) => BigInt(value) < 2n ** 256n),
);
export const minBlockQuery = z.object({ minBlock: uintString.optional() });

export const apiErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
  indexedBlock: uintString.nullable().optional(),
});
