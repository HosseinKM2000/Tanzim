import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..", "..");
const distDir = path.resolve(__dirname, process.env.VOICE_STUDIO_DIST || "dist");
const buildTmpDir = path.join(distDir, ".build-tmp");

fs.mkdirSync(buildTmpDir, { recursive: true });

// 1. Collect UI assets + Vazirmatn font as base64 map
const assetFiles = {
  "/ui/index.html": path.join(__dirname, "ui", "index.html"),
  "/ui/styles.css": path.join(__dirname, "ui", "styles.css"),
  "/ui/app.js": path.join(__dirname, "ui", "app.js"),
  "/fonts/Vazirmatn-Variable.woff2": path.join(
    repoRoot,
    "public",
    "fonts",
    "vazirmatn",
    "Vazirmatn-Variable.woff2",
  ),
};

const embedded = {};
for (const [key, fullPath] of Object.entries(assetFiles)) {
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing required UI asset: ${fullPath}`);
  }
  embedded[key] = fs.readFileSync(fullPath).toString("base64");
}

// 2. Generate SEA entry point that mounts embedded assets and boots the desktop app
const seaEntryPath = path.join(buildTmpDir, "sea-entry.mjs");
fs.writeFileSync(
  seaEntryPath,
  `import { startDesktopApp } from ${JSON.stringify(path.join(__dirname, "server.mjs"))};\n` +
    `const ASSETS = ${JSON.stringify(embedded)};\n` +
    `globalThis.__TANZIM_VOICE_ASSETS__ = ASSETS;\n` +
    `startDesktopApp({ embeddedAssets: ASSETS, noLaunch: process.argv.includes("--no-launch") });\n`,
  "utf8",
);

// 3. Bundle entire app + @office-kit/xlsx into one CommonJS file via rolldown
const rolldownPath = path.join(repoRoot, "node_modules", "rolldown", "dist", "index.mjs");
const { rolldown } = await import(pathToFileURL(rolldownPath).href);
const bundlePath = path.join(buildTmpDir, "bundle.cjs");

console.log("[1/5] Bundling application and UI assets with rolldown...");
const bundle = await rolldown({
  input: seaEntryPath,
  platform: "node",
  resolve: {
    modules: [path.join(repoRoot, "node_modules"), "node_modules"],
  },
});
await bundle.write({
  file: bundlePath,
  format: "cjs",
  codeSplitting: false,
  banner: "globalThis.__TANZIM_VOICE_SEA__ = true;\n",
});
await bundle.close();

// 4. Generate Node SEA blob
console.log("[2/5] Generating Node.js Single Executable Application blob...");
const seaBlobPath = path.join(buildTmpDir, "sea-prep.blob");
const seaConfigPath = path.join(buildTmpDir, "sea-config.json");
fs.writeFileSync(
  seaConfigPath,
  JSON.stringify(
    {
      main: bundlePath,
      output: seaBlobPath,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
    },
    null,
    2,
  ),
  "utf8",
);
execFileSync(process.execPath, ["--experimental-sea-config", seaConfigPath], {
  stdio: "inherit",
});

// 5. Copy node.exe -> dist/TanzimVoiceStudio.exe, strip signature, inject NODE_SEA_BLOB, flip fuse, set GUI subsystem
const exePath = path.join(distDir, "TanzimVoiceStudio.exe");
console.log("[3/5] Preparing executable binary:", exePath);
fs.copyFileSync(process.execPath, exePath);

if (process.platform !== "win32") {
  throw new Error("Windows .exe injection must run on Windows.");
}

const injectPsPath = path.join(buildTmpDir, "inject-sea.ps1");
fs.writeFileSync(
  injectPsPath,
  `param([string]$ExePath, [string]$BlobPath)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public static class SeaInjector {
    [DllImport("imagehlp.dll", SetLastError = true)]
    private static extern bool ImageEnumerateCertificates(IntPtr fileHandle, ushort typeFilter, out uint certCount, IntPtr indices, uint indexCount);

    [DllImport("imagehlp.dll", SetLastError = true)]
    private static extern bool ImageRemoveCertificate(IntPtr fileHandle, uint index);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr BeginUpdateResource(string pFileName, bool bDeleteExistingResources);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool UpdateResource(IntPtr hUpdate, IntPtr lpType, string lpName, ushort wLanguage, byte[] lpData, uint cbData);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool EndUpdateResource(IntPtr hUpdate, bool fDiscard);

    public static void StripSignature(string exePath) {
        using (var fs = new FileStream(exePath, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) {
            uint count = 0;
            if (ImageEnumerateCertificates(fs.SafeFileHandle.DangerousGetHandle(), 0xFFFF, out count, IntPtr.Zero, 0)) {
                for (int i = (int)count - 1; i >= 0; i--) {
                    ImageRemoveCertificate(fs.SafeFileHandle.DangerousGetHandle(), (uint)i);
                }
            }
        }
    }

    public static void InjectResource(string exePath, string blobPath) {
        byte[] data = File.ReadAllBytes(blobPath);
        IntPtr hUpdate = BeginUpdateResource(exePath, false);
        if (hUpdate == IntPtr.Zero) throw new Exception("BeginUpdateResource failed: " + Marshal.GetLastWin32Error());
        // RT_RCDATA = 10
        bool ok = UpdateResource(hUpdate, new IntPtr(10), "NODE_SEA_BLOB", 0, data, (uint)data.Length);
        if (!ok) {
            EndUpdateResource(hUpdate, true);
            throw new Exception("UpdateResource failed: " + Marshal.GetLastWin32Error());
        }
        if (!EndUpdateResource(hUpdate, false)) {
            throw new Exception("EndUpdateResource failed: " + Marshal.GetLastWin32Error());
        }
    }
}
"@
[SeaInjector]::StripSignature($ExePath)
[SeaInjector]::InjectResource($ExePath, $BlobPath)
`,
  "utf8",
);

console.log("[4/5] Stripping Node signature and injecting NODE_SEA_BLOB resource...");
execFileSync(
  "powershell.exe",
  ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", injectPsPath, "-ExePath", exePath, "-BlobPath", seaBlobPath],
  { stdio: "inherit" },
);

console.log("[5/5] Enabling SEA fuse and setting Windows GUI subsystem (no console window)...");
const exeBytes = fs.readFileSync(exePath);

// Flip SEA fuse: NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0 -> :1
const fuseNeedle = Buffer.from("NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0", "ascii");
const fuseIdx = exeBytes.indexOf(fuseNeedle);
if (fuseIdx === -1) {
  throw new Error("Could not locate NODE_SEA_FUSE sentinel inside executable.");
}
exeBytes[fuseIdx + fuseNeedle.length - 1] = 0x31; // '1'

// Patch PE Optional Header Subsystem to IMAGE_SUBSYSTEM_WINDOWS_GUI (2)
const peOffset = exeBytes.readUInt32LE(0x3c);
if (exeBytes.toString("ascii", peOffset, peOffset + 4) !== "PE\0\0") {
  throw new Error("Invalid PE signature in executable.");
}
const subsystemOffset = peOffset + 24 + 68;
const oldSubsystem = exeBytes.readUInt16LE(subsystemOffset);
if (oldSubsystem === 3) {
  exeBytes.writeUInt16LE(2, subsystemOffset);
}

fs.writeFileSync(exePath, exeBytes);

// Clean temporary build files
fs.rmSync(buildTmpDir, { recursive: true, force: true });

const mb = (fs.statSync(exePath).size / (1024 * 1024)).toFixed(1);
console.log(`SUCCESS: Built standalone Windows GUI executable -> ${exePath} (${mb} MB)`);
