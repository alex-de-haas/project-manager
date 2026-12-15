import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { envDetector } from "@opentelemetry/resources";

import { getAppId, getHostyCoreOrigin } from "./lib/module-runtime";
import { createOtlpLogProcessor, setupOtlpLogs } from "./otel-logs";

let sdk: NodeSDK | undefined;

export function setupNodeTelemetry(): void {
  if (sdk) return;

  const coreOrigin = getHostyCoreOrigin();
  const trustedPaths = new Set([
    "/api/auth/apps/token",
    `/api/internal/apps/${encodeURIComponent(getAppId())}/directory/users`,
  ]);

  // Use one provider family, shared resource metadata, and the SDK's OTLP environment
  // configuration. The explicit processor keeps console redaction and export suppression.
  sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? "project-manager",
    resourceDetectors: [envDetector],
    // The previous integration had no metric readers configured.
    metricReaders: [],
    instrumentations: [
      new UndiciInstrumentation({
        // Do not export arbitrary outbound URLs or propagate context to user-configured
        // endpoints. Only retain propagation for the two fixed, query-free Core calls.
        ignoreRequestHook: ({ origin, path }) => {
          if (!coreOrigin || !trustedPaths.has(path)) return true;
          try {
            return origin !== new URL(coreOrigin).origin;
          } catch {
            return true;
          }
        },
      }),
    ],
    logRecordProcessors: [createOtlpLogProcessor()],
  });
  sdk.start();
  setupOtlpLogs();

  const shutdown = (): void => {
    void sdk?.shutdown().catch(() => undefined);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
