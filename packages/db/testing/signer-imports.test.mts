// signerImports() (Neon step 5.7; 5.6 review point 4): the admin pages'
// pin tests read what a page takes from @mango/db/signer. Every form of
// import is caught, in either quote, so a page can't take more than
// signingKid() by writing its import another way.
import { describe, expect, it } from "vitest";
import { signerImports } from "./signer-imports.mts";

describe("signerImports()", () => {
  it("named, in double quotes", () => {
    expect(signerImports(`import { signingKid } from "@mango/db/signer";`)).toEqual(["signingKid"]);
  });

  it("named, in single quotes", () => {
    expect(signerImports(`import { signingKid, userToken } from '@mango/db/signer';`)).toEqual([
      "signingKid",
      "userToken",
    ]);
  });

  it("named, over several lines, with type and as", () => {
    expect(
      signerImports(`import {\n  signingKid,\n  type Signer,\n  userToken as t,\n} from "@mango/db/signer";`),
    ).toEqual(["signingKid", "type Signer", "userToken as t"]);
    expect(signerImports(`import type { Signer } from "@mango/db/signer";`)).toEqual(["type Signer"]);
  });

  it("a namespace import, in either quote", () => {
    expect(signerImports(`import * as signer from "@mango/db/signer";`)).toEqual(["* as signer"]);
    expect(signerImports(`import * as signer from '@mango/db/signer';`)).toEqual(["* as signer"]);
  });

  it("a default import, alone or with named ones", () => {
    expect(signerImports(`import signer from "@mango/db/signer";`)).toEqual(["default as signer"]);
    expect(signerImports(`import signer, { signingKid } from '@mango/db/signer';`)).toEqual([
      "default as signer",
      "signingKid",
    ]);
    expect(signerImports(`import signer, * as all from "@mango/db/signer";`)).toEqual([
      "default as signer",
      "* as all",
    ]);
  });

  it("a bare import, a dynamic import, a re-export and a require", () => {
    expect(signerImports(`import "@mango/db/signer";`)).toEqual(["side effect"]);
    expect(signerImports(`const s = await import('@mango/db/signer');`)).toEqual(["dynamic import"]);
    expect(signerImports(`export { userToken } from "@mango/db/signer";`)).toEqual(["export userToken"]);
    expect(signerImports(`export * from "@mango/db/signer";`)).toEqual(["export *"]);
    expect(signerImports(`const s = require("@mango/db/signer");`)).toEqual(["require"]);
  });

  it("other modules are not read", () => {
    expect(
      signerImports(
        `import { signingKid } from "@mango/db/signer/other";\nimport * as x from "@mango/db/server";\nimport { a } from './signer';`,
      ),
    ).toEqual([]);
  });
});
