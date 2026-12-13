// Placeholder: the page pin tests' old pattern, to see the new test red.
export function signerImports(source: string): string[] {
  return [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"@mango\/db\/signer"/g)].map((m) => m[1].trim());
}
