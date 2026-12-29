// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

/// <reference types="jest" />

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const version = "24.0.0";
const archiveName = `node-v${version}-headers.tar.gz`;
jest.setTimeout(30_000);

// Resolve both node-gyp versions through their dependents rather than relying on hoisting.
const electronBuilderRequire = createRequire(require.resolve("electron-builder"));
const appBuilderRequire = createRequire(electronBuilderRequire.resolve("app-builder-lib"));
const electronRebuildRequire = createRequire(appBuilderRequire.resolve("@electron/rebuild"));
const suiteBaseRequire = createRequire(require.resolve("@lichtblick/suite-base/package.json"));
const cryptoRequire = createRequire(suiteBaseRequire.resolve("crypto-browserify"));
const cipherRequire = createRequire(cryptoRequire.resolve("browserify-cipher"));
const evpRequire = createRequire(cipherRequire.resolve("evp_bytestokey"));
const gypBinaries = [
  ["electron rebuild", electronRebuildRequire.resolve("node-gyp/bin/node-gyp.js")],
  ["other build tools", evpRequire.resolve("node-gyp/bin/node-gyp.js")],
] as const;

const tar = createRequire(gypBinaries[0][1])("tar") as {
  create: (
    options: { cwd: string; file: string; gzip: boolean; portable?: boolean; prefix?: string },
    files: string[],
  ) => Promise<void>;
};
const builder = electronBuilderRequire("app-builder-lib/out/util/electronGet") as {
  extractArchive: (file: string, directory: string) => Promise<void>;
};

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

describe("tar compatibility", () => {
  let temporaryDirectory: string;
  let archivePath: string;
  let origin: string;
  let server: http.Server | undefined;

  beforeAll(async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "lichtblick-tar-test-"));
    const source = path.join(temporaryDirectory, "source");
    const headers = path.join(source, `node-v${version}`, "include", "node");
    await fs.mkdir(headers, { recursive: true });
    await fs.writeFile(path.join(headers, "node.h"), "node header");
    await fs.writeFile(path.join(headers, "common.gypi"), "gyp configuration");
    await fs.writeFile(path.join(headers, "ignored.txt"), "not a header");
    archivePath = path.join(temporaryDirectory, archiveName);
    await tar.create({ cwd: source, file: archivePath, gzip: true }, [`node-v${version}`]);

    // The full download must be hashed even when extraction stops at the tar end marker.
    const archive = Buffer.concat([await fs.readFile(archivePath), Buffer.alloc(256 * 1024)]);
    const windowsLibrary = Buffer.from("node import library");
    const testServer = http.createServer((request, response) => {
      const requestPath = request.url ?? "";
      if (requestPath.endsWith(`/${archiveName}`)) {
        response.end(requestPath.startsWith("/truncated/") ? archive.subarray(0, 20) : archive);
      } else if (requestPath.endsWith("/win-x64/node.lib")) {
        response.end(windowsLibrary);
      } else if (requestPath.endsWith("/SHASUMS256.txt")) {
        const archiveChecksum = requestPath.startsWith("/invalid/")
          ? "0".repeat(64)
          : sha256(archive);
        response.end(
          `${archiveChecksum}  ${archiveName}\n${sha256(windowsLibrary)}  win-x64/node.lib\n`,
        );
      } else {
        response.writeHead(404).end();
      }
    });
    server = testServer;
    await new Promise<void>((resolve, reject) => {
      testServer.once("error", reject);
      testServer.listen(0, "127.0.0.1", resolve);
    });
    const address = testServer.address();
    if (address == undefined || typeof address === "string") {
      throw new Error("Unable to determine test server port");
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    const testServer = server;
    if (testServer != undefined) {
      await new Promise<void>((resolve, reject) => {
        testServer.close((error) => {
          if (error != undefined) {
            reject(error);
          } else {
            resolve();
          }
        });
      });
    }
    if (temporaryDirectory) {
      await fs.rm(temporaryDirectory, { recursive: true, force: true });
    }
  });

  async function install(binary: string, directory: string, options: string[] = []) {
    return await execFileAsync(
      process.execPath,
      [
        binary,
        "install",
        version,
        `--devdir=${directory}`,
        `--dist-url=${origin}/valid`,
        "--arch=x64",
        ...options,
      ],
      {
        env: { ...process.env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" },
        timeout: 30_000,
      },
    );
  }

  it.each(gypBinaries)("installs streamed headers for %s", async (label, binary) => {
    const directory = path.join(temporaryDirectory, `${label}-streamed`);
    await install(binary, directory);
    const headers = path.join(directory, version, "include", "node");
    expect(await fs.readFile(path.join(headers, "node.h"), "utf8")).toBe("node header");
    expect(await fs.readFile(path.join(headers, "common.gypi"), "utf8")).toBe("gyp configuration");
    await expect(fs.access(path.join(headers, "ignored.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each(gypBinaries)("rejects an incorrect streamed checksum for %s", async (label, binary) => {
    const directory = path.join(temporaryDirectory, `${label}-bad-checksum`);
    await expect(install(binary, directory, [`--dist-url=${origin}/invalid`])).rejects.toThrow(
      "not match remote",
    );
  });

  it.each(gypBinaries)("rejects a truncated header download for %s", async (label, binary) => {
    const directory = path.join(temporaryDirectory, `${label}-truncated`);
    await expect(install(binary, directory, [`--dist-url=${origin}/truncated`])).rejects.toThrow();
    await expect(fs.access(path.join(directory, version))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each(gypBinaries)("installs a local header archive for %s", async (label, binary) => {
    const directory = path.join(temporaryDirectory, `${label}-local`);
    await install(binary, directory, [`--tarball=${archivePath}`]);
    expect(
      await fs.readFile(path.join(directory, version, "include", "node", "node.h"), "utf8"),
    ).toBe("node header");
  });

  it("extracts a toolset archive through electron-builder", async () => {
    const directory = path.join(temporaryDirectory, "toolset");
    const toolsetArchive = path.join(temporaryDirectory, "toolset.tar.gz");
    await tar.create(
      {
        cwd: path.join(temporaryDirectory, "source", `node-v${version}`),
        file: toolsetArchive,
        gzip: true,
        portable: true,
        prefix: "toolset",
      },
      ["."],
    );
    await builder.extractArchive(toolsetArchive, directory);
    expect(await fs.readFile(path.join(directory, "include", "node", "node.h"), "utf8")).toBe(
      "node header",
    );
  });
});
