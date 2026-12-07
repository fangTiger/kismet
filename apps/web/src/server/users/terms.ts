import { userWriteEndpoints } from 'kismet-api';
import type { z } from 'zod';

const officialTermsSchema = userWriteEndpoints.acceptTerms.body.pick({
  version: true,
  contentHash: true,
});

export type OfficialTerms = z.output<typeof officialTermsSchema>;

export function readOfficialTerms(
  config: { version?: string; contentHash?: string } = {
    version: process.env.TERMS_VERSION,
    contentHash: process.env.TERMS_CONTENT_HASH,
  },
): OfficialTerms | undefined {
  const parsed = officialTermsSchema.safeParse(config);
  return parsed.data;
}
