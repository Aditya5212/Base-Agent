import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const frontendDir = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(frontendDir, "..");
const snapshotPath = path.join(frontendDir, "openapi.snapshot.json");
const outputPath = path.join(frontendDir, "src", "lib", "api", "schema.d.ts");

const liveUrl = process.env.OPENAPI_URL;
if (liveUrl) {
  console.log(`Generating OpenAPI types from live URL: ${liveUrl}`);
  execSync(`npx openapi-typescript "${liveUrl}" -o "${outputPath}"`, {
    cwd: frontendDir,
    stdio: "inherit",
  });
} else {
  const venvPython = path.join(
    repoRoot,
    ".venv",
    process.platform === "win32" ? "Scripts" : "bin",
    process.platform === "win32" ? "python.exe" : "python",
  );
  if (fs.existsSync(venvPython)) {
    console.log("Exporting OpenAPI schema from checked-out FastAPI backend...");
    execSync(
      `"${venvPython}" -c "import json, os; os.environ.setdefault('PYTHON_DOTENV_DISABLED','1'); os.environ.setdefault('DATABASE_URL','postgresql+psycopg://test:test@127.0.0.1:1/offline'); os.environ.setdefault('SECRET_ENCRYPTION_KEY','dev-key'); from app.main import app; open(r'${snapshotPath}','w',encoding='utf-8').write(json.dumps(app.openapi(), indent=2))"`,
      { cwd: repoRoot, stdio: "inherit" },
    );
  }
  console.log(`Generating OpenAPI types from ${snapshotPath}`);
  execSync(`npx openapi-typescript "${snapshotPath}" -o "${outputPath}"`, {
    cwd: frontendDir,
    stdio: "inherit",
  });
}
