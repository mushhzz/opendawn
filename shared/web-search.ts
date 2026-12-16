export const webSearchProviders = ['wikipedia', 'crossref', 'searxng', 'wikidata'] as const
export type WebSearchProvider = (typeof webSearchProviders)[number]
export const webSearchQueryLimit = 240
export const webSearchResultLimit = 8

export type WebSearchResult = {
  title: string
  url: string
  snippet: string
}

export type WebSearchResponse = { results: WebSearchResult[] }

export function validSearchQuery(query: string) {
  return (
    query.length <= webSearchQueryLimit &&
    query.trim().length > 0 &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(query)
  )
}
