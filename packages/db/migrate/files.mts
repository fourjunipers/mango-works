export type Folder = "migrations" | "neon-only";
export type MigrationFile = { version: string; name: string; folder: Folder; path: string; sql: string; checksum: string };
export type Superseded = { version: string; name: string; checksum: string };
export type Baseline = { dir: string; files: { path: string; sql: string }[]; superseded: Superseded[]; checksum: string };
const notBuilt = (): never => {
  throw new Error("not built");
};
export function asCommitted(_bytes: Buffer): string {
  return notBuilt();
}
export function checksum(_text: string): string {
  return notBuilt();
}
export function readFolder(_dir: string, _folder: Folder): MigrationFile[] {
  return notBuilt();
}
export function mergeFolders(_a: MigrationFile[], _b: MigrationFile[]): MigrationFile[] {
  return notBuilt();
}
export function readBaseline(_dir: string): Baseline | null {
  return notBuilt();
}
