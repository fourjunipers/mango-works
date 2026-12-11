// Each app's `prebuild` (npm runs it before `next build`):
//   node packages/db/jwks/write-cli.mts <the app's public folder>
// Writes public/.well-known/jwks/<version>.json from MW_JWKS (write.mts says
// what and when it refuses). Exit 1 refuses the build. Prints one line.
import { resolve } from "node:path";
import { writeJwks } from "./write.mts";

const [publicDir, ...rest] = process.argv.slice(2);
if (!publicDir || rest.length) {
  console.error("usage: node packages/db/jwks/write-cli.mts <public folder>");
  process.exit(2);
}

const result = writeJwks({
  env: process.env,
  publicDir: resolve(publicDir),
  log: (line) => console.log(line),
});
if (!result.ok) {
  console.error(`jwks: ${result.reason}`);
  process.exit(1);
}
