// oxlint-disable effecttsgo/node-builtin-import -- The export fixture inspects the files written by the document worker.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  DEIDENTIFY_ROUTE_PREFIX,
  type DeidentifyFileRef,
} from "@t3tools/contracts";
import { openPdf, patternDetector, Pseudonymizer, Vault } from "@t3tools/privacy-gateway";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import { describe, expect, it } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerHttp from "../http.ts";
import * as Deidentification from "./DeidentificationService.ts";
import * as DeidentifyHttp from "./deidentifyHttp.ts";

// Made up, in a format the pattern detector finds without any service.
const IBAN = "SA0380000000608010167519";
const PROJECT = "project-1";
const FILE_NAME = "عقد العمل.pdf";

/** One 400 by 200 point page holding real text, written out object by object. */
const textPdf = (): Buffer => {
  const content = `BT /F1 18 Tf 20 150 Td (IBAN ${IBAN}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Contents 4 0 R " +
      "/Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(body, "latin1");
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const start = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
};

/** The share of near-black pixels in a rectangle of a page drawn one pixel a point. */
const darkShareOf = async (
  pdfBytes: Buffer,
  box: { x: number; y: number; width: number; height: number },
) => {
  const pdf = await openPdf(pdfBytes, { scale: 1 });
  try {
    const { raster } = await pdf.renderPage(0);
    let dark = 0;
    let total = 0;
    for (let y = box.y; y < box.y + box.height; y += 1) {
      for (let x = box.x; x < box.x + box.width; x += 1) {
        total += 1;
        if ((raster.data[(y * raster.width + x) * 3] as number) < 64) dark += 1;
      }
    }
    return dark / total;
  } finally {
    await pdf.close();
  }
};

describe("downloading a redacted PDF", () => {
  it("answers the desktop app with the PDF, its name and the redaction applied", async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deidentify-export-project-"));
    const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deidentify-export-state-"));
    const sources = Layer.succeed(Deidentification.DeidentificationSources, {
      stateDir,
      attachmentsDir: NodePath.join(stateDir, "attachments"),
      context: Effect.succeed({
        pseudonymizer: new Pseudonymizer(
          new Vault(NodePath.join(stateDir, "vault.json")),
          patternDetector,
        ),
      }),
      projectRoot: (projectId) => Effect.succeed(projectId === PROJECT ? root : undefined),
      reveal: () => Effect.succeed(true),
    });
    const auth = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      authenticateHttpRequest: () =>
        Effect.succeed({
          sessionId: AuthSessionId.make("deidentify-export-test"),
          subject: "owner",
          method: "bearer-access-token",
          scopes: [AuthOrchestrationOperateScope],
        }),
    });
    const app = Layer.mergeAll(
      DeidentifyHttp.layerRoutes.pipe(
        Layer.provide(Deidentification.layerWithSources.pipe(Layer.provide(sources))),
      ),
      ServerHttp.layerBrowserApiCors,
    ).pipe(
      Layer.provideMerge(auth),
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "deidentify-export-" })),
      Layer.provide(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(app, { disableLogger: true });
    const post = (path: string, body: unknown) =>
      handler(
        new Request(`http://127.0.0.1:3773${DEIDENTIFY_ROUTE_PREFIX}${path}`, {
          method: "POST",
          headers: { origin: "doedesk://app", "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    try {
      NodeFS.writeFileSync(NodePath.join(root, FILE_NAME), textPdf());
      const file: DeidentifyFileRef = { kind: "workspace", projectId: PROJECT, path: FILE_NAME };

      const inspected = await post("/inspect", { file });
      expect(inspected.status).toBe(200);
      expect(await inspected.json()).toHaveProperty("layer");
      // Every found value redacted, and a box drawn by hand over the bottom right corner.
      const box = { x: 0.6, y: 0.6, width: 0.3, height: 0.3 };
      const updated = await post("/layer/update", {
        file,
        changes: [
          { type: "setDefaultMode", mode: "redact" },
          {
            type: "addItem",
            action: "redact",
            target: {
              type: "region",
              page: 0,
              polygon: [
                { x: box.x, y: box.y },
                { x: box.x + box.width, y: box.y },
                { x: box.x + box.width, y: box.y + box.height },
                { x: box.x, y: box.y + box.height },
              ],
            },
          },
        ],
      });
      expect(await updated.json()).toMatchObject({ ok: true });

      const exported = await post("/export", { file });
      expect(exported.status).toBe(200);
      expect(exported.headers.get("content-type")).toBe("application/pdf");
      expect(exported.headers.get("access-control-allow-origin")).toBe("*");
      expect(
        (exported.headers.get("access-control-expose-headers") ?? "").toLowerCase().split(","),
      ).toContain("content-disposition");
      const disposition = exported.headers.get("content-disposition") ?? "";
      expect(disposition).toMatch(/^attachment; filename="[ -~]+"; filename\*=UTF-8''/);
      expect(decodeURIComponent(disposition.split("filename*=UTF-8''")[1] ?? "")).toBe(
        "عقد العمل.deidentified.pdf",
      );

      const bytes = Buffer.from(await exported.arrayBuffer());
      expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      const source = bytes.toString("latin1");
      for (const absent of [IBAN, "/Font", "BT "]) expect(source, absent).not.toContain(absent);
      expect(
        await darkShareOf(bytes, {
          x: Math.round(400 * box.x) + 4,
          y: Math.round(200 * box.y) + 4,
          width: Math.round(400 * box.width) - 8,
          height: Math.round(200 * box.height) - 8,
        }),
      ).toBeGreaterThan(0.95);
      // The file in the folder is the person's own and is never changed.
      expect(NodeFS.readFileSync(NodePath.join(root, FILE_NAME)).toString("latin1")).toContain(
        IBAN,
      );
    } finally {
      await dispose();
      NodeFS.rmSync(root, { recursive: true, force: true });
      NodeFS.rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
