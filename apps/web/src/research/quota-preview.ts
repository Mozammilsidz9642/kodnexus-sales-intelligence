import { AI_PROVIDERS, aiProviderQuotaSchema, aiProviderSchema, type AiProvider } from '@kodnexus/shared';

export const providerLabels = { gemini: 'Gemini', groq: 'Groq' } satisfies Record<AiProvider, string>;

export type QuotaPreview = {
  primaryProvider: AiProvider;
  allowFallback: boolean;
  remaining: Record<AiProvider, number>;
};

export const initialQuotaPreview: QuotaPreview = {
  primaryProvider: 'gemini',
  allowFallback: false,
  remaining: { gemini: 3, groq: 2 },
};

export type QuotaChange =
  | { type: 'primary'; provider: AiProvider }
  | { type: 'fallback'; allowFallback: boolean }
  | { type: 'counts'; remaining: Record<AiProvider, number> };

const countSchema = aiProviderQuotaSchema.shape.requestsUsed.removeDefault();

type QuotaChangeResult = { preview: QuotaPreview; event: string } | { error: string } | null;

export function applyQuotaChange(preview: QuotaPreview, change: QuotaChange): QuotaChangeResult {
  switch (change.type) {
    case 'primary': {
      const parsed = aiProviderSchema.safeParse(change.provider);
      if (!parsed.success) return { error: 'Choose Gemini or Groq.' };
      if (preview.primaryProvider === parsed.data) return null;
      return {
        preview: { ...preview, primaryProvider: parsed.data },
        event: `Research preview primary provider set to ${providerLabels[parsed.data]}`,
      };
    }
    case 'fallback':
      if (preview.allowFallback === change.allowFallback) return null;
      return {
        preview: { ...preview, allowFallback: change.allowFallback },
        event: `Research preview fallback ${change.allowFallback ? 'enabled' : 'disabled'}`,
      };
    case 'counts': {
      const { remaining } = change;
      if (AI_PROVIDERS.some((provider) => !countSchema.safeParse(remaining[provider]).success)) {
        return { error: 'Enter a non-negative whole number for each provider.' };
      }
      if (AI_PROVIDERS.every((provider) => preview.remaining[provider] === remaining[provider])) {
        return null;
      }
      return {
        preview: { ...preview, remaining },
        event: `Research preview quota set to Gemini ${remaining.gemini}, Groq ${remaining.groq}`,
      };
    }
  }
}

export function getQuotaDecision(preview: QuotaPreview):
  | { type: 'primary' | 'fallback'; provider: AiProvider }
  | { type: 'pause' } {
  const { primaryProvider, remaining, allowFallback } = preview;
  const fallback = primaryProvider === 'gemini' ? 'groq' : 'gemini';
  if (remaining[primaryProvider] > 0) return { type: 'primary', provider: primaryProvider };
  if (allowFallback && remaining[fallback] > 0) return { type: 'fallback', provider: fallback };
  return { type: 'pause' };
}
