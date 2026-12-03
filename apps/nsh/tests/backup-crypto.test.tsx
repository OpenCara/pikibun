import { expect, test } from "nsh/test";
import { openBackup, sealBackup } from "../../../packages/shared/src/mesh-backup";

const PASSPHRASE = "correct horse battery staple";
const NODE_SEALED = "{\"cipher\":{\"iv\":\"J9oP96T-T8hD7jQT\",\"name\":\"AES-GCM\"},\"format\":\"pikibun-backup\",\"kdf\":{\"hash\":\"SHA-256\",\"iterations\":100000,\"name\":\"PBKDF2\",\"salt\":\"6mzIvd03xVGgOxcVX8ltVw\"},\"sealed\":\"CB2h83HUhmqSn9sRc4oAsGHTrM8pzhxz83Cn6a_n-kBpss5pXB7D9_LXTVYL6BcIx5YZUy16gEiqB0NKaoa1VCrq9mwj_bZlyPPG-5fxYp2bAqLozjNgMaKl-tMfckkHS9R9LUbR-DDa2-AM2YxF41540BPLQUe07f_wiOkPJBi-SJ9ncaOD_47ef9shDh9SobH-YvpORKxssdeTMZB7rSWwGdC55QByyKHXqQAXoVLm36Hmqjbc4P9sXWg3x_R1gCDjuJnSLtTZINe6CoF6WcIG0h98k3xMLxu9e-iBzeuvJFazMDrer22bNoPNEfSEPx04vEVEiAlETFrVG8Y95kIYAD8lCyfYgtocwrbDQRmpSmcJ8_Jf89P1_rNCz7oD2J7L-NHZA7IWtrZVAYM8B5BNdg6eyaPqR3HCloLKIVC_IDxqzLmE4Opn2OKpRkYvmg\",\"version\":1}\n";
const backup = {
  person: "p".repeat(43), recoveryCode: "0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYZ", madeAt: "2026-12-03T00:00:00.000Z", madeBy: "d".repeat(43),
  logs: [{ log: "p".repeat(43), kind: "user" as const, entries: [{ any: "thing" }] }],
};

test("Native Shell's engine opens a backup Node.js sealed, and seals one that opens again with the rounds a backup is made with", async () => {
  expect(await openBackup(NODE_SEALED, PASSPHRASE)).toEqual(backup);
  await expect(openBackup(NODE_SEALED, `${PASSPHRASE}!`)).rejects.toThrow("doesn't open");
  const sealed = await sealBackup(backup, PASSPHRASE);
  expect(JSON.parse(sealed).kdf.iterations).toBe(600_000);
  expect(await openBackup(sealed, PASSPHRASE)).toEqual(backup);
}, 120_000);
