import release, {
  getLogger,
  resolveConfig,
  resolveEnvCi,
} from "@semantic-release/core";
import config from "./release.config.mjs";

export async function runRelease(overrides = {}, execution = {}) {
  const cwd = execution.cwd || process.cwd();
  const env = execution.env || process.env;
  const stdout = execution.stdout || process.stdout;
  const stderr = execution.stderr || process.stderr;
  const context = {
    cwd,
    env,
    stdout,
    stderr,
    envCi: resolveEnvCi({ cwd, env }),
    logger: getLogger({ stdout, stderr }),
  };
  const { options } = await resolveConfig(context, { ...config, ...overrides });
  return await release({
    context: { ...context, options },
    plugins: config.plugins,
  });
}
