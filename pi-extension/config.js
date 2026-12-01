import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MODE = "off";
export const ACTIVE_LEVELS = ["mild", "full", "hoa"];
export const RUNTIME_MODES = ["off", ...ACTIVE_LEVELS];

export function normalizeMode(mode) {
  if (typeof mode !== "string") return null;
  const normalized = mode.trim().toLowerCase();
  if (normalized === "on") return "full";
  return RUNTIME_MODES.includes(normalized) ? normalized : null;
}

// Standalone command only, so prompts like "add a stop karen toggle" never trigger deactivation.
export function isDeactivationCommand(text) {
  const cleaned = String(text || "").trim().toLowerCase().replace(/[.!?\s]+$/, "");
  return cleaned === "stop karen";
}

export function getConfigDir() {
  if (process.env.XDG_CONFIG_HOME) {
    return path.join(process.env.XDG_CONFIG_HOME, "karen");
  }
  if (process.platform === "win32") {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
      "karen",
    );
  }
  return path.join(os.homedir(), ".config", "karen");
}

export function getConfigPath() {
  return path.join(getConfigDir(), "config.json");
}

function readConfigStrict() {
  const configPath = getConfigPath();
  let raw;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return {};
    throw err;
  }
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid config object in ${configPath}`);
  }
  return parsed;
}

function readConfigSafe() {
  try {
    return readConfigStrict();
  } catch {
    return {};
  }
}

export function getDefaultMode() {
  const envMode = normalizeMode(process.env.KAREN_DEFAULT_MODE);
  if (envMode) return envMode;

  const configMode = normalizeMode(readConfigSafe().defaultMode);
  if (configMode) return configMode;

  return DEFAULT_MODE;
}

function parseBoolEnv(value) {
  if (value === undefined) return null;
  const v = String(value).trim().toLowerCase();
  return v !== "" && v !== "0" && v !== "false" && v !== "no";
}

export function getHideStatus() {
  const envVal = parseBoolEnv(process.env.KAREN_HIDE_STATUS);
  if (envVal !== null) return envVal;
  return readConfigSafe().hideStatus === true;
}

export function getQuietStartup() {
  const envVal = parseBoolEnv(process.env.KAREN_QUIET_STARTUP);
  if (envVal !== null) return envVal;
  return readConfigSafe().quietStartup === true;
}

export function getNoNudge() {
  const envVal = parseBoolEnv(process.env.KAREN_NO_NUDGE);
  if (envVal !== null) return envVal;
  return readConfigSafe().noNudge === true;
}

export function writeDefaultMode(mode) {
  const normalized = normalizeMode(mode);
  if (!normalized) return null;

  const configPath = getConfigPath();
  // Fail cleanly on corrupted existing JSON instead of silently wiping unrelated keys.
  const config = readConfigStrict();
  config.defaultMode = normalized;

  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, configPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }
  return normalized;
}
