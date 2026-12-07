export type Statement = { text: string; line: number };
export type Finding = { line: number; statement: string; reason: string };
const notBuilt = (): never => {
  throw new Error("not built");
};
export function splitTopLevel(_sql: string): Statement[] {
  return notBuilt();
}
export function transactionControl(_sql: string): Finding[] {
  return notBuilt();
}
