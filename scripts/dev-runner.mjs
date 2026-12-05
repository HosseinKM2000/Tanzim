import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

const rootDir = process.cwd();
const isWindows = process.platform === "win32";
const pythonCandidates = isWindows
  ? ["backend/.venv/Scripts/python.exe", ".venv/Scripts/python.exe"]
  : ["backend/.venv/bin/python", ".venv/bin/python"];
const pythonExe = pythonCandidates
  .map((candidate) => resolve(rootDir, candidate))
  .find((candidate) => existsSync(candidate));
if (!pythonExe) {
  console.error("Backend Python virtual environment was not found in backend/.venv or .venv.");
  process.exit(1);
}

const npmCmd = isWindows ? "npm.cmd" : "npm";
const frontendCommand = isWindows ? process.env.ComSpec || "cmd.exe" : npmCmd;
const frontendArgs = isWindows
  ? ["/d", "/s", "/c", `${npmCmd} run dev`]
  : ["run", "dev"];
const backendPort = process.env.TANZIM_BACKEND_PORT || "8000";
const frontendPort = Number(process.env.TANZIM_FRONTEND_PORT || "5173");

console.log("\x1b[36m%s\x1b[0m", "==================================================");
console.log("\x1b[36m%s\x1b[0m", "🚀 Tanzim Full-Stack Development Runner");
console.log("\x1b[36m%s\x1b[0m", `   Frontend: starting at http://localhost:${frontendPort} (Vite reports the actual port)`);
console.log("\x1b[36m%s\x1b[0m", `   Backend:  http://127.0.0.1:${backendPort} (Docs: /docs)`);
console.log("\x1b[36m%s\x1b[0m", "==================================================");

const backendEnv = {
  ...process.env,
  PYTHONPATH: resolve(rootDir, "backend"),
  PYTHONUNBUFFERED: "1",
};

const backend = spawn(
  pythonExe,
  ["-m", "uvicorn", "app.main:app", "--reload", "--host", "127.0.0.1", "--port", backendPort, "--app-dir", "backend"],
  {
    cwd: rootDir,
    env: backendEnv,
    stdio: ["inherit", "pipe", "pipe"],
  }
);

const frontendEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      !/^(DATABASE_URL|SECRET_KEY|SYSTEM_ADMIN_PASSWORD|POSTGRES_PASSWORD|PGPASSWORD|QA_SEED_PASSWORDS_FILE|QA_SEED_PASSWORD|DONGI_OCR_TOKEN|DONGIPAY_TOKEN|POLMSG_SECRET|BALE_BOT_TOKEN|SMSIR_API_KEY)$/i.test(name),
  ),
);
frontendEnv.TANZIM_FRONTEND_PORT = String(frontendPort);

const frontend = spawn(frontendCommand, frontendArgs, {
  cwd: rootDir,
  env: frontendEnv,
  stdio: ["inherit", "pipe", "pipe"],
});

function pipeOutput(stream, prefix, colorCode) {
  let buffer = "";
  stream.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim().length > 0) {
        console.log(`${colorCode}${prefix}\x1b[0m ${line}`);
      }
    }
  });
  stream.on("end", () => {
    if (buffer.trim().length > 0) {
      console.log(`${colorCode}${prefix}\x1b[0m ${buffer}`);
    }
  });
}

pipeOutput(backend.stdout, "[BACKEND]", "\x1b[36m");
pipeOutput(backend.stderr, "[BACKEND]", "\x1b[33m");
pipeOutput(frontend.stdout, "[FRONTEND]", "\x1b[32m");
pipeOutput(frontend.stderr, "[FRONTEND]", "\x1b[31m");

let stopping = false;
function cleanup(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  console.log("\n\x1b[33mShutting down Tanzim full-stack dev servers...\x1b[0m");
  try {
    backend.kill();
  } catch {}
  try {
    frontend.kill();
  } catch {}
  process.exit(exitCode);
}

process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);

backend.on("exit", (code) => {
  if (stopping) return;
  if (code !== 0 && code !== null) console.error(`\x1b[31m[BACKEND exited with code ${code}]\x1b[0m`);
  cleanup(code ?? 1);
});

backend.on("error", (error) => {
  console.error("\x1b[31m[BACKEND failed to start]", error.message, "\x1b[0m");
  cleanup(1);
});

frontend.on("exit", (code) => {
  if (stopping) return;
  if (code !== 0 && code !== null) console.error(`\x1b[31m[FRONTEND exited with code ${code}]\x1b[0m`);
  cleanup(code ?? 1);
});

frontend.on("error", (error) => {
  console.error("\x1b[31m[FRONTEND failed to start]", error.message, "\x1b[0m");
  cleanup(1);
});
