// Placeholder so the tests run red against plain fetch (replaced next commit).
export type TokenSource = {
  token(): string | Promise<string>;
  retryToken(): string | Promise<string>;
};
export function dataApiFetch(o: {
  baseUrl: string;
  tokens: TokenSource;
  fetch?: typeof fetch;
}): typeof fetch {
  return o.fetch ?? fetch;
}
